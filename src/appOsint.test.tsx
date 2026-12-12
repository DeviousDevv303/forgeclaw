// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

const RELAY = 'https://relay.example'
let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  localStorage.clear()
  vi.stubEnv('VITE_PUBLIC_RELAY_URL', RELAY)
  vi.stubEnv('VITE_GITHUB_TOKEN', '')
  vi.stubEnv('VITE_GH_TOKEN', '')
  fetchMock = vi.fn(async () => new Response('{}', { status: 404 }))
  vi.stubGlobal('fetch', fetchMock)
  Object.defineProperty(window, 'matchMedia', { writable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }) })
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as typeof HTMLCanvasElement.prototype.getContext
  Element.prototype.scrollIntoView = () => {}
  Object.defineProperty(window, 'speechSynthesis', { configurable: true, writable: true, value: { getVoices: () => [], speak() {}, cancel() {}, pause() {}, resume() {}, onvoiceschanged: null } })
  Object.defineProperty(navigator, 'languages', { value: ['en-US'], configurable: true })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetModules() })

describe('/osint visitor gate', () => {
  it('blocks a public visitor before any hosted provider or research request runs', async () => {
    const { default: App } = await import('./App')
    render(<App />)
    const box = screen.getByRole('textbox') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: '/osint example.org' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    expect((await screen.findAllByText(/No OSINT pass was run\. \/osint is the owner's command\./)).length).toBeGreaterThanOrEqual(1)
    const externalCalls = fetchMock.mock.calls.filter(([url]) => !String(url).includes('/version.json'))
    expect(externalCalls).toHaveLength(0)
  })
})

describe('/osint progress while the pass runs', () => {
  it('shows the running step and the expected duration in the bubble instead of a bare "Still working"', async () => {
    vi.stubEnv('VITE_GITHUB_TOKEN', 'ghp_owner_test_token')
    vi.doMock('./lib/osintRunner', () => ({
      runOsintRequest: (_target: string, _type: string, deps: { onStage?: (p: { stage: string }, r: { workflowRoute: boolean }) => void }) => {
        deps.onStage?.({ stage: 'plan' }, { workflowRoute: true })
        return new Promise(() => {})  // a Qwen pass that is still running: never settles inside the test
      },
    }))
    const { default: App } = await import('./App')
    render(<App />)
    const box = screen.getByRole('textbox') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: '/osint example.org' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    expect((await screen.findAllByText(/Step: Planning the research lanes\./)).length).toBeGreaterThanOrEqual(1)
    expect(screen.getAllByText(/10–20 minutes/).length).toBeGreaterThanOrEqual(1)
    vi.doUnmock('./lib/osintRunner')
  })
})
