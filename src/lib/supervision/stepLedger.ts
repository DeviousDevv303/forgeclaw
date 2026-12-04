// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.

/**
 * Live supervision — per-turn step ledger (phase 1: observe; phase 2: the
 * steering events the seam applies are recorded here too).
 *
 * Doctrine: ~/workspace/ecosystem/LIVE-SUPERVISION.md — observe every
 * provider turn's steps while the turn is in flight, judge against the
 * owner's rules, steer BETWEEN steps, and record everything, attributable.
 * This module is the record. The bot mesh reads it through the export
 * surface below; corrections the skeleton makes live are later drawn from
 * these entries as training pairs under the standing evidence rules.
 *
 * Persistence: alongside the corpus store, through the storage adapter
 * (src/lib/storage.ts). The keys below carry a corpus-style prefix
 * (`forgeclaw_nexus_steps_v1`), so the adapter mirrors them through
 * IndexedDB (DB `forgeclaw-corpus-v1`) behind its in-memory cache — the
 * same durability the corpus gets. A corpus wipe clears this store too;
 * the ledger is Nexus supervision data and shares the corpus's privacy
 * posture: on-device only, nothing transmitted anywhere new.
 *
 * Layout: one index key holding turn ids in chronological order, one
 * record key per turn. Capped at MAX_STEP_TURNS finished turns; the
 * oldest finished turns prune themselves on the next begin. A turn still
 * open is never pruned.
 *
 * FAILURE-SILENCE IS THE CONTRACT: recording can never break, slow, or
 * alter a turn. Every public function wraps its whole body; on any error
 * it drops the record and returns null / nothing. The send loop calls
 * these inline — if this module throws, the module is wrong, full stop.
 *
 * Export shape (the bot mesh's read surface — keep stable):
 *   {
 *     format: 'forgeclaw-step-ledger', version: 1,
 *     exportedAt: ISO string, turnCount: number,
 *     turns: StepTurn[]            // chronological, oldest first
 *   }
 * A StepTurn carries its provider, the ordered steps (stopReason + tool
 * names + per-step ISO start/end + durationMs + classified tool
 * outcomes), any steering events applied to it, and its final outcome.
 *
 * NEXT STEP (documented, deliberately not built here): cancel +
 * re-dispatch of a step already executing inside a GitHub Actions run.
 * A running Actions step cannot be edited mid-flight; the steering seam
 * (steering.ts) intervenes between steps only, and this ledger records
 * what actually happened — it does not pretend a dispatched step was
 * recalled. When cancel + re-dispatch lands, it records the cancelled
 * step's outcome here and dispatches a corrected step as a new entry.
 */

import { safeGetItem, safeJsonParse, safeRemoveItem, safeSetItem } from '../storage'

export const STEP_LEDGER_INDEX_KEY = 'forgeclaw_nexus_steps_v1'
export const STEP_LEDGER_RECORD_PREFIX = 'forgeclaw_nexus_steps_v1:'
export const MAX_STEP_TURNS = 200

export type StepTurnOutcome = 'completed' | 'error' | 'blocked' | 'steered-halt' | 'aborted'
export type LedgerStepKind = 'primary' | 'retry-page-return' | 'retry-on-screen' | 'retry-segment'
export type LedgerStepStatus = 'success' | 'error'
export type LedgerToolOutcomeClass = 'success' | 'failure' | 'blocked'

export interface LedgerToolOutcome {
  name: string
  outcome: LedgerToolOutcomeClass
}

export interface LedgerStep {
  index: number
  kind: LedgerStepKind
  startedAt: string
  endedAt: string
  durationMs: number
  status: LedgerStepStatus
  stopReason?: string
  provider?: string
  model?: string
  /** Tool names the router's response carried, in call order. */
  toolNames: string[]
  /** Classified outcomes of the tools this step dispatched, once executed. */
  tools?: LedgerToolOutcome[]
  error?: string
}

export interface LedgerSteeringEvent {
  directiveId: string
  kind: 'halt' | 'note'
  /** Attribution: 'owner' | 'regulator' | 'bot', with ':<office>' appended for bot offices. */
  source: string
  note?: string
  /** Send-loop iteration at which the directive was applied. */
  appliedAtStep: number
  /** Ledger index (StepTurn.steps position) of the first step that ran under this
   * directive, captured before that step ran. Present only on 'note' events recorded
   * after the field was introduced; its ABSENCE marks a pre-fix record, whose
   * appliedAtStep is an iteration count that can misalign with ledger indexes after
   * a retry. Consumers use this field when present and treat records without it
   * as pre-fix. (Added by the steering-note seam fix; appliedAtStep keeps its
   * original iteration meaning so old and new records stay distinguishable.) */
  appliedAtLedgerStep?: number
  at: string
}

export interface StepTurn {
  id: string
  provider: string
  model?: string
  startedAt: string
  endedAt?: string
  outcome?: StepTurnOutcome
  steps: LedgerStep[]
  steering: LedgerSteeringEvent[]
}

export interface StepLedgerExport {
  format: 'forgeclaw-step-ledger'
  version: 1
  exportedAt: string
  turnCount: number
  turns: StepTurn[]
}

/** Turns begun and not yet finished, kept in memory so per-step appends stay cheap. */
const openTurns = new Map<string, StepTurn>()

function readIndex(): string[] {
  const parsed = safeJsonParse<unknown>(safeGetItem(STEP_LEDGER_INDEX_KEY), [])
  return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []
}

function writeIndex(ids: string[]): void {
  safeSetItem(STEP_LEDGER_INDEX_KEY, JSON.stringify(ids))
}

