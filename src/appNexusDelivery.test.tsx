// @vitest-environment jsdom
// DELIVERY GUARANTEE regression (owner order 2026-12-16): a result is done when it RENDERS IN THE CHAT, not when it reaches
// nexus-results. Today's case, 19:07Z: the Query Runner hand-off failed to fetch, the turn ran in the page ("Running here
// instead"), the page dispatched Nexus run 49880346858, the run published its segment at 19:08:07Z, and the reply sat on
// "Still working" with nothing left waiting for that result.
//
// Real nexus_reason tool and real router; only fetch is scripted. The page's run poll (GET /actions/runs/{id}) never
// answers — the suspended request of a phone that left the app — so the page's own loop can never pick the result up.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { importPayloadKey, openWithKey, sealWithKey } from './lib/payloadSeal'
import { NEXUS_CHECKPOINT_SHA256 } from './lib/ai/nexusSeat'

const KEY_B64 = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => 90 + i)))
const QUESTION = "What's your theory on life"
const ANSWER = 'Life is matter that learned to keep a record of itself.'
const SEGMENT = '<|route:direct|><|ev:not_verified|><|answer|>Life records itself.<|/answer|><|end|>'
const NEXUS_RUN_ID = 49880346858

let files: Map<string, string>
let firstRouteFails: boolean
let published: { at: number } | null
let nexusInvocation: string | null
let nexusDispatchedAt = 0
let nexusDispatches = 0
let qwenDispatches = 0
let runnerDispatches: string[]
let refAttempts = 0
let hidden = false

function nexusRun() {
  return {
    id: NEXUS_RUN_ID, run_number: 412, name: 'Nexus Intelligence', display_title: `Nexus Intelligence ${nexusInvocation}`,
    event: 'workflow_dispatch', head_branch: 'main',
    status: published ? 'completed' : 'in_progress', conclusion: published ? 'success' : null,
    created_at: new Date(nexusDispatchedAt + 2000).toISOString(),
    updated_at: new Date(published ? published.at : nexusDispatchedAt + 3000).toISOString(),
    html_url: `https://github.com/DeviousDevv303/forgeclaw/actions/runs/${NEXUS_RUN_ID}`,
  }
}

