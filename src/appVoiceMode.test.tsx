// @vitest-environment jsdom
// Hands-free voice mode (owner directive 2026-12-10): the 🗣 toggle listens, sends what it heard,
// reads the reply aloud, then listens again — and where live recognition cannot run (the owner's
// Android Chrome, where dictation has never worked) it says why with the session's evidence and
// turns itself off. Never a fake "listening" state, never a clip upload.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

const LOCAL_URL = 'http://127.0.0.1:8080/v1/chat/completions'

type ResultEvent = { results: Array<Array<{ transcript: string }>> }
class FakeRecognition {
  static instances: FakeRecognition[] = []
  lang = ''; interimResults = false; continuous = true
  onresult: ((event: ResultEvent) => void) | null = null
  onend: (() => void) | null = null
  onerror: ((event: { error?: string }) => void) | null = null
  onstart: (() => void) | null = null
  onaudiostart: (() => void) | null = null
  onsoundstart: (() => void) | null = null
  onspeechstart: (() => void) | null = null
  started = false
  constructor() { FakeRecognition.instances.push(this) }
  start() { this.started = true; this.onstart?.() }
  stop() { this.onend?.() }
  abort() {}
  say(text: string) {
    this.onaudiostart?.(); this.onsoundstart?.(); this.onspeechstart?.()
    this.onresult?.({ results: [[{ transcript: text }]] })
    this.onend?.()
  }
}

let fetchMock: ReturnType<typeof vi.fn>
let spoken: Array<{ text: string; onend?: (() => void) | null; onstart?: (() => void) | null }>
beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('gh_token', 'test-token')
  localStorage.setItem('fm_provider', 'local')
  FakeRecognition.instances = []
  spoken = []
  fetchMock = vi.fn(async (input: RequestInfo | URL) => String(input) === LOCAL_URL
    ? Response.json({ choices: [{ message: { content: 'It is sunny today.' }, finish_reason: 'stop' }] })
    : new Response('{}', { status: 404 }))
  vi.stubGlobal('fetch', fetchMock)
  Object.defineProperty(window, 'matchMedia', { writable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }) })
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as typeof HTMLCanvasElement.prototype.getContext
  Element.prototype.scrollIntoView = () => {}
  vi.stubGlobal('SpeechSynthesisUtterance', class { text: string; volume = 1; onend: (() => void) | null = null; onstart: (() => void) | null = null; onerror = null; constructor(text: string) { this.text = text } })
  Object.defineProperty(window, 'speechSynthesis', { configurable: true, writable: true, value: {
    getVoices: () => [], speak(u: { text: string }) { spoken.push(u) }, cancel() {}, pause() {}, resume() {}, onvoiceschanged: null, speaking: false,
  } })
  Object.defineProperty(window, 'webkitSpeechRecognition', { configurable: true, writable: true, value: FakeRecognition })
  Object.defineProperty(navigator, 'languages', { value: ['en-US'], configurable: true })
  Object.defineProperty(navigator, 'permissions', { configurable: true, value: { query: async () => ({ state: 'granted' }) } })
})
afterEach(() => {
  cleanup(); vi.unstubAllGlobals(); vi.resetModules()
  delete (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition
})

describe('voice mode', () => {
  it('listens, auto-sends the words, reads the reply aloud, then opens the mic again', async () => {
    const { default: App } = await import('./App')
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: /Voice mode — talk hands-free/ }))
    expect(await screen.findByText(/Voice mode · listening/)).toBeTruthy()
    const first = FakeRecognition.instances[0]
    expect(first.started).toBe(true)
    expect(first.continuous).toBe(false)
    act(() => first.say('what is the weather'))
    // Sent with no SEND tap: the local model got the words.
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url]) => String(url) === LOCAL_URL)
      expect(call).toBeTruthy()
      expect(String((call![1] as RequestInit).body)).toContain('what is the weather')
    }, { timeout: 8000 })
    // The reply is read aloud (after the silent iOS unlock utterance from the tap).
    await waitFor(() => expect(spoken.some(u => /sunny today/.test(u.text))).toBe(true), { timeout: 8000 })
    expect(screen.getByText(/Voice mode · reading the reply/)).toBeTruthy()
    expect(FakeRecognition.instances).toHaveLength(1) // mic stays closed while it speaks
    const reply = spoken.find(u => /sunny today/.test(u.text))!
    act(() => { reply.onstart?.(); reply.onend?.() })
    await waitFor(() => expect(FakeRecognition.instances).toHaveLength(2), { timeout: 3000 })
    expect(FakeRecognition.instances[1].started).toBe(true)
    expect(await screen.findByText(/Voice mode · listening/)).toBeTruthy()
  }, 30_000)

  it('the Android dead-service shape turns voice mode off with the Google-app permission diagnosis and the evidence', async () => {
    const { default: App } = await import('./App')
    render(<App />)
    await act(async () => { await Promise.resolve() }) // let the site-permission read land
    fireEvent.click(await screen.findByRole('button', { name: /Voice mode — talk hands-free/ }))
    act(() => FakeRecognition.instances[0].onend?.()) // started, ended, never opened the mic
    const alert = await screen.findByText(/Voice mode turned off:/)
    expect(alert.textContent).toMatch(/Google app/)
    expect(alert.textContent).toMatch(/start→end/)
    expect(alert.textContent).toMatch(/site mic granted/)
    expect(screen.queryByText(/Voice mode · listening/)).toBeNull()
    // No clip-upload path: nothing was dispatched to GitHub.
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/dispatches'))).toBe(false)
  }, 20_000)

  it('a browser with no live recognition says so when the toggle is tapped', async () => {
    delete (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition
    const { default: App } = await import('./App')
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: /Voice mode — talk hands-free/ }))
    expect((await screen.findByText(/Voice mode turned off:/)).textContent).toMatch(/no live speech recognition/)
  }, 20_000)

  it('the toggle turns it off and closes the mic', async () => {
    const { default: App } = await import('./App')
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: /Voice mode — talk hands-free/ }))
    expect(await screen.findByText(/Voice mode · listening/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Turn voice mode off' }))
    expect(screen.queryByText(/Voice mode · listening/)).toBeNull()
    expect(screen.queryByText(/Voice mode turned off:/)).toBeNull()
  }, 20_000)
})

describe('dictation on the Android dead-service shape', () => {
  it('a session that ends with no words and no error is no longer silent: it names the cause and shows the evidence', async () => {
    localStorage.removeItem('gh_token') // no record-and-transcribe fallback available
    const { default: App } = await import('./App')
    render(<App />)
    await act(async () => { await Promise.resolve() })
    fireEvent.click(await screen.findByRole('button', { name: 'Dictate' }))
    act(() => FakeRecognition.instances[0].onend?.())
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toMatch(/Google app/)
    expect(alert.textContent).toMatch(/start→end/)
  }, 20_000)

  it('stopping dictation yourself is not reported as a failure', async () => {
    const { default: App } = await import('./App')
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Dictate' }))
    fireEvent.click(screen.getByRole('button', { name: 'Stop dictation' }))
    expect(screen.queryByRole('alert')).toBeNull()
  }, 20_000)
})
