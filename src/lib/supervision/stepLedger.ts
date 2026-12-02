// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.

/**
 * Step ledger: the observable record of every chat turn's deterministic steps, for live supervision
 * (observe → judge → steer between steps → record with attribution).
 *
 * One TurnRecord per send-loop run: provider, model, request intent flags, the ordered router steps
 * (each step's `stopReason`, the tools it called with their outcome classified from the tool text
 * alone, start/end timestamps), every steering event applied to the turn, and the final outcome.
 *
 * Persistence sits on the same `./storage` adapter the corpus ledger uses, under its OWN keys (not the
 * corpus prefixes, so a corpus wipe or the corpus IndexedDB mirror never touches it):
 *   - `forgeclaw_supervision_live_v1`   turns still running (small; rewritten on every step so a watcher sees them live)
 *   - `forgeclaw_supervision_turns_v1`  finished turns, newest last, capped at MAX_TURNS and MAX_STORED_CHARS
 *     (oldest pruned first, same self-pruning spirit as the corpus index cap).
 *
 * FAILURE-SILENT: every public method is wrapped. A storage error, a quota error, a JSON error, or a
 * throwing store can never throw into the send loop and never awaits anything — recording is synchronous
 * and bounded. A failed write is counted in `droppedWrites` and otherwise ignored.
 *
 * Privacy: no prompt text, no reply text, no tool arguments are stored. Each tool keeps only its name,
 * its classified outcome, and the first line of its output (≤160 chars) with credential-shaped strings
 * redacted. The export refuses to build if anything credential-shaped survives (fail-closed, like
 * corpus.buildNexusStoreExport).
 *
 * ── Export shape (`forgeclaw-step-ledger` v1; consumed by ecosystem supervision_bot.py) ──
 *   { format: 'forgeclaw-step-ledger', version: 1, exportedAt, origin,
 *     live: TurnRecord[],   finished: TurnRecord[] }
 *   TurnRecord = { turnId, provider, model, intent:{image,research}, startedAt, endedAt?,
 *     outcome?: completed|blocked|error|steered-halt|aborted, steps: StepRecord[], steering: SteeringEvent[], reply? }
 *   StepRecord = { index, stopReason, startedAt, endedAt, durationMs, tools:[{name,outcome:ok|error|blocked,head}] }
 *   SteeringEvent = { at, directiveId, kind: halt-turn|note, attribution:{role,name,office?}, applied, text? }
 */

import { safeGetItem, safeSetItem } from '../storage'

export const LIVE_KEY = 'forgeclaw_supervision_live_v1'
export const TURNS_KEY = 'forgeclaw_supervision_turns_v1'
export const MAX_TURNS = 200
export const MAX_STEPS_PER_TURN = 64
export const MAX_STEERING_PER_TURN = 32
export const MAX_STORED_CHARS = 1_500_000
const HEAD_CHARS = 160

export type ToolOutcome = 'ok' | 'error' | 'blocked'
export type TurnOutcome = 'completed' | 'blocked' | 'error' | 'steered-halt' | 'aborted'
export type AttributionRole = 'owner' | 'regulator' | 'bot'

export interface Attribution { role: AttributionRole; name: string; office?: string }
export interface StepTool { name: string; outcome: ToolOutcome; head: string }
export interface StepRecord {
  index: number
  stopReason: string
  startedAt: string
  endedAt: string
  durationMs: number
  tools: StepTool[]
}
export interface SteeringEvent {
  at: string
  directiveId: string
  kind: 'halt-turn' | 'note'
  attribution: Attribution
  /** halted: the turn stopped before this step. note-delivered: rode the next step's system prompt.
   * note-recorded: the provider's workflow never reads the system prompt, so the note was recorded, not delivered. */
  applied: 'halted' | 'note-delivered' | 'note-recorded'
  beforeStep: number
  text?: string
}
export interface TurnRecord {
  turnId: string
  provider: string
  model: string
  intent: { image: boolean; research: boolean }
  startedAt: string
  endedAt?: string
  outcome?: TurnOutcome
  steps: StepRecord[]
  steering: SteeringEvent[]
  /** Shape of what the owner saw, never its text: length, whether a picture rendered, whether it fell back to "(empty response)". */
  reply?: { chars: number; image: boolean; empty: boolean }
}

