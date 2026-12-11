// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
// ─── Public visitor mode ─────────────────────────────────────────────────────
// A visitor of the public site has no GitHub token, so the model workflow is reached through the
// owner's relay (relay/worker.js), which holds a token limited to that one workflow. The owner's own
// browser has a token and never uses the relay. Nothing of the owner's session (keys, NEXUS, tools) is
// involved: the relay only runs the chat model and returns its text.

import { mirrorCredential } from './credentialVault'
import type { ResearchReport } from './deepResearch'
import { translate } from './i18n'

export const PUBLIC_RELAY_URL: string = (import.meta.env.VITE_PUBLIC_RELAY_URL as string | undefined)?.trim().replace(/\/+$/, '') ?? ''
export const PUBLIC_RELAY_MAX_WAIT_MS = 20 * 60 * 1000

/** Visitor mode: a relay is configured for this build and this browser has no GitHub token. */
export function isPublicVisitor(ghToken: string, relayUrl = PUBLIC_RELAY_URL): boolean {
  return !!relayUrl && !ghToken.trim()
}

// ─── Family mode ─────────────────────────────────────────────────────────────
// The owner shares one simple code with family (entered once in Settings → GitHub). A browser
// holding the code is not a visitor: the relay's family tier performs its GitHub Actions calls
// with the relay's own token (see relay/worker.js), so chat, Nexus, tools and images work as
// they do for the owner. The code lives only in this browser's localStorage and is sent only
// to the relay, as a Bearer header on rewritten Actions calls (see githubFetch.ts).

export const FAMILY_CODE_KEY = 'forgeclaw_family_code'

export function getFamilyCode(): string {
  try { return (localStorage.getItem(FAMILY_CODE_KEY) || '').trim() } catch { return '' }
}

export function setFamilyCode(code: string): void {
  try {
    const value = code.trim()
    const previous = (localStorage.getItem(FAMILY_CODE_KEY) || '').trim()
    if (value) localStorage.setItem(FAMILY_CODE_KEY, value)
    else localStorage.removeItem(FAMILY_CODE_KEY)
    void mirrorCredential(FAMILY_CODE_KEY, value || null)
    // A different code has not been verified yet.
    if (value !== previous) { localStorage.removeItem(FAMILY_CODE_VERIFIED_KEY); void mirrorCredential(FAMILY_CODE_VERIFIED_KEY, null) }
  } catch { /* storage unavailable: family mode simply stays off */ }
}

// Owner directive 2026-12-10: once a code is verified on a device it keeps working for good —
// no renewal, no automatic wipe. The device remembers that its stored code was verified, so
// family mode is on at startup even before (or without) a relay answer. Only the owner ends
// access, by removing the code from the relay; this marker never grants anything the relay
// refuses, because the relay still checks the code on every call.
export const FAMILY_CODE_VERIFIED_KEY = 'forgeclaw_family_code_verified'

export function isStoredFamilyCodeVerified(): boolean {
  try { return !!getFamilyCode() && localStorage.getItem(FAMILY_CODE_VERIFIED_KEY) === '1' } catch { return false }
}

export function markFamilyCodeVerified(verified: boolean): void {
  try {
    if (verified) localStorage.setItem(FAMILY_CODE_VERIFIED_KEY, '1')
    else localStorage.removeItem(FAMILY_CODE_VERIFIED_KEY)
    void mirrorCredential(FAMILY_CODE_VERIFIED_KEY, verified ? '1' : null)
  } catch { /* storage unavailable */ }
}

export interface FamilyCodeValidationOptions {
  relayUrl?: string
  fetchImpl?: typeof fetch
}

/**
 * The relay answered and said no (401/403): the code itself is wrong or was revoked. No error
 * clears a stored code any more (owner directive 2026-12-10); a rejection only turns family
 * mode off until the relay accepts the code again. Every other failure (relay 503 while unconfigured, network, other status) is
 * transient and says nothing about the code — clearing on those stranded Layla's device on
 * 2026-12-06, when every verify ran while the relay still lacked its GITHUB_TOKEN.
 */
export class FamilyCodeRejectedError extends Error {
  constructor(message = 'That family code was not accepted.') {
    super(message)
    this.name = 'FamilyCodeRejectedError'
  }
}

export function isFamilyCodeRejection(error: unknown): error is FamilyCodeRejectedError {
  return error instanceof FamilyCodeRejectedError
}

