// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
//
// DELIVERY GUARANTEE for a Nexus Intelligence run the PAGE dispatched (owner order 2026-12-16).
//
// 2026-12-16 19:07Z: the Query Runner hand-off failed to fetch, the turn ran in the page, the page dispatched Nexus run
// 49880346858, the run published its segment to nexus-results at 19:08:07Z — and the reply sat on "Still working". Nothing
// but the page's own loop was waiting for that result, and the loop had stopped. A request is done when its answer RENDERS
// IN THE CHAT, not when its result reaches a branch.
//
// So every page-side Nexus dispatch is recorded here (invocation id, reply id, time, and the turn as it stood), and a
// reconciler (useNexusDelivery.ts) sweeps while any is open and on every app open or return:
//   • the page's loop still has it and picks it up → nothing to do; the reply renders and the record is discharged;
//   • the result is published and the loop is gone (left, reloaded) or wedged for PICKUP_GRACE_MS → the turn continues
//     from that result on the Query Runner, into the SAME reply (useQueryRuns renders it on any later open);
//   • no result past the run's window → the reply fails legibly with the run id; never an endless spinner.
// A record is discharged only when its reply has rendered (or the reply is gone). Branch publication never discharges it.
//
// Why "continue the turn" and not "paste the result": under the seated policy (seat.json direct_answers 'qwen', owner
// 2026-12-06/14: "Qwen answers for Nexus, and Nexus trains on that data, until Nexus can walk alone") a Nexus segment is
// a tool decision or a hand-off to Qwen, never the answer itself; its raw grammar is never shown (formatNexusResultText).
// The continuation runs the same router the page would have, with the same tool result text (nexusToolResultText).
//
// forgeTools.ts is a protected path (.github/protected-paths.txt), so nothing here changes it: a dispatch is seen through
// the run journal the tool already writes (workflow_dispatch, needle = invocation id), and the tool's success/failure text
// is rebuilt by nexusToolResultText below, which a parity test pins to the real executeTool output (nexusDelivery.test.ts).

import type { AIMessage, AIToolDef } from './ai/types'
import { NEXUS_CHECKPOINT_SHA256, NEXUS_MODEL_ID, NEXUS_RUN_LABEL } from './ai/nexusSeat'
import type { ToolContext } from './forgeTools'
import { formatNexusResultText } from './forgeTools'
import { downloadNexusResult, findNexusRun, NEXUS_MAX_WAIT_MS, type NexusResultDelivery } from './nexusArtifact'
import type { JournalEntry, RunJournal } from './runRollback'

const STORAGE_KEY = 'fc_nexus_deliveries_v1'
const MAX_RECORDS = 12
/** A published result the page's live loop has not picked up within this long is a pickup failure (owner's 2-minute rule). */
export const PICKUP_GRACE_MS = 2 * 60 * 1000
/** No result this long after dispatch: the run's own window (20-minute job) is over. Fail legibly. */
export const DELIVERY_WINDOW_MS = NEXUS_MAX_WAIT_MS + 2 * 60 * 1000
/** A finished run whose result cannot be read for this long fails legibly instead of spinning. */
export const UNREADABLE_LIMIT_MS = 5 * 60 * 1000
/** Handing the published result on to the Query Runner keeps failing for this long: fail legibly. */
export const HANDOFF_LIMIT_MS = 10 * 60 * 1000
/** A picture larger than this is not kept in the record (storage space); the continuation runs without it. */
const MAX_KEPT_IMAGE_CHARS = 200_000

/** The turn as it stood when Nexus was dispatched: what the Query Runner needs to continue it. */
export interface NexusContinuation {
  provider: string
  model: string
  systemPrompt: string
  tools: AIToolDef[]
  messages: AIMessage[]
  question: string
  owner: string
  repo: string
  responseLanguage?: string
  guardianPosture?: 'autonomous' | 'operator-shell' | 'full-cosign'
  repositoryTask?: boolean
}