/** The subset of Web Storage the ledger needs; injectable so tests can hand it a throwing store. */
export interface StepLedgerStore {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

const defaultStore: StepLedgerStore = { getItem: safeGetItem, setItem: safeSetItem }

// Same credential family the corpus export refuses (corpus.ts NEXUS_EXPORT_SECRET_PATTERN).
const SECRET_PATTERN = /(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|sk-ant-[A-Za-z0-9_-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|AKIA[0-9A-Z]{16})/g

export function redact(text: string): string {
  return text.replace(SECRET_PATTERN, '[REDACTED]')
}

/**
 * Classify a tool result from its text alone (the established contract): a `[GUARDIAN ...]` prefix is a
 * Guardian verdict (blocked), a `[TOOL ERROR]` prefix is a failure, anything else ran.
 */
export function classifyToolText(output: string): ToolOutcome {
  if (/^\s*\[GUARDIAN/i.test(output)) return 'blocked'
  if (/^\s*\[TOOL ERROR\]/i.test(output)) return 'error'
  return 'ok'
}

export function toolEntry(name: string, output: string): StepTool {
  const first = (output.split('\n').find(line => line.trim()) ?? '').trim()
  return { name, outcome: classifyToolText(output), head: redact(first).slice(0, HEAD_CHARS) }
}

function readJson<T>(store: StepLedgerStore, key: string, fallback: T): T {
  try {
    const raw = store.getItem(key)
    if (!raw) return fallback
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(fallback) && !Array.isArray(parsed) ? fallback : (parsed as T)
  } catch { return fallback }
}

export class StepLedger {
  private readonly store: StepLedgerStore
  private readonly now: () => Date
  private readonly live = new Map<string, TurnRecord>()
  private readonly stepStarts = new Map<string, number>()
  /** Writes the store refused. Observability only; never surfaced as an error to the turn. */
  droppedWrites = 0

  constructor(options: { store?: StepLedgerStore; now?: () => Date } = {}) {
    this.store = options.store ?? defaultStore
    this.now = options.now ?? (() => new Date())
  }

  beginTurn(input: { turnId: string; provider: string; model: string; intent?: { image?: boolean; research?: boolean } }): void {
    try {
      this.live.set(input.turnId, {
        turnId: input.turnId,
        provider: input.provider,
        model: input.model,
        intent: { image: Boolean(input.intent?.image), research: Boolean(input.intent?.research) },
        startedAt: this.now().toISOString(),
        steps: [],
        steering: [],
      })
      this.persistLive()
    } catch { this.droppedWrites++ }
  }

  isActive(turnId: string): boolean {
    try { return this.live.has(turnId) } catch { return false }
  }

  /** Mark the moment a router step begins (just before sendViaRouter). */
  stepStarted(turnId: string): void {
    try { if (this.live.has(turnId)) this.stepStarts.set(turnId, this.now().getTime()) } catch { /* failure-silent */ }
  }

  /** Record a completed router step: its stopReason and the tools it ran (outputs classified, never stored whole). */
  recordStep(turnId: string, step: { stopReason?: string; tools?: Array<{ name: string; output: string }> }): void {
    try {
      const turn = this.live.get(turnId)
      if (!turn || turn.steps.length >= MAX_STEPS_PER_TURN) return
      const end = this.now().getTime()
      const start = this.stepStarts.get(turnId) ?? end
      this.stepStarts.delete(turnId)
      turn.steps.push({
        index: turn.steps.length,
        stopReason: String(step.stopReason || 'model-step').slice(0, 80),
        startedAt: new Date(start).toISOString(),
        endedAt: new Date(end).toISOString(),
        durationMs: Math.max(0, end - start),
        tools: (step.tools ?? []).slice(0, 32).map(tool => toolEntry(tool.name, String(tool.output ?? ''))),
      })
      this.persistLive()
    } catch { this.droppedWrites++ }
  }

  recordSteering(turnId: string, event: Omit<SteeringEvent, 'at'>): void {
    try {
      const turn = this.live.get(turnId)
      if (!turn || turn.steering.length >= MAX_STEERING_PER_TURN) return
      turn.steering.push({ ...event, at: this.now().toISOString(), ...(event.text ? { text: redact(event.text).slice(0, 500) } : {}) })
      this.persistLive()
    } catch { this.droppedWrites++ }
  }

  /** Close the turn. No-op for a turn that never began (or already ended). */
  endTurn(turnId: string, outcome: TurnOutcome, reply?: TurnRecord['reply']): void {
    try {
      const turn = this.live.get(turnId)
      if (!turn) return
      this.live.delete(turnId)
      this.stepStarts.delete(turnId)
      turn.endedAt = this.now().toISOString()
      turn.outcome = outcome
      if (reply) turn.reply = reply
      this.persistLive()
      const finished = readJson<TurnRecord[]>(this.store, TURNS_KEY, [])
      finished.push(turn)
      this.persistFinished(finished)
    } catch { this.droppedWrites++ }
  }

  liveTurns(): TurnRecord[] {
    try { return [...this.live.values()].map(turn => structuredCloneSafe(turn)) } catch { return [] }
  }

  finishedTurns(): TurnRecord[] {
    try { return readJson<TurnRecord[]>(this.store, TURNS_KEY, []) } catch { return [] }
  }

  private persistLive(): void {
    try { this.store.setItem(LIVE_KEY, JSON.stringify([...this.live.values()])) } catch { this.droppedWrites++ }
  }

  /** Capped and self-pruning: oldest finished turns drop first, by count and then by stored size. */
  private persistFinished(turns: TurnRecord[]): void {
    let kept = turns.slice(-MAX_TURNS)
    let json = JSON.stringify(kept)
    while (json.length > MAX_STORED_CHARS && kept.length > 1) {
      kept = kept.slice(Math.ceil(kept.length / 10))
      json = JSON.stringify(kept)
    }
    try { this.store.setItem(TURNS_KEY, json) } catch { this.droppedWrites++ }
  }
}

function structuredCloneSafe<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

export interface StepLedgerExport {
  format: 'forgeclaw-step-ledger'
  version: 1
  exportedAt: string
  origin: string
  live: TurnRecord[]
  finished: TurnRecord[]
}

export type StepLedgerExportResult =
  | { ok: true; envelope: StepLedgerExport; json: string; turnCount: number }
  | { ok: false; reason: 'credential' | 'unreadable' }

/**
 * JSON export of the step ledger for the bot mesh (same fail-closed spirit as the corpus export): live turns
 * come from storage, so a second tab or a reload still sees them. Never throws.
 */
export function buildStepLedgerExport(store: StepLedgerStore = defaultStore, origin = 'forgeclaw', exportedAt: string = new Date().toISOString()): StepLedgerExportResult {
  try {
    // Strict reads: an unreadable store must not export as an empty ledger (that would be a silent failure).
    const strict = (key: string): TurnRecord[] => {
      const raw = store.getItem(key)
      if (!raw) return []
      const parsed = JSON.parse(raw) as unknown
      if (!Array.isArray(parsed)) throw new Error('step_ledger_corrupt')
      return parsed as TurnRecord[]
    }
    const live = strict(LIVE_KEY)
    const finished = strict(TURNS_KEY)
    const envelope: StepLedgerExport = { format: 'forgeclaw-step-ledger', version: 1, exportedAt, origin, live, finished }
    const json = JSON.stringify(envelope)
    if (new RegExp(SECRET_PATTERN.source).test(json)) return { ok: false, reason: 'credential' }
    return { ok: true, envelope, json, turnCount: live.length + finished.length }
  } catch {
    return { ok: false, reason: 'unreadable' }
  }
}

/** The app's one ledger. Module-level so the send loop, steering, and the export share it. */
export const stepLedger = new StepLedger()