function loadTurn(id: string): StepTurn | null {
  const parsed = safeJsonParse<StepTurn | null>(safeGetItem(STEP_LEDGER_RECORD_PREFIX + id), null)
  return parsed && typeof parsed === 'object' && parsed.id === id && Array.isArray(parsed.steps) ? parsed : null
}

function saveTurn(turn: StepTurn): void {
  safeSetItem(STEP_LEDGER_RECORD_PREFIX + turn.id, JSON.stringify(turn))
}

/** Drop the oldest finished turns until the index fits the cap. Open turns are never pruned. */
function pruneFinishedTurns(): void {
  const ids = readIndex()
  if (ids.length <= MAX_STEP_TURNS) return
  const keep = [...ids]
  while (keep.length > MAX_STEP_TURNS) {
    const victim = keep.find(id => !openTurns.has(id))
    if (!victim) break
    safeRemoveItem(STEP_LEDGER_RECORD_PREFIX + victim)
    keep.splice(keep.indexOf(victim), 1)
  }
  if (keep.length !== ids.length) writeIndex(keep)
}

function writableTurn(turnId: string): StepTurn | null {
  const open = openTurns.get(turnId)
  if (open) return open
  const loaded = loadTurn(turnId)
  if (!loaded || loaded.outcome) return null
  openTurns.set(turnId, loaded)
  return loaded
}

/**
 * Classify a tool result from its text alone (the directive's rule):
 * a `[GUARDIAN ...]` prefix is a block, a `[TOOL ERROR]` prefix is a
 * failure, anything else is a success.
 */
export function classifyToolOutput(output: string): LedgerToolOutcomeClass {
  try {
    const head = output.trimStart().slice(0, 64)
    if (/^\[GUARDIAN/i.test(head)) return 'blocked'
    if (/^\[TOOL ERROR\]/i.test(head)) return 'failure'
    return 'success'
  } catch {
    return 'success'
  }
}

/** Open a turn in the ledger. Idempotent for an id that is already open. */
export function beginStepTurn(input: { id: string; provider: string; model?: string; startedAt?: string }): StepTurn | null {
  try {
    if (!input.id) return null
    const existing = openTurns.get(input.id)
    if (existing) return existing
    const turn: StepTurn = {
      id: input.id,
      provider: input.provider,
      model: input.model,
      startedAt: input.startedAt ?? new Date().toISOString(),
      steps: [],
      steering: [],
    }
    openTurns.set(turn.id, turn)
    saveTurn(turn)
    const ids = readIndex()
    if (!ids.includes(turn.id)) {
      ids.push(turn.id)
      writeIndex(ids)
    }
    pruneFinishedTurns()
    return turn
  } catch {
    return null
  }
}

/** Append one router step (a single sendViaRouter call) to a turn. Returns the recorded step. */
export function recordLedgerStep(turnId: string, step: Omit<LedgerStep, 'index'>): LedgerStep | null {
  try {
    const turn = writableTurn(turnId)
    if (!turn) return null
    const recorded: LedgerStep = { ...step, index: turn.steps.length }
    turn.steps.push(recorded)
    saveTurn(turn)
    return recorded
  } catch {
    return null
  }
}

/** Attach the classified outcomes of a step's tool executions to that step. */
export function recordLedgerToolOutcomes(turnId: string, stepIndex: number, tools: LedgerToolOutcome[]): void {
  try {
    const turn = writableTurn(turnId)
    if (!turn) return
    const step = turn.steps[stepIndex]
    if (!step) return
    step.tools = tools
    saveTurn(turn)
  } catch {
    /* failure-silent */
  }
}

/** Record a steering directive the seam applied to this turn. */
export function recordLedgerSteering(turnId: string, event: Omit<LedgerSteeringEvent, 'at'> & { at?: string }): void {
  try {
    const turn = writableTurn(turnId)
    if (!turn) return
    turn.steering.push({ ...event, at: event.at ?? new Date().toISOString() })
    saveTurn(turn)
  } catch {
    /* failure-silent */
  }
}

/** Close a turn with its final outcome. A turn already closed keeps its first outcome. */
export function finishStepTurn(turnId: string, outcome: StepTurnOutcome): void {
  try {
    const turn = openTurns.get(turnId) ?? loadTurn(turnId)
    if (!turn || turn.outcome) return
    turn.outcome = outcome
    turn.endedAt = new Date().toISOString()
    saveTurn(turn)
    openTurns.delete(turnId)
  } catch {
    /* failure-silent */
  }
}

export function getStepTurn(turnId: string): StepTurn | null {
  try {
    return openTurns.get(turnId) ?? loadTurn(turnId)
  } catch {
    return null
  }
}

/** All recorded turns, chronological (oldest first). */
export function listStepTurns(): StepTurn[] {
  try {
    const turns: StepTurn[] = []
    for (const id of readIndex()) {
      const turn = openTurns.get(id) ?? loadTurn(id)
      if (turn) turns.push(turn)
    }
    return turns
  } catch {
    return []
  }
}

/** The bot mesh's read surface: the whole ledger as one JSON document. */
export function exportStepLedger(): StepLedgerExport {
  const turns = listStepTurns()
  return {
    format: 'forgeclaw-step-ledger',
    version: 1,
    exportedAt: new Date().toISOString(),
    turnCount: turns.length,
    turns,
  }
}

/** Remove every recorded turn (a future settings wipe; tests). */
export function clearStepLedger(): void {
  try {
    for (const id of readIndex()) safeRemoveItem(STEP_LEDGER_RECORD_PREFIX + id)
    safeRemoveItem(STEP_LEDGER_INDEX_KEY)
    openTurns.clear()
  } catch {
    /* failure-silent */
  }
}

/** Test-only: drop the in-memory open-turn cache without touching storage. */
export function resetStepLedgerForTests(): void {
  openTurns.clear()
}
