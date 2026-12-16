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
    // Background is permanent (owner 2026-12-16): no toggle, even with an old stored "off".
    expect(document.body.textContent).not.toMatch(/Background (on|off)/)
    const box = screen.getByRole('textbox') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: 'tell me an interesting technology fact' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(document.body.textContent).toContain('Working in the background'), { timeout: 8000 })
    // The progress renders as the run card, not the old raw log line; the composer folds after the send.
    expect(screen.getByTestId('background-run-card')).toBeTruthy()
    expect(document.body.textContent).not.toContain('⏳ Running in the background')
    expect(screen.getByTestId('composer-collapsed')).toBeTruthy()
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
    expect(document.body.textContent).not.toContain('Working in the background')
    expect(JSON.parse(localStorage.getItem('fc_query_runs_v1') || '[]')).toEqual([])
  })
})

describe('every query goes to the runner', () => {
  const sentRequest = async () => {
    const requestFile = [...files.keys()].find(k => k.endsWith('/request.txt'))!
    const { importPayloadKey: imp, openWithKey } = await import('./lib/payloadSeal')
    return JSON.parse(await openWithKey(files.get(requestFile)!, await imp(KEY_B64))) as Record<string, unknown>
  }
  it('hands a typed command (/swarm) to the runner with its command kind', async () => {
    const { default: App } = await import('./App')
    render(<App />)
    const box = screen.getByRole('textbox') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: '/swarm find where the image learning warning is built and shown' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(document.body.textContent).toContain('Working in the background'), { timeout: 8000 })
    const request = await sentRequest()
    expect(request.command).toBe('swarm')
    expect(request.question).toBe('/swarm find where the image learning warning is built and shown')
  }, 15000)
  it('hands a picture question to the runner with the picture sealed inside', async () => {
    const { default: App } = await import('./App')
    const { container } = render(<App />)
    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    const png = new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], 'shot.png', { type: 'image/png' })
    fireEvent.change(input, { target: { files: [png] } })
    const box = screen.getByRole('textbox') as HTMLTextAreaElement
    await waitFor(() => expect(document.body.textContent).toContain('shot.png'), { timeout: 4000 })
    fireEvent.change(box, { target: { value: 'what is in this picture?' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(document.body.textContent).toContain('Working in the background'), { timeout: 8000 })
    const request = await sentRequest()
    expect(String(request.imageUrl)).toMatch(/^data:image\/png;base64,/)
    expect(request.command).toBeUndefined()
  }, 15000)
  it('a /shell line still goes to the runner when a hosted provider is selected (no model is asked)', async () => {
    localStorage.setItem('fm_provider', 'anthropic')
    const { default: App } = await import('./App')
    render(<App />)
    const box = screen.getByRole('textbox') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: '$ ls -la' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(document.body.textContent).toContain('Working in the background'), { timeout: 8000 })
    const request = await sentRequest()
    expect(request.command).toBe('shell')
    expect(request.apiKey).toBeUndefined()
  }, 15000)
})

// Runs after the tests above: the chat each test leaves behind persists, so a card from these would show in theirs.
describe('background is permanent and the composer folds (owner 2026-12-16)', () => {
  it('ignores an old stored "Background off": the turn still goes to the runner', async () => {
    localStorage.setItem('fc_background_queries', '0')
    const { default: App } = await import('./App')
    render(<App />)
    const box = screen.getByRole('textbox') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: 'tell me an interesting technology fact' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => String(u).includes('query-runner.yml/dispatches'))).toBe(true), { timeout: 8000 })
  })

  it('folds the composer after a send and opens it again on tap', async () => {
    const { default: App } = await import('./App')
    render(<App />)
    expect(screen.queryByTestId('composer-collapsed')).toBeNull()
    const box = screen.getByRole('textbox') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: 'tell me an interesting technology fact' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(screen.getByTestId('composer-collapsed')).toBeTruthy(), { timeout: 8000 })
    expect(screen.queryByRole('textbox')).toBeNull()
    fireEvent.click(screen.getByTestId('composer-collapsed'))
    expect(screen.queryByTestId('composer-collapsed')).toBeNull()
    expect(screen.getByRole('textbox')).toBeTruthy()
  })
})