beforeEach(() => {
  vi.resetModules()
  localStorage.clear()
  localStorage.setItem('gh_token', 'test-token')
  localStorage.setItem('fm_provider', 'nexus-intelligence')
  localStorage.setItem('fc_payload_key_v1', KEY_B64)
  files = new Map(); firstRouteFails = true; published = null; nexusInvocation = null
  nexusDispatches = 0; qwenDispatches = 0; runnerDispatches = []; refAttempts = 0; hidden = false
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input); const method = init.method || 'GET'
    // First route: the Query Runner hand-off. Every attempt fails to fetch, as at 19:07Z.
    if (url.endsWith('/git/ref/heads/query-runs')) {
      refAttempts++
      if (firstRouteFails) throw new TypeError('Failed to fetch')
      return Response.json({ object: { sha: 'x' } })
    }
    const content = /\/contents\/([^?]+)\?ref=query-runs/.exec(url) || (method === 'PUT' ? /\/contents\/([^?]+)/.exec(url) : null)
    if (content && method === 'PUT') { files.set(content[1], atob(JSON.parse(String(init.body)).content)); return Response.json({}, { status: 201 }) }
    if (content) { const f = files.get(content[1]); return f === undefined ? new Response('{}', { status: 404 }) : Response.json({ encoding: 'base64', content: btoa(f) }) }
    if (url.includes('/actions/workflows/query-runner.yml/dispatches')) { runnerDispatches.push(JSON.parse(String(init.body)).inputs.run_id); return new Response(null, { status: 204 }) }
    if (url.includes('/actions/workflows/query-runner.yml/runs')) {
      return Response.json({ workflow_runs: runnerDispatches.map((id, i) => ({ id: 900 + i, status: 'in_progress', conclusion: null, html_url: `u${i}`, display_title: `Query Runner ${id}` })) })
    }
    if (url.includes('/actions/workflows/nexus-intelligence.yml/dispatches')) {
      nexusDispatches++
      nexusInvocation = JSON.parse(String(init.body)).inputs.invocation_id
      nexusDispatchedAt = Date.now()
      return new Response(null, { status: 204 })
    }
    if (url.includes('/actions/workflows/qwen3-8b.yml/dispatches')) { qwenDispatches++; return new Response(null, { status: 204 }) }
    if (url.includes('/actions/workflows/nexus-intelligence.yml/runs')) return Response.json({ workflow_runs: nexusInvocation ? [nexusRun()] : [] })
    // The page's own wait on the run: the request the phone suspended. It never answers.
    if (url.endsWith(`/actions/runs/${NEXUS_RUN_ID}`)) return new Promise<Response>(() => {})
    if (nexusInvocation && url.includes(`/nexus-results/nexus-results/${nexusInvocation}.meta.txt`)) {
      return published ? new Response(`model=nexus-run39\ncheckpoint_sha256=${NEXUS_CHECKPOINT_SHA256}\n`) : new Response('', { status: 404 })
    }
    if (nexusInvocation && url.includes(`/nexus-results/nexus-results/${nexusInvocation}.txt`)) {
      return published ? new Response(SEGMENT) : new Response('', { status: 404 })
    }
    return new Response('{}', { status: 404 })
  }))
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }) })
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as typeof HTMLCanvasElement.prototype.getContext
  Element.prototype.scrollIntoView = () => {}
  Object.defineProperty(window, 'speechSynthesis', { configurable: true, writable: true, value: { getVoices: () => [], speak() {}, cancel() {}, pause() {}, resume() {}, onvoiceschanged: null } })
  Object.defineProperty(navigator, 'languages', { value: ['en-US'], configurable: true })
})
afterEach(() => {
  cleanup()
  Reflect.deleteProperty(document, 'hidden')
  vi.unstubAllGlobals()
  vi.resetModules()
})

async function openApp() {
  // Short hand-off retries, so the first route's four failed tries take milliseconds instead of ten seconds.
  const client = await import('./lib/queryRunner/client')
  client.HANDOFF_RETRY.delaysMs = [0, 5, 5, 5]
  client.HANDOFF_RETRY.confirmDelaysMs = [5]
  const { default: App } = await import('./App')
  render(<App />)
}

async function ask() {
  const box = screen.getByRole('textbox') as HTMLTextAreaElement
  fireEvent.change(box, { target: { value: QUESTION } })
  fireEvent.keyDown(box, { key: 'Enter' })
  // The first route fails to fetch on every try, and the turn runs here instead: the page dispatches Nexus itself.
  await waitFor(() => expect(nexusDispatches).toBe(1), { timeout: 10000 })
  expect(refAttempts).toBe(4)
  expect(runnerDispatches).toEqual([])
  expect(document.body.textContent).toContain('Running here instead')
  await waitFor(() => expect(JSON.parse(localStorage.getItem('fc_nexus_deliveries_v1') || '[]')).toHaveLength(1))
}

