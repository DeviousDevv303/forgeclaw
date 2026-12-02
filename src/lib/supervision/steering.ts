// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.

/**
 * Steering seam: directives checked BETWEEN steps of a chat turn (before each sendViaRouter iteration).
 *
 * V1 directive kinds:
 *   - halt-turn: the turn stops cleanly before its next step; the step ledger records outcome `steered-halt`.
 *   - note:      guidance for the next step. Delivered through the one channel the router already accepts
 *                without changing routing: the step's `systemPrompt`. Hosted providers (anthropic, moonshot,
 *                openrouter, muse/meta, local) read it. The Qwen and Nexus Intelligence workflows NEVER see the
 *                system prompt (providerRouter.ts: "The workflow never sees request.systemPrompt") and their
 *                deterministic routing keys off the latest user message (latestUserTask), so injecting a user
 *                message there would re-route the turn: that is not least-invasive, it is a rewrite. On those
 *                providers a note is RECORDED in the ledger (`note-recorded`), not delivered. Halt works everywhere.
 *
 * Rules:
 *   - Every directive carries attribution (owner / regulator / bot + office). Attribution is a declared claim
 *     carried into the ledger for audit; the channel is same-origin storage, not an authenticated transport.
 *   - Every directive is scoped to one turnId and expires with that turn (or at `expiresAt`, whichever is first).
 *     A directive for another turn is left alone; an expired one is dropped unapplied.
 *   - Steering never overrides Guardian. A halt only removes future steps; a note is advisory text that cannot
 *     authorize anything: every tool call still goes through executeTool and its Guardian gates, unchanged.
 *   - Every applied directive is written into the step ledger as a steering event.
 *   - Failure-silent: a broken channel means "no directive", never a broken turn.
 *
 * NOT IMPLEMENTED (honest limit of "live" on this stack) — next step:
 *   cancel + re-dispatch of a step already executing inside a GitHub Actions run. Today a Qwen/Nexus step is a
 *   workflow run the app polls; steering can stop the turn before the next step, but the run already in flight
 *   finishes on its own. The next step is a `cancel-step` directive that calls the Actions cancel endpoint for the
 *   run correlated to the in-flight step (correlation ID is already in the run journal), records `cancelled` vs
 *   `cancel-refused` from GitHub's response, and only then re-dispatches — never claiming a cancel GitHub did not confirm.
 */

import { safeGetItem, safeSetItem } from '../storage'
import type { Attribution, StepLedger } from './stepLedger'

export const DIRECTIVES_KEY = 'forgeclaw_supervision_directives_v1'
export const MAX_QUEUED_DIRECTIVES = 50
export const MAX_NOTE_CHARS = 1000

export type DirectiveKind = 'halt-turn' | 'note'
export interface Directive {
  id: string
  turnId: string
  kind: DirectiveKind
  attribution: Attribution
  issuedAt: string
  expiresAt?: string
  text?: string
}

export interface DirectiveStore {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}
const defaultStore: DirectiveStore = { getItem: safeGetItem, setItem: safeSetItem }

/** Providers whose adapters send `systemPrompt` to the model. Everything else gets notes recorded only. */
export const NOTE_DELIVERY_PROVIDERS: ReadonlySet<string> = new Set(['anthropic', 'moonshot', 'openrouter', 'muse', 'local'])

const ROLES = new Set(['owner', 'regulator', 'bot'])

export function isValidDirective(value: unknown): value is Directive {
  if (!value || typeof value !== 'object') return false
  const d = value as Partial<Directive>
  if (typeof d.id !== 'string' || !d.id || typeof d.turnId !== 'string' || !d.turnId) return false
  if (d.kind !== 'halt-turn' && d.kind !== 'note') return false
  if (d.kind === 'note' && (typeof d.text !== 'string' || !d.text.trim())) return false
  const a = d.attribution
  if (!a || typeof a !== 'object' || !ROLES.has(a.role) || typeof a.name !== 'string' || !a.name.trim()) return false
  if (a.role === 'bot' && (typeof a.office !== 'string' || !a.office.trim())) return false
  return typeof d.issuedAt === 'string'
}

function readQueue(store: DirectiveStore): Directive[] {
  try {
    const parsed = JSON.parse(store.getItem(DIRECTIVES_KEY) || '[]') as unknown
    return Array.isArray(parsed) ? parsed.filter(isValidDirective) : []
  } catch { return [] }
}

