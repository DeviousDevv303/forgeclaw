// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetPayloadKeyForTests, importPayloadKey, openWithKey, sealWithKey } from '../payloadSeal'
import { pictureForBackground, backgroundQueriesEnabled, setBackgroundQueriesEnabled, backgroundRefusal, cancelQueryRun, describeStep, loadPendingRuns, progressText, readQueryRun, rememberRun, forgetRun, startQueryRun } from './client'
import { finalPath, newQueryRunId, isQueryRunId, stepPath, type QueryRunRequest } from './protocol'

const KEY_B64 = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i + 1)))
const RUN = 'qr-mxm9abc1-k2j3h4'
const REQUEST: QueryRunRequest = { v: 1, runId: RUN, createdAt: '2026-12-13T00:00:00Z', provider: 'nexus-intelligence', model: 'nexus-run39', systemPrompt: 's', messages: [{ role: 'user', content: 'secret question' }], tools: [], owner: 'o', repo: 'r', question: 'secret question' }

function fakeGithub(files = new Map<string, string>()) {
  const calls: Array<{ method: string; url: string; body?: string }> = []
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input); const method = init.method || 'GET'
    calls.push({ method, url, body: init.body as string | undefined })
    if (url.endsWith('/git/ref/heads/query-runs')) return Response.json({ object: { sha: 'x' } })
    const m = /\/contents\/([^?]+)/.exec(url)
    if (m && method === 'PUT') { files.set(m[1], atob(JSON.parse(String(init.body)).content)); return Response.json({}, { status: 201 }) }
    if (m) { const f = files.get(m[1]); return f === undefined ? new Response('{}', { status: 404 }) : Response.json({ encoding: 'base64', content: btoa(f) }) }
    if (url.includes('/dispatches')) return new Response(null, { status: 204 })
    if (url.includes('/actions/workflows/query-runner.yml/runs')) return Response.json({ workflow_runs: [{ id: 77, status: 'in_progress', conclusion: null, html_url: 'u', display_title: `Query Runner ${RUN}` }] })
    if (url.endsWith('/actions/runs/77/cancel')) return new Response(null, { status: 202 })
    return new Response('{}', { status: 500 })
  })
  return { files, calls, store: { token: 't', owner: 'o', repo: 'r', fetchImpl: fetchImpl as unknown as typeof fetch } }
}

beforeEach(() => { localStorage.clear(); __resetPayloadKeyForTests() })

describe('query runner client', () => {
  it('writes the request sealed, then dispatches the workflow with the run id only', async () => {
    localStorage.setItem('fc_payload_key_v1', KEY_B64)
    const gh = fakeGithub()
    await startQueryRun(gh.store, REQUEST)
    const written = gh.files.get(`runs/${RUN}/request.txt`)!
    expect(written.startsWith('fcenc:v1:')).toBe(true)
    expect(written).not.toContain('secret question')
    expect(JSON.parse(await openWithKey(written, await importPayloadKey(KEY_B64)))).toMatchObject({ question: 'secret question' })
    const dispatch = gh.calls.find(c => c.url.includes('/dispatches'))!
    expect(JSON.parse(dispatch.body!)).toEqual({ ref: 'main', inputs: { run_id: RUN } })
  })

  it('refuses to start without a payload key instead of writing the question in the clear', async () => {
    const gh = fakeGithub()
    await expect(startQueryRun(gh.store, REQUEST)).rejects.toThrow(/no payload key/)
    expect(gh.calls.some(c => c.method === 'PUT' || c.url.includes('/dispatches'))).toBe(false)
  })

  it('reads published steps in order and the final record', async () => {
    localStorage.setItem('fc_payload_key_v1', KEY_B64)
    const key = await importPayloadKey(KEY_B64)
    const gh = fakeGithub()
    gh.files.set(stepPath(RUN, 1), await sealWithKey(JSON.stringify({ n: 1, at: 'a', kind: 'model', model: 'nexus-run39', ok: true }), key))
    gh.files.set(stepPath(RUN, 2), await sealWithKey(JSON.stringify({ n: 2, at: 'b', kind: 'tool', tool: 'web_search', input: '{"query":"x"}', ok: true }), key))
    let progress = await readQueryRun(gh.store, RUN)
    expect(progress.steps.map(s => s.n)).toEqual([1, 2])
    expect(progress.final).toBeNull()
    gh.files.set(finalPath(RUN), await sealWithKey(JSON.stringify({ status: 'complete', text: 'answer', provider: 'p', model: 'm', notice: '', steps: 2, toolResults: [], startedAt: 'a', endedAt: 'b' }), key))
    progress = await readQueryRun(gh.store, RUN, 2)
    expect(progress.steps).toEqual([])
    expect(progress.final?.text).toBe('answer')
  })

  it('stops a run by cancelling its workflow', async () => {
    const gh = fakeGithub()
    expect(await cancelQueryRun(gh.store, RUN)).toBe(true)
    expect(gh.calls.some(c => c.url.endsWith('/actions/runs/77/cancel'))).toBe(true)
  })

  it('remembers pending runs across page loads', () => {
    rememberRun({ runId: RUN, messageId: 'm1', question: 'q', provider: 'qwen', startedAt: 1 })
    expect(loadPendingRuns().map(r => r.runId)).toEqual([RUN])
    forgetRun(RUN)
    expect(loadPendingRuns()).toEqual([])
  })

  it('background is on by default, and stays off once the owner turns it off', () => {
    expect(backgroundQueriesEnabled()).toBe(true)
    setBackgroundQueriesEnabled(false)
    expect(backgroundQueriesEnabled()).toBe(false)
    setBackgroundQueriesEnabled(true)
    expect(backgroundQueriesEnabled()).toBe(true)
  })

  it('says which turns run here', () => {
    expect(backgroundRefusal('nexus-intelligence', 'tok')).toBeNull()
    expect(backgroundRefusal('anthropic', 'tok')).toMatch(/keeps its key on this device/)
    expect(backgroundRefusal('qwen', '')).toMatch(/GitHub token/)
  })

  it('renders progress and run ids', () => {
    expect(isQueryRunId(newQueryRunId())).toBe(true)
    expect(describeStep({ n: 1, at: '', kind: 'tool', tool: 'web_search', input: '{"query":"x"}', ok: false })).toBe('✗ web_search {"query":"x"}')
    expect(progressText([], 0, 120_000)).toContain('you can leave the app')
  })
})

describe('pictureForBackground', () => {
  it('resizes an attached picture in the page (the runner has no canvas); https URLs and failures pass through', async () => {
    const shrink = async () => 'SMALLJPEG'
    expect(await pictureForBackground('data:image/png;base64,AAAA', shrink)).toBe('data:image/jpeg;base64,SMALLJPEG')
    expect(await pictureForBackground('https://example.com/a.png', shrink)).toBe('https://example.com/a.png')
    expect(await pictureForBackground(undefined, shrink)).toBeUndefined()
    expect(await pictureForBackground('data:image/png;base64,AAAA', async () => { throw new Error('no canvas') })).toBe('data:image/png;base64,AAAA')
  })
})