export interface NexusDeliveryRecord {
  invocationId: string
  /** The chat reply this run's answer belongs in. */
  messageId: string
  dispatchedAt: number
  owner: string
  repo: string
  ref: string
  /** The nexus_reason call that dispatched it (the continuation replays its result under this id). */
  call: { id: string; name: string; input: Record<string, unknown> }
  continuation?: NexusContinuation
  /** The page's loop had the result in hand at this time. */
  consumedAt?: number
  /** The Query Runner run now carrying the turn (useQueryRuns renders it into the reply). */
  handoffRunId?: string
  handoffFailures?: number
  handoffError?: string
  firstHandoffFailureAt?: number
}

export function loadNexusDeliveries(): NexusDeliveryRecord[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]') as unknown
    return Array.isArray(parsed)
      ? parsed.filter((r): r is NexusDeliveryRecord => !!r && typeof (r as NexusDeliveryRecord).invocationId === 'string' && typeof (r as NexusDeliveryRecord).messageId === 'string')
      : []
  } catch { return [] }
}

function save(records: NexusDeliveryRecord[]): void {
  const kept = records.slice(-MAX_RECORDS)
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(kept))
  } catch {
    // Out of space: keep the records without their turn copies, so the reply still fails legibly instead of spinning.
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(kept.map(r => ({ ...r, continuation: undefined })))) } catch { /* storage unavailable */ }
  }
}

/** Drops pictures too large to keep, so one big attachment cannot push the record out of storage. */
function keepable(messages: AIMessage[]): AIMessage[] {
  return messages.map(m => (m.image_url && m.image_url.length > MAX_KEPT_IMAGE_CHARS ? { ...m, image_url: undefined } : m))
}

export function recordNexusDispatch(record: NexusDeliveryRecord): void {
  const entry = record.continuation ? { ...record, continuation: { ...record.continuation, messages: keepable(record.continuation.messages) } } : record
  save([...loadNexusDeliveries().filter(r => r.invocationId !== record.invocationId), entry])
}

export function updateNexusDelivery(invocationId: string, patch: Partial<NexusDeliveryRecord>): void {
  save(loadNexusDeliveries().map(r => (r.invocationId === invocationId ? { ...r, ...patch } : r)))
}

export function markNexusConsumed(invocationId: string, at = Date.now()): void {
  updateNexusDelivery(invocationId, { consumedAt: at })
}

export function forgetNexusDelivery(invocationId: string): void {
  save(loadNexusDeliveries().filter(r => r.invocationId !== invocationId))
}

export function forgetNexusDeliveriesFor(messageId: string): void {
  save(loadNexusDeliveries().filter(r => r.messageId !== messageId))
}

/** Reply ids the reconciler still owns: on a reload these are never marked "Interrupted" or re-sent. */
export function openDeliveryMessageIds(records = loadNexusDeliveries()): Set<string> {
  return new Set(records.map(r => r.messageId))
}

export interface DeliveryState {
  /** The reply as the chat shows it now; undefined when it is gone (wiped, STOP). */
  message?: { streaming?: boolean; agentPhase?: string }
  /** The page's send loop for this reply is still running. */
  loopAlive: boolean
  /** A saved Qwen run belongs to this reply: the Qwen re-attach path owns it (App.tsx resumeOrphanedQwenRun). */
  qwenOwns: boolean
  /** The hand-off run is still followed by useQueryRuns (it forgets a run just before rendering its answer or failure). */
  handoffPending: boolean
}

export type DeliveryAction =
  | { kind: 'discharge'; why: string }
  | { kind: 'wait'; why: string }
  | { kind: 'observe' }
  /** The live loop never picked the published result up: stop it quietly, then continue from the result. */
  | { kind: 'take-over'; toolOutput: string; runUrl: string }
  /** Nothing is waiting for the published result: continue the turn from it. */
  | { kind: 'continue'; toolOutput: string; runUrl: string }
  | { kind: 'fail'; text: string }

/** What can be decided from the chat alone, before asking GitHub. */
export function decideFromChat(record: NexusDeliveryRecord, state: DeliveryState): DeliveryAction {
  if (!state.message) return { kind: 'discharge', why: 'the reply is gone' }
  if (record.handoffRunId) {
    return state.handoffPending
      ? { kind: 'wait', why: 'the Query Runner carries the turn' }
      : { kind: 'discharge', why: 'the Query Runner run rendered into the reply' }
  }
  if (!state.message.streaming && state.message.agentPhase === 'COMPLETE') return { kind: 'discharge', why: 'the answer rendered' }
  if (record.consumedAt) {
    if (state.loopAlive || state.qwenOwns) return { kind: 'wait', why: 'the page has the result and is still writing the answer' }
    // The loop took the result and ended the reply itself (answer or a legible failure): that render is the delivery.
    if (!state.message.streaming) return { kind: 'discharge', why: 'the page rendered its outcome from this result' }
  }
  if (!state.loopAlive && state.qwenOwns) return { kind: 'wait', why: 'the saved Qwen run owns this reply' }
  return { kind: 'observe' }
}