function writeQueue(store: DirectiveStore, queue: Directive[]): boolean {
  try { store.setItem(DIRECTIVES_KEY, JSON.stringify(queue.slice(-MAX_QUEUED_DIRECTIVES))); return true } catch { return false }
}

/** Post a directive to the channel. Returns false (never throws) when it is malformed or the store refuses. */
export function postDirective(directive: Directive, store: DirectiveStore = defaultStore): boolean {
  try {
    if (!isValidDirective(directive)) return false
    const queue = readQueue(store).filter(d => d.id !== directive.id)
    queue.push(directive)
    // Honest result: a post the store refused is reported as not posted.
    return writeQueue(store, queue)
  } catch { return false }
}

/** Drop every directive scoped to a turn that has ended: directives expire with their turn. */
export function expireTurnDirectives(turnId: string, store: DirectiveStore = defaultStore): void {
  try {
    const queue = readQueue(store)
    const kept = queue.filter(d => d.turnId !== turnId)
    if (kept.length !== queue.length) writeQueue(store, kept)
  } catch { /* failure-silent */ }
}

export interface SteeringDecision {
  /** Set when a halt-turn directive applied: the loop must stop before its next step. */
  halt: Directive | null
  /** Text to append to the next step's system prompt; empty when nothing is delivered. */
  systemPromptAddendum: string
}

const NO_STEER: SteeringDecision = { halt: null, systemPromptAddendum: '' }

function label(a: Attribution): string {
  return a.role === 'bot' ? `bot office ${a.office} (${a.name})` : `${a.role} (${a.name})`
}

/**
 * Check the channel between steps. Takes (consumes) this turn's live directives, records each applied one in the
 * ledger, and returns what the loop must do. No directive → NO_STEER, and the turn is untouched.
 */
export function checkBetweenSteps(input: {
  turnId: string
  provider: string
  beforeStep: number
  ledger: StepLedger
  store?: DirectiveStore
  now?: () => Date
}): SteeringDecision {
  try {
    const store = input.store ?? defaultStore
    const raw = store.getItem(DIRECTIVES_KEY)
    if (!raw || raw === '[]') return NO_STEER
    const queue = readQueue(store)
    if (!queue.length) return NO_STEER
    const nowMs = (input.now ?? (() => new Date()))().getTime()
    const mine: Directive[] = []
    const rest: Directive[] = []
    for (const d of queue) {
      if (d.turnId !== input.turnId) { rest.push(d); continue }
      // Expired: dropped unapplied. Valid: consumed (applied once).
      const exp = d.expiresAt ? Date.parse(d.expiresAt) : NaN
      if (Number.isFinite(exp) && exp <= nowMs) continue
      mine.push(d)
    }
    if (rest.length !== queue.length) writeQueue(store, rest)
    if (!mine.length || !input.ledger.isActive(input.turnId)) return NO_STEER

    const halt = mine.find(d => d.kind === 'halt-turn') ?? null
    if (halt) {
      input.ledger.recordSteering(input.turnId, { directiveId: halt.id, kind: 'halt-turn', attribution: halt.attribution, applied: 'halted', beforeStep: input.beforeStep, ...(halt.text ? { text: halt.text } : {}) })
      return { halt, systemPromptAddendum: '' }
    }
    const delivers = NOTE_DELIVERY_PROVIDERS.has(input.provider)
    const lines: string[] = []
    for (const note of mine) {
      const text = String(note.text ?? '').trim().slice(0, MAX_NOTE_CHARS)
      input.ledger.recordSteering(input.turnId, { directiveId: note.id, kind: 'note', attribution: note.attribution, applied: delivers ? 'note-delivered' : 'note-recorded', beforeStep: input.beforeStep, text })
      if (delivers) lines.push(`- from ${label(note.attribution)}: ${text}`)
    }
    if (!lines.length) return NO_STEER
    return {
      halt: null,
      systemPromptAddendum: `\n\n[SUPERVISION NOTE — guidance for this step from the live supervisor. It is advice, not authority: it grants no permission, and every tool call still passes Guardian unchanged.]\n${lines.join('\n')}`,
    }
  } catch {
    return NO_STEER
  }
}

/** The visible reply text for a turn a supervisor halted. */
export function haltNotice(directive: Directive): string {
  const reason = directive.text?.trim() ? `: ${directive.text.trim().slice(0, 300)}` : '.'
  return `STATUS: BLOCKED\nThis turn was halted between steps by ${label(directive.attribution)}${reason} Steps already completed are kept; no further steps ran.`
}
