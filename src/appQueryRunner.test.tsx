// @vitest-environment jsdom
// Query Runner (owner order 2026-12-13): with BACKGROUND on, a query is handed to query-runner.yml and the bubble follows it;
// the page itself dispatches no model workflow. Background is on by default (no setting stored here).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { importPayloadKey, sealWithKey } from './lib/payloadSeal'

const KEY_B64 = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => 200 - i)))
let files: Map<string, string>
let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('gh_token', 'test-token')
  localStorage.setItem('fm_provider', 'nexus-intelligence')
  localStorage.setItem('fc_payload_key_v1', KEY_B64)
  files = new Map()
  fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input); const method = init.method || 'GET'
    if (url.endsWith('/git/ref/heads/query-runs')) return Response.json({ object: { sha: 'x' } })
    const m = /\/contents\/([^?]+)\?ref=query-runs/.exec(url) || (method === 'PUT' ? /\/contents\/([^?]+)/.exec(url) : null)
    if (m && method === 'PUT') { files.set(m[1], atob(JSON.parse(String(init.body)).content)); return Response.json({}, { status: 201 }) }
    if (m) { const f = files.get(m[1]); return f === undefined ? new Response('{}', { status: 404 }) : Response.json({ encoding: 'base64', content: btoa(f) }) }
    if (url.includes('/actions/workflows/query-runner.yml/dispatches')) return new Response(null, { status: 204 })
    if (url.includes('/actions/workflows/query-runner.yml/runs')) return Response.json({ workflow_runs: [] })
    return new Response('{}', { status: 404 })
  })
  vi.stubGlobal('fetch', fetchMock)
  Object.defineProperty(window, 'matchMedia', { writable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }) })
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as typeof HTMLCanvasElement.prototype.getContext
  Element.prototype.scrollIntoView = () => {}
  Object.defineProperty(window, 'speechSynthesis', { configurable: true, writable: true, value: { getVoices: () => [], speak() {}, cancel() {}, pause() {}, resume() {}, onvoiceschanged: null } })
  Object.defineProperty(navigator, 'languages', { value: ['en-US'], configurable: true })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.resetModules() })

describe('background query', () => {
  it('hands the turn to the Query Runner and renders its answer when the run finishes', async () => {
    const { default: App } = await import('./App')
    render(<App />)
    expect(screen.getByText('🌙 Background on')).toBeTruthy()
    const box = screen.getByRole('textbox') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: 'tell me an interesting technology fact' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(document.body.textContent).toContain('Running in the background'), { timeout: 8000 })
    const urls = fetchMock.mock.calls.map(([u]) => String(u))
    expect(urls.some(u => u.includes('query-runner.yml/dispatches'))).toBe(true)
    expect(urls.some(u => /nexus-intelligence\.yml|qwen3-8b\.yml/.test(u))).toBe(false)
    const requestFile = [...files.keys()].find(k => k.endsWith('/request.txt'))!
    expect(files.get(requestFile)!.startsWith('fcenc:v1:')).toBe(true)
    const runId = requestFile.split('/')[1]

    const key = await importPayloadKey(KEY_B64)
    files.set(`runs/${runId}/final.txt`, await sealWithKey(JSON.stringify({ status: 'complete', text: 'Solid-state batteries just passed 1,000 cycles.', provider: 'nexus-intelligence', model: 'Qwen/Qwen3-8B Actions', notice: '', steps: 3, toolResults: [], startedAt: 'a', endedAt: 'b' }), key))
    window.dispatchEvent(new Event('focus'))
    await waitFor(() => expect(document.body.textContent).toContain('Solid-state batteries just passed 1,000 cycles.'), { timeout: 8000 })
    expect(document.body.textContent).not.toContain('Running in the background')
    expect(JSON.parse(localStorage.getItem('fc_query_runs_v1') || '[]')).toEqual([])
  })
})