export type NexusObservation =
  | { kind: 'not-listed' }
  | { kind: 'running'; runUrl: string }
  | { kind: 'finished'; runUrl: string; finishedAt: number; toolOutput: string }
  | { kind: 'unreadable'; runUrl: string; finishedAt: number; reason: string }

const minutes = (ms: number) => Math.round(ms / 60000)

/** What to do once GitHub has been asked about the run. */
export function decideFromRun(record: NexusDeliveryRecord, state: DeliveryState, observed: NexusObservation, now = Date.now()): DeliveryAction {
  if (observed.kind === 'not-listed' || observed.kind === 'running') {
    if (now - record.dispatchedAt <= DELIVERY_WINDOW_MS) return { kind: 'wait', why: 'the run has not finished' }
    const where = observed.kind === 'running' ? ` Its run is still not finished: ${observed.runUrl}` : ' GitHub never listed a run for it.'
    return { kind: 'fail', text: `⚠ Nexus Intelligence run ${record.invocationId} published no result within ${minutes(DELIVERY_WINDOW_MS)} minutes of being dispatched, so ForgeClaw stopped waiting.${where} Send the question again to retry.` }
  }
  if (observed.kind === 'unreadable') {
    if (now - observed.finishedAt <= UNREADABLE_LIMIT_MS) return { kind: 'wait', why: 'the run finished; its result is not readable yet' }
    return { kind: 'fail', text: `⚠ Nexus Intelligence run ${record.invocationId} finished (${observed.runUrl}), but its result could not be read for ${minutes(UNREADABLE_LIMIT_MS)} minutes: ${observed.reason.slice(0, 200)} Send the question again to retry.` }
  }
  if (!record.continuation) {
    return { kind: 'fail', text: `⚠ Nexus Intelligence run ${record.invocationId} finished (${observed.runUrl}), but this device kept no copy of the turn to continue it from, so its answer cannot be written. Send the question again to retry.` }
  }
  if (record.handoffFailures && record.firstHandoffFailureAt && now - record.firstHandoffFailureAt > HANDOFF_LIMIT_MS) {
    return { kind: 'fail', text: `⚠ Nexus Intelligence run ${record.invocationId} finished (${observed.runUrl}), but handing its result on to write the answer kept failing for ${minutes(HANDOFF_LIMIT_MS)} minutes (${(record.handoffError || 'unknown').slice(0, 200)}). Send the question again to retry.` }
  }
  if (state.loopAlive) {
    return now - observed.finishedAt >= PICKUP_GRACE_MS
      ? { kind: 'take-over', toolOutput: observed.toolOutput, runUrl: observed.runUrl }
      : { kind: 'wait', why: 'the page loop has time left to pick the result up' }
  }
  return { kind: 'continue', toolOutput: observed.toolOutput, runUrl: observed.runUrl }
}

/**
 * The nexus_reason tool result for a finished run, byte-for-byte what forgeTools' nexus_reason case returns after
 * waitForNexusResult (pinned by the parity test), so a result picked up late reads exactly like one the loop waited for.
 */
