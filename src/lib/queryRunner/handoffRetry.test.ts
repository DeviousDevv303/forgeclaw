// @vitest-environment jsdom
// Reliable hand-off (owner order 2026-12-16): the 19:07Z turn's hand-off died on one "Failed to fetch" and the turn ran in the
// page instead, where leaving the app stranded its answer. startQueryRun now retries network failures, the run is recorded
// before the dispatch, and a retry never dispatches a run GitHub already started.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetPayloadKeyForTests } from '../payloadSeal'
import { HANDOFF_RETRY, isHandoffNetworkError, loadPendingRuns, startQueryRun } from './client'
import type { QueryRunRequest } from './protocol'

const KEY_B64 = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i + 7)))
const RUN = 'qr-mxq9zzzz-a1b2c3'
const REQUEST: QueryRunRequest = { v: 1, runId: RUN, createdAt: '2026-12-16T19:05:00Z', provider: 'nexus-intelligence', model: 'nexus-run39', systemPrompt: 's', messages: [{ role: 'user', content: 'q' }], tools: [], owner: 'o', repo: 'r', question: 'q' }
const saved = { ...HANDOFF_RETRY, delaysMs: [...HANDOFF_RETRY.delaysMs], confirmDelaysMs: [...HANDOFF_RETRY.confirmDelaysMs] }

interface Script { refFailures?: number; dispatch?: Array<'network' | 'accepted-lost' | 204 | 500 | 422>; listed?: () => boolean }
function github(script: Script) {
  let refFailures = script.refFailures ?? 0
  const plan = [...(script.dispatch ?? [204])]
  let started = false
  const dispatches: string[] = []
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input); const method = init.method || 'GET'
    if (url.endsWith('/git/ref/heads/query-runs')) {
      if (refFailures > 0) { refFailures--; throw new TypeError('Failed to fetch') }
      return Response.json({ object: { sha: 'x' } })
    }
    if (/\/contents\//.test(url) && method === 'PUT') return Response.json({}, { status: 201 })
    if (url.includes('/dispatches')) {
      const step = plan.shift() ?? 204
      dispatches.push(String(step))
      if (step === 'network') throw new TypeError('Failed to fetch')
      if (step === 'accepted-lost') { started = true; throw new TypeError('Load failed') }
      if (step === 204) { started = true; return new Response(null, { status: 204 }) }
      return new Response('nope', { status: step })
    }
    if (url.includes('/actions/workflows/query-runner.yml/runs')) {
      const listed = script.listed ? script.listed() : started
      return Response.json({ workflow_runs: listed ? [{ id: 9, status: 'queued', conclusion: null, html_url: 'u', display_title: `Query Runner ${RUN}` }] : [] })
    }
    return new Response('{}', { status: 404 })
  })
  return { dispatches, store: { token: 't', owner: 'o', repo: 'r', fetchImpl: fetchImpl as unknown as typeof fetch } }
}

beforeEach(() => {
  localStorage.clear(); __resetPayloadKeyForTests(); localStorage.setItem('fc_payload_key_v1', KEY_B64)
  HANDOFF_RETRY.delaysMs = [0, 1, 1, 1]; HANDOFF_RETRY.confirmDelaysMs = [1, 1]
})
afterEach(() => { HANDOFF_RETRY.delaysMs = saved.delaysMs; HANDOFF_RETRY.confirmDelaysMs = saved.confirmDelaysMs })

describe('reliable Query Runner hand-off', () => {
  it('classifies a request with no HTTP answer as a network error, and an HTTP refusal as not one', () => {
    expect(isHandoffNetworkError(new TypeError('Failed to fetch'))).toBe(true)
    expect(isHandoffNetworkError(new Error('Load failed'))).toBe(true)
    expect(isHandoffNetworkError(new Error('query-runs branch check failed: GitHub HTTP 403'))).toBe(false)
  })

  it('retries a branch read that failed to fetch, then dispatches once', async () => {
    const gh = github({ refFailures: 2 })
    await startQueryRun(gh.store, REQUEST)
    expect(gh.dispatches).toEqual(['204'])
  })

  it('records the run before the first dispatch', async () => {
    const gh = github({ dispatch: [204] })
    const order: string[] = []
    const fetchImpl = gh.store.fetchImpl
    gh.store.fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/dispatches')) order.push(`dispatch (recorded: ${loadPendingRuns().length})`)
      return fetchImpl(input, init)
    }) as typeof fetch
    await startQueryRun(gh.store, REQUEST, { beforeDispatch: () => { order.push('record'); localStorage.setItem('fc_query_runs_v1', JSON.stringify([{ runId: RUN, messageId: 'm', question: 'q', provider: 'p', startedAt: 1 }])) } })
    expect(order).toEqual(['record', 'dispatch (recorded: 1)'])
  })

  it('a dispatch that failed to fetch is sent again only after GitHub shows no run for it', async () => {
    const gh = github({ dispatch: ['network', 'network', 204] })
    await startQueryRun(gh.store, REQUEST)
    expect(gh.dispatches).toEqual(['network', 'network', '204'])
  })

  it('never dispatches twice when GitHub accepted a dispatch whose answer was lost', async () => {
    const gh = github({ dispatch: ['accepted-lost', 204, 204] })
    await startQueryRun(gh.store, REQUEST)
    expect(gh.dispatches).toEqual(['accepted-lost'])
  })

  it('an accepted dispatch that GitHub lists only late is still found, not reported failed', async () => {
    let looks = 0
    const gh = github({ dispatch: ['accepted-lost', 'network', 'network', 'network'], listed: () => ++looks > 3 })
    await startQueryRun(gh.store, REQUEST)
    expect(gh.dispatches.length).toBe(4)
  })

  it('fails legibly after every try went unanswered and no run exists', async () => {
    const gh = github({ dispatch: ['network', 'network', 'network', 'network'] })
    await expect(startQueryRun(gh.store, REQUEST)).rejects.toThrow(/got no answer from GitHub after 4 tries \(Failed to fetch\)/)
  })

  it('an HTTP refusal is final at once (no retry hides a real error)', async () => {
    const gh = github({ dispatch: [422] })
    await expect(startQueryRun(gh.store, REQUEST)).rejects.toThrow(/GitHub HTTP 422/)
    expect(gh.dispatches).toEqual(['422'])
  })
})
