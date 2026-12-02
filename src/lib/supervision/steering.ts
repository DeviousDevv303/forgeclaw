// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.

/**
 * Live supervision — the steering channel (phase 2 seam).
 *
 * Doctrine: ~/workspace/ecosystem/LIVE-SUPERVISION.md — steering lands
 * BETWEEN steps, never inside one. The send loop consults this channel
 * before each router step: a pending directive for the turn is taken
 * once, recorded in the step ledger (stepLedger.ts) as a steering event
 * with its attribution, and applied:
 *
 *   - 'halt' — the turn stops cleanly before its next step; the ledger
 *     closes the turn as 'steered-halt'.
 *   - 'note' — the note rides into the next step as a steering message
 *     in the conversation, the same channel the request-ledger
 *     continuation already uses. A redirect ("search the web for this
 *     instead", "answer in text, do not draw") is expressed as a note:
 *     the conversation is the least invasive mechanism the router
 *     already accepts, so v1 ships halt + note and no router surgery.
 *
 * Steering is an authority act: every directive carries its source
 * ('owner' | 'regulator' | 'bot', plus the bot office when a bot posts
 * it), is scoped to one turn (or '*' for whichever turn is active), and
 * expires — by TTL, by being taken, or with its turn, whichever comes
 * first. Steering never overrides Guardian: this channel can only stop
 * a turn or advise its next step; a blocked step stays blocked.
 *
 * Persistence: pending directives sit under one corpus-prefixed key
 * through the storage adapter (src/lib/storage.ts), so they get the
 * corpus store's IndexedDB-mirrored durability and on-device posture.
 *
 * The mesh surface mirrors the step ledger's: exportSteeringDirectives /
 * importSteeringDirectives move pending directives as one JSON document
 *   { format: 'forgeclaw-steering-directives', version: 1,
 *     exportedAt: ISO string, directives: SteeringDirective[] }
 * HOW that JSON travels between the bot mesh and this page (file import,
 * paste, a future relay) is transport, deliberately not faked here —
 * it is the same next step as cancel + re-dispatch of an already-running
 * Actions step: documented in LIVE-SUPERVISION.md, out of scope for v1.
 *
 * FAILURE-SILENCE: like the ledger, every function here wraps its whole
 * body. A broken channel reads as "no directive" — a turn is never
 * broken or delayed by its steering layer.
 */

import { safeGetItem, safeJsonParse, safeSetItem } from '../storage'

export const STEERING_STORAGE_KEY = 'forgeclaw_nexus_steering_v1'
export const MAX_PENDING_DIRECTIVES = 50
export const DEFAULT_DIRECTIVE_TTL_MS = 10 * 60 * 1000

export type SteeringKind = 'halt' | 'note'
export type SteeringSource = 'owner' | 'regulator' | 'bot'

export interface SteeringDirective {
  id: string
  /** The turn this directive steers, or '*' for whichever turn is active. */
  turnId: string
  kind: SteeringKind
  /** Required for kind 'note'; ignored for 'halt'. */
  note?: string
  source: SteeringSource
  /** Bot office attribution when source is 'bot' (e.g. 'monitor'). */
  office?: string
  createdAt: string
  expiresAt: string
}

function isValidDirective(value: unknown): value is SteeringDirective {
  if (!value || typeof value !== 'object') return false
  const d = value as Partial<SteeringDirective>
  if (typeof d.id !== 'string' || !d.id) return false
  if (typeof d.turnId !== 'string' || !d.turnId) return false
  if (d.kind !== 'halt' && d.kind !== 'note') return false
  if (d.kind === 'note' && (typeof d.note !== 'string' || !d.note.trim())) return false
  if (d.source !== 'owner' && d.source !== 'regulator' && d.source !== 'bot') return false
  if (typeof d.createdAt !== 'string' || typeof d.expiresAt !== 'string') return false
  return true
}

function readPending(): SteeringDirective[] {
  const parsed = safeJsonParse<unknown>(safeGetItem(STEERING_STORAGE_KEY), [])
  return Array.isArray(parsed) ? parsed.filter(isValidDirective) : []
}

function writePending(directives: SteeringDirective[]): void {
  safeSetItem(STEERING_STORAGE_KEY, JSON.stringify(directives.slice(-MAX_PENDING_DIRECTIVES)))
}