/** Validate family access through the existing, read-only allowlisted workflow-runs route. */
export async function validateFamilyCode(code: string, options: FamilyCodeValidationOptions = {}): Promise<void> {
  const relay = (options.relayUrl ?? PUBLIC_RELAY_URL).trim().replace(/\/+$/, '')
  if (!relay) throw new Error('Family access is not configured for this site.')
  const value = code.trim()
  if (!value) throw new Error('Enter a family code.')
  let response: Response
  try {
    response = await (options.fetchImpl ?? fetch)(`${relay}/v1/family/repos/DeviousDevv303/forgeclaw/actions/workflows/qwen3-8b.yml/runs?per_page=1`, {
      method: 'GET', headers: { Authorization: `Bearer ${value}` },
    })
  } catch {
    throw new Error('Could not reach family access validation. Check your connection and try again.')
  }
  if (response.ok) return
  if (response.status === 401 || response.status === 403) throw new FamilyCodeRejectedError()
  if (response.status === 503) throw new Error('Family access is not configured on the relay.')
  throw new Error(`Family access could not be verified (relay ${response.status}).`)
}

/** True when this browser is a plain visitor: public-visitor conditions and no family code. */
export function isVisitor(ghToken: string, relayUrl = PUBLIC_RELAY_URL, verifiedFamilyCode?: string): boolean {
  return isPublicVisitor(ghToken, relayUrl) && !(verifiedFamilyCode === undefined ? getFamilyCode() : verifiedFamilyCode.trim()) && !hasOwnerRelayKey()
}

/**
 * The relay owner key (fc_relay_owner_key) is provisioned only from the owner's own GitHub token (#533) and is never
 * on a family or visitor device. A browser holding it is the owner's, even when gh_token is missing from its storage
 * (owner report 2026-12-11): it is not shown the visitor surface or told to enter the family code.
 */
export function hasOwnerRelayKey(): boolean {
  try { return !!(localStorage.getItem('fc_relay_owner_key') || '').trim() } catch { return false }
}

export const PUBLIC_MODE_NOTICE = translate('en', 'public.notice')

export interface PublicReasoningOptions {
  relayUrl?: string
  signal?: AbortSignal
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}

async function relayError(res: Response): Promise<string> {
  const body = await res.json().catch(() => ({})) as { error?: string }
  return body.error || `relay ${res.status}`
}

/** Context the relay accepts with a task: gathered web evidence, about 4K tokens of the model's 16K window. */
export const PUBLIC_RELAY_MAX_CONTEXT_CHARS = 16_000

/** Start a relay job, then poll it until it is done; returns the final state. */
async function runRelayJob<T extends { status: string; conclusion?: string }>(route: 'reason' | 'research', payload: Record<string, string>, what: string, options: PublicReasoningOptions): Promise<{ invocationId: string; state: T }> {
  const relay = options.relayUrl ?? PUBLIC_RELAY_URL
  if (!relay) throw new Error('Public mode is not configured for this site.')
  const doFetch = options.fetchImpl ?? fetch
  const sleep = options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)))
  const now = options.now ?? Date.now
  const start = await doFetch(`${relay}/v1/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: options.signal })
  if (!start.ok) throw new Error(`${what} could not start: ${await relayError(start)}`)
  const { invocation_id: invocationId } = await start.json() as { invocation_id: string }
  const began = now()
  for (let attempt = 0; now() - began < PUBLIC_RELAY_MAX_WAIT_MS; attempt++) {
    if (options.signal?.aborted) throw new DOMException('Run aborted', 'AbortError')
    if (attempt) await sleep(route === 'research' ? 5_000 : 10_000)
    const res = await doFetch(`${relay}/v1/${route}/${encodeURIComponent(invocationId)}`, { signal: options.signal })
    if (!res.ok) throw new Error(`${what} failed: ${await relayError(res)}`)
    const state = await res.json() as T
    if (state.status === 'done') return { invocationId, state }
    if (state.status === 'failed') throw new Error(`${what} run ${invocationId} failed (${state.conclusion || 'unknown'}).`)
  }
  throw new Error(`${what} did not answer within ${PUBLIC_RELAY_MAX_WAIT_MS / 60000} minutes (run ${invocationId}).`)
}

/** Ask the public model through the relay and wait for its answer. Evidence goes in context, not the task. */
export async function runPublicReasoning(task: string, options: PublicReasoningOptions & { context?: string } = {}): Promise<{ invocationId: string; result: string; model: string }> {
  const payload: Record<string, string> = { task: task.slice(0, 4000) }
  if (options.context?.trim()) payload.context = options.context.trim().slice(0, PUBLIC_RELAY_MAX_CONTEXT_CHARS)
  const { invocationId, state } = await runRelayJob<{ status: string; result?: string; model?: string; conclusion?: string }>('reason', payload, 'The public model', options)
  return { invocationId, result: state.result || '', model: state.model || '' }
}

/** Live web research for a visitor, through the relay (deep-research.yml). */
export async function runPublicResearch(question: string, options: PublicReasoningOptions = {}): Promise<{ invocationId: string; report: ResearchReport; runUrl: string }> {
  const { invocationId, state } = await runRelayJob<{ status: string; report?: ResearchReport; run_url?: string; conclusion?: string }>('research', { question: question.trim().slice(0, 500) }, 'Web research', options)
  if (!state.report) throw new Error(`Web research run ${invocationId} returned no report.`)
  return { invocationId, report: state.report, runUrl: state.run_url || '' }
}
