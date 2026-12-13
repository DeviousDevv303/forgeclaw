// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
//
// The app's side of the Query Runner (protocol.ts): start a background run, follow it, stop it, and remember
// which runs this device is waiting on so a page opened later picks them back up.

import { getPayloadKey, openWithKey, sealWithKey } from '../payloadSeal'
import { shrinkImageForInline, VISION_INLINE_MAX_CHARS } from '../visionInput'
import { ensureRunsBranch, readRunFile, writeRunFile, type BranchStore } from './branchStore'
import {
  BACKGROUND_PROVIDERS, finalPath, QUERY_RUNNER_WORKFLOW, requestPath, stepPath,
  type QueryRunFinal, type QueryRunRequest, type QueryRunStep,
} from './protocol'

const API = 'https://api.github.com'
export const BACKGROUND_SETTING_KEY = 'fc_background_queries'
const PENDING_KEY = 'fc_query_runs_v1'
/** A run older than this is given up on by the follower (the workflow is killed at 100 minutes). */
export const QUERY_RUN_MAX_AGE_MS = 2 * 60 * 60 * 1000

export interface PendingQueryRun {
  runId: string
  messageId: string
  question: string
  provider: string
  startedAt: number
  /** Steps already shown, so a reload does not re-read them all. */
  seenSteps?: number
}

/**
 * On unless the owner turned it off (owner order 2026-12-13: "run a query, take off, come back and it renders"): a toggle
 * that has to be remembered before every query is not that. Turns that cannot run in the background run in the page anyway.
 */
export function backgroundQueriesEnabled(): boolean {
  try { return localStorage.getItem(BACKGROUND_SETTING_KEY) !== '0' } catch { return true }
}
export function setBackgroundQueriesEnabled(on: boolean): void {
  try { localStorage.setItem(BACKGROUND_SETTING_KEY, on ? '1' : '0') } catch { /* storage unavailable: the default (on) stands */ }
}

/** Why this turn cannot run in the background, or null when it can. */
export function backgroundRefusal(provider: string, ghToken: string): string | null {
  if (!ghToken.trim()) return 'Background runs need the owner\'s GitHub token on this device.'
  if (!BACKGROUND_PROVIDERS.has(provider)) return `Background runs work with Nexus Intelligence and Qwen; ${provider} keeps its key on this device, so it runs here.`
  return null
}

/**
 * The attached picture as the background runner can use it. The runner has no canvas, and the vision workflow takes at most
 * VISION_INLINE_MAX_CHARS of JPEG, so the picture is resized here, in the page, before it travels (sealed). A public https
 * URL travels as it is. If this device cannot resize it either, the original goes and the runner says why it cannot send it.
 */
export async function pictureForBackground(image: string | undefined, shrink = shrinkImageForInline): Promise<string | undefined> {
  if (!image || !image.startsWith('data:')) return image
  try { return `data:image/jpeg;base64,${await shrink(image, VISION_INLINE_MAX_CHARS)}` } catch { return image }
}

export function loadPendingRuns(): PendingQueryRun[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(PENDING_KEY) || '[]') as unknown
    return Array.isArray(parsed) ? parsed.filter((r): r is PendingQueryRun => !!r && typeof (r as PendingQueryRun).runId === 'string') : []
  } catch { return [] }
}
function savePendingRuns(runs: PendingQueryRun[]): void {
  try { localStorage.setItem(PENDING_KEY, JSON.stringify(runs.slice(-20))) } catch { /* storage full: the run still finishes; this device just stops following it */ }
}
export function rememberRun(run: PendingQueryRun): void { savePendingRuns([...loadPendingRuns().filter(r => r.runId !== run.runId), run]) }
export function updateRun(runId: string, patch: Partial<PendingQueryRun>): void { savePendingRuns(loadPendingRuns().map(r => (r.runId === runId ? { ...r, ...patch } : r))) }
export function forgetRun(runId: string): void { savePendingRuns(loadPendingRuns().filter(r => r.runId !== runId)) }

async function requireKey(): Promise<CryptoKey> {
  const key = await getPayloadKey()
  // Never fall back to plain text: the request would sit readable on a public branch.
  if (!key) throw new Error('Background run not started: this device has no payload key, so the request could not be encrypted. Open Settings → relay owner key, then try again.')
  return key
}