function leaveApp() { hidden = true; document.dispatchEvent(new Event('visibilitychange')) }
function returnToApp() { hidden = false; document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')) }

/** The Query Runner continuation the reconciler started: its request (sealed, as always) and run id. */
async function continuation() {
  await waitFor(() => expect(runnerDispatches).toHaveLength(1), { timeout: 10000 })
  const runId = runnerDispatches[0]
  const request = JSON.parse(await openWithKey(files.get(`runs/${runId}/request.txt`)!, await importPayloadKey(KEY_B64))) as { messages: Array<{ role: string; content: string; tool_calls?: Array<{ name: string }> }> }
  return { runId, request }
}

async function runnerFinishes(runId: string) {
  files.set(`runs/${runId}/final.txt`, await sealWithKey(JSON.stringify({ status: 'complete', text: ANSWER, provider: 'nexus-intelligence', model: 'Qwen/Qwen3-8B Actions', notice: '', steps: 2, toolResults: [], startedAt: 'a', endedAt: 'b' }), await importPayloadKey(KEY_B64)))
  window.dispatchEvent(new Event('focus'))
}

function expectContinuedFromThePublishedResult(request: Awaited<ReturnType<typeof continuation>>['request']) {
  const [call, result] = request.messages.slice(-2)
  expect(call.role).toBe('assistant')
  expect(call.tool_calls?.map(c => c.name)).toEqual(['nexus_reason'])
  expect(result.role).toBe('tool')
  expect(result.content.startsWith(`✓ Nexus Intelligence completed as ${nexusInvocation} on DeviousDevv303/forgeclaw@main.`)).toBe(true)
  expect(result.content).toContain(SEGMENT)
  expect(request.messages.some(m => m.role === 'user' && m.content.startsWith(QUESTION))).toBe(true)
}

function expectNoResendAndNoNewRun() {
  expect(document.body.textContent).not.toMatch(/Send it again|Interrupted|Tap RESUME/)
  expect(nexusDispatches).toBe(1)
  expect(qwenDispatches).toBe(0)
  expect(runnerDispatches).toHaveLength(1)
}

describe('delivery guarantee: a published Nexus result renders in the chat', () => {
  it("today's case: first route fails, runner publishes, the page never picks it up → after 2 minutes the answer renders, no manual refresh", async () => {
    await openApp()
    await ask()
    leaveApp()
    // The run publishes its segment; by the time the owner is back it has sat on the branch for over two minutes.
    firstRouteFails = false
    published = { at: Date.now() - 3 * 60 * 1000 }
    returnToApp()
    const { runId, request } = await continuation()
    expectContinuedFromThePublishedResult(request)
    await runnerFinishes(runId)
    await waitFor(() => expect(document.body.textContent).toContain(ANSWER), { timeout: 10000 })
    expect(document.body.textContent).not.toContain('Still working')
    expectNoResendAndNoNewRun()
    // Discharged only now that the answer has rendered.
    window.dispatchEvent(new Event('focus'))
    await waitFor(() => expect(JSON.parse(localStorage.getItem('fc_nexus_deliveries_v1') || '[]')).toEqual([]))
  }, 30000)

  it('a result published under 2 minutes ago is left to the live page loop (branch publication alone never closes it)', async () => {
    await openApp()
    await ask()
    firstRouteFails = false
    published = { at: Date.now() - 30 * 1000 }
    returnToApp()
    await new Promise(resolve => setTimeout(resolve, 400))
    expect(runnerDispatches).toEqual([])
    expect(JSON.parse(localStorage.getItem('fc_nexus_deliveries_v1') || '[]')).toHaveLength(1)
  }, 30000)

  it('dispatch → leave the app (page closed) → return: the finished answer renders in the reply, no "Send it again", no new run', async () => {
    await openApp()
    await ask()
    leaveApp()
    // The phone closes the page. Its loop never runs again (its request is still suspended).
    cleanup()
    vi.resetModules()
    hidden = false
    firstRouteFails = false
    published = { at: Date.now() - 20 * 1000 }
    // The owner opens ForgeClaw again: the reply is still the one waiting, never "Interrupted".
    await openApp()
    expect(document.body.textContent).not.toMatch(/Interrupted|Send it again/)
    const { runId, request } = await continuation()
    expectContinuedFromThePublishedResult(request)
    await runnerFinishes(runId)
    await waitFor(() => expect(document.body.textContent).toContain(ANSWER), { timeout: 10000 })
    expectNoResendAndNoNewRun()
  }, 30000)
})
