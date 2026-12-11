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