/** Writes the sealed request and dispatches the workflow. Throws with a reason the user can act on. */
export async function startQueryRun(store: BranchStore, request: QueryRunRequest): Promise<void> {
  const key = await requireKey()
  await ensureRunsBranch(store)
  await writeRunFile(store, requestPath(request.runId), await sealWithKey(JSON.stringify(request), key), `query-run ${request.runId} request`)
  const res = await (store.fetchImpl ?? fetch)(`${API}/repos/${store.owner}/${store.repo}/actions/workflows/${QUERY_RUNNER_WORKFLOW}/dispatches`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${store.token}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ ref: 'main', inputs: { run_id: request.runId } }),
  })
  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    throw new Error(`Background run not started: dispatching ${QUERY_RUNNER_WORKFLOW} failed (GitHub HTTP ${res.status}${detail ? `: ${detail.slice(0, 160)}` : ''}).`)
  }
}

export interface QueryRunProgress {
  steps: QueryRunStep[]
  final: QueryRunFinal | null
}

/** Reads the steps after `afterStep` (up to `max`), and the final record if it exists. */
export async function readQueryRun(store: BranchStore, runId: string, afterStep = 0, max = 25): Promise<QueryRunProgress> {
  const key = await requireKey()
  const open = async <T>(text: string) => JSON.parse(await openWithKey(text, key)) as T
  const finalText = await readRunFile(store, finalPath(runId))
  const steps: QueryRunStep[] = []
  for (let n = afterStep + 1; n <= afterStep + max; n++) {
    const text = await readRunFile(store, stepPath(runId, n))
    if (text === null) break
    steps.push(await open<QueryRunStep>(text))
  }
  return { steps, final: finalText === null ? null : await open<QueryRunFinal>(finalText) }
}

export interface QueryRunWorkflow { id: number; status: string; conclusion: string | null; url: string }

/** The workflow run carrying this query (its run-name holds the run id), or null while GitHub has not listed it yet. */
export async function findQueryRunWorkflow(store: BranchStore, runId: string): Promise<QueryRunWorkflow | null> {
  const res = await (store.fetchImpl ?? fetch)(`${API}/repos/${store.owner}/${store.repo}/actions/workflows/${QUERY_RUNNER_WORKFLOW}/runs?per_page=30&event=workflow_dispatch`, {
    headers: { Authorization: `Bearer ${store.token}`, Accept: 'application/vnd.github+json' }, cache: 'no-store',
  })
  if (!res.ok) return null
  const body = await res.json() as { workflow_runs?: Array<{ id: number; status: string; conclusion: string | null; html_url: string; display_title?: string; name?: string }> }
  const run = body.workflow_runs?.find(r => (r.display_title || r.name || '').includes(runId))
  return run ? { id: run.id, status: run.status, conclusion: run.conclusion, url: run.html_url } : null
}

export async function cancelQueryRun(store: BranchStore, runId: string): Promise<boolean> {
  const run = await findQueryRunWorkflow(store, runId)
  if (!run || run.status === 'completed') return false
  const res = await (store.fetchImpl ?? fetch)(`${API}/repos/${store.owner}/${store.repo}/actions/runs/${run.id}/cancel`, {
    method: 'POST', headers: { Authorization: `Bearer ${store.token}`, Accept: 'application/vnd.github+json' },
  })
  return res.ok || res.status === 409
}

/** One line per step for the live bubble. */
export function describeStep(step: QueryRunStep): string {
  if (step.kind === 'note') return `· ${step.text ?? ''}`
  if (step.kind === 'tool') return `${step.ok === false ? '✗' : '✓'} ${step.tool}${step.input && step.input !== '{}' ? ` ${step.input}` : ''}`
  if (step.ok === false) return `✗ model step failed: ${step.output ?? ''}`
  return `→ ${step.model || step.provider || 'model'}${step.stopReason ? ` (${step.stopReason})` : ''}`
}

/** The live bubble while a run is going: what it is doing now and the last few steps. */
export function progressText(steps: QueryRunStep[], startedAt: number, now = Date.now()): string {
  const minutes = Math.max(0, Math.round((now - startedAt) / 60000))
  const recent = steps.slice(-6).map(describeStep)
  return [
    `⏳ Running in the background: you can leave the app; the answer appears here when it is done. (${steps.length} step${steps.length === 1 ? '' : 's'}, ${minutes} min)`,
    ...(recent.length ? ['', ...recent] : ['', 'Waiting for the runner to start…']),
  ].join('\n')
}