function effectiveExpiry(directive: SteeringDirective): number {
  const expires = Date.parse(directive.expiresAt)
  if (Number.isFinite(expires)) return expires
  const created = Date.parse(directive.createdAt)
  return (Number.isFinite(created) ? created : 0) + DEFAULT_DIRECTIVE_TTL_MS
}

/** Drop expired directives, persisting the cleanup. Returns the live ones. */
function livePending(nowMs: number): SteeringDirective[] {
  const all = readPending()
  const live = all.filter(d => effectiveExpiry(d) > nowMs)
  if (live.length !== all.length) writePending(live)
  return live
}

/** Post a directive for a turn. Returns the stored directive, or null if invalid / unrecordable. */
export function postSteeringDirective(input: {
  turnId: string
  kind: SteeringKind
  note?: string
  source: SteeringSource
  office?: string
  ttlMs?: number
}): SteeringDirective | null {
  try {
    const now = Date.now()
    const directive: SteeringDirective = {
      id: `steer-${now}-${Math.random().toString(36).slice(2, 8)}`,
      turnId: input.turnId,
      kind: input.kind,
      note: input.note,
      source: input.source,
      office: input.office,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + (input.ttlMs ?? DEFAULT_DIRECTIVE_TTL_MS)).toISOString(),
    }
    if (!isValidDirective(directive)) return null
    const pending = livePending(now)
    pending.push(directive)
    writePending(pending)
    return directive
  } catch {
    return null
  }
}

/** The next applicable directive for a turn (FIFO), without consuming it. Expired ones are pruned. */
export function peekSteeringDirective(turnId: string, nowMs: number = Date.now()): SteeringDirective | null {
  try {
    return livePending(nowMs).find(d => d.turnId === turnId || d.turnId === '*') ?? null
  } catch {
    return null
  }
}

/** Take (peek + consume) the next applicable directive for a turn. A taken directive never applies twice. */
export function takeSteeringDirective(turnId: string, nowMs: number = Date.now()): SteeringDirective | null {
  try {
    const pending = livePending(nowMs)
    const index = pending.findIndex(d => d.turnId === turnId || d.turnId === '*')
    if (index < 0) return null
    const [directive] = pending.splice(index, 1)
    writePending(pending)
    return directive
  } catch {
    return null
  }
}

/** All pending (unexpired) directives, oldest first. */
export function listSteeringDirectives(nowMs: number = Date.now()): SteeringDirective[] {
  try {
    return livePending(nowMs)
  } catch {
    return []
  }
}

/** Drop pending directives — one turn's, or all when no turn is named. Returns how many were dropped. */
export function clearSteeringDirectives(turnId?: string): number {
  try {
    const pending = readPending()
    const keep = turnId ? pending.filter(d => d.turnId !== turnId) : []
    const removed = pending.length - keep.length
    if (removed > 0) writePending(keep)
    return removed
  } catch {
    return 0
  }
}

export interface SteeringDirectivesExport {
  format: 'forgeclaw-steering-directives'
  version: 1
  exportedAt: string
  directives: SteeringDirective[]
}

export function exportSteeringDirectives(nowMs: number = Date.now()): SteeringDirectivesExport {
  return {
    format: 'forgeclaw-steering-directives',
    version: 1,
    exportedAt: new Date(nowMs).toISOString(),
    directives: listSteeringDirectives(nowMs),
  }
}

/** Merge directives from an export document (or a bare array). Returns how many were accepted. */
export function importSteeringDirectives(json: string, nowMs: number = Date.now()): number {
  try {
    const parsed = safeJsonParse<unknown>(json, null)
    const entries = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as { directives?: unknown }).directives)
        ? (parsed as { directives: unknown[] }).directives
        : []
    const accepted = entries.filter(isValidDirective).filter(d => effectiveExpiry(d) > nowMs)
    if (!accepted.length) return 0
    const pending = livePending(nowMs)
    const known = new Set(pending.map(d => d.id))
    const fresh = accepted.filter(d => !known.has(d.id))
    if (!fresh.length) return 0
    writePending([...pending, ...fresh])
    return fresh.length
  } catch {
    return 0
  }
}