export function nexusToolResultText(
  invocationId: string,
  owner: string,
  repo: string,
  ref: string,
  completed: { run: { html_url: string; conclusion: string | null } } & NexusResultDelivery,
): string {
  if (completed.runFailed || completed.result.startsWith('[NEXUS RUN FAILED]')) {
    return `[TOOL ERROR] Nexus Intelligence run ${completed.run.html_url} failed on the runner: ${completed.result.replace(/^\[NEXUS RUN FAILED\]\s*/, '').slice(0, 300)}`
  }
  if (completed.run.conclusion !== 'success') {
    return `[TOOL ERROR] Nexus Intelligence run ${completed.run.html_url} concluded as "${completed.run.conclusion}". Its result segment was withheld because the GitHub Actions run did not succeed.`
  }
  if (!completed.result) {
    return `[TOOL ERROR] Nexus Intelligence run ${completed.run.html_url} finished but produced an empty segment, so there is no answer to show.`
  }
  if (completed.checkpointSha256 !== NEXUS_CHECKPOINT_SHA256) {
    const observed = completed.checkpointSha256 ? `sha256=${completed.checkpointSha256}` : 'checkpoint metadata unavailable'
    return `[TOOL ERROR] Nexus Intelligence run ${completed.run.html_url} did not verify the ${NEXUS_RUN_LABEL} checkpoint (${observed}); no answer was accepted.`
  }
  const checkpoint = `${NEXUS_MODEL_ID}-sha256-${NEXUS_CHECKPOINT_SHA256.slice(0, 12)}`
  const trim = completed.promptTrimmed ? '; prompt-trimmed=true' : ''
  const stages = `Stages: dispatch=accepted; run-discovery=correlated; run-poll=completed-successfully; result-retrieval=${completed.source}; result-extraction=complete; checkpoint=${checkpoint}${trim}.`
  return formatNexusResultText(invocationId, owner, repo, ref, stages, completed.run.html_url, completed.result)
}

/**
 * Watches the run journal while ONE nexus_reason call executes, and reports each Nexus dispatch it records (the tool writes
 * `workflow_dispatch` with the invocation id as its needle the moment GitHub accepts the dispatch). stop() restores the
 * journal and returns the invocation ids seen, so the caller can mark them consumed once the call is over.
 */
export function watchNexusDispatches(journal: RunJournal | null, onDispatch: (invocationId: string, dispatchedAt: number) => void): { stop: () => string[] } {
  if (!journal) return { stop: () => [] }
  const seen: string[] = []
  const original = journal.record
  journal.record = (entry: JournalEntry) => {
    original.call(journal, entry)
    if (entry.kind === 'workflow_dispatch' && entry.workflow === 'nexus-intelligence.yml' && entry.needle) {
      seen.push(entry.needle)
      try { onDispatch(entry.needle, entry.since ?? Date.now()) } catch { /* recording is best-effort */ }
    }
  }
  return { stop: () => { journal.record = original; return seen } }
}

/** Asks GitHub where this record's run stands, and reads its result once it has finished. */
export async function observeNexusRun(ctx: ToolContext, record: NexusDeliveryRecord, now = Date.now()): Promise<NexusObservation> {
  const run = await findNexusRun(ctx, record.owner, record.repo, record.invocationId, record.dispatchedAt)
  if (!run) return { kind: 'not-listed' }
  if (run.status !== 'completed') return { kind: 'running', runUrl: run.html_url }
  const finishedAt = Date.parse(run.updated_at ?? '') || now
  try {
    const delivery = await downloadNexusResult(ctx, record.owner, record.repo, run.id, record.invocationId)
    return { kind: 'finished', runUrl: run.html_url, finishedAt, toolOutput: nexusToolResultText(record.invocationId, record.owner, record.repo, record.ref, { run, ...delivery }) }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    // The same text the page's tool would have produced (waitForNexusResult): a failed run with no readable result is still
    // a finished step, and the router answers it (Qwen, under the seated policy) exactly as it would in the page.
    if (run.conclusion !== 'success') {
      return { kind: 'finished', runUrl: run.html_url, finishedAt, toolOutput: `[TOOL ERROR] nexus-result: Nexus run #${run.run_number} concluded as "${run.conclusion}" and its runner result could not be retrieved: ${detail}` }
    }
    return { kind: 'unreadable', runUrl: run.html_url, finishedAt, reason: detail }
  }
}

/** The conversation the Query Runner continues: the turn as dispatched, plus the nexus_reason call and its result. */
export function continuationMessages(record: NexusDeliveryRecord, toolOutput: string): AIMessage[] {
  return [
    ...(record.continuation?.messages ?? []),
    { role: 'assistant', content: '', tool_calls: [{ id: record.call.id, name: record.call.name, input: record.call.input }] },
    { role: 'tool', content: toolOutput, tool_call_id: record.call.id },
  ]
}
