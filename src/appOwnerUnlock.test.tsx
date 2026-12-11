// @vitest-environment jsdom
// Owner report 2026-12-11 (Moto G Power, regular Chrome): the owner's own phone was told "This device is not unlocked
// for family access" on an image request, and an in-flight chat turn vanished after the owner left the app.
// Each test reproduces one loss on the code before the fix and pins the fix.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

const RELAY = 'https://relay.example'
const PLACEHOLDER = 'ghp_… or github_pat_…'

beforeEach(() => {
  localStorage.clear()
  vi.stubEnv('VITE_PUBLIC_RELAY_URL', RELAY)
  vi.stubEnv('VITE_GITHUB_TOKEN', '')
  vi.stubEnv('VITE_GH_TOKEN', '')
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })))
  Object.defineProperty(window, 'matchMedia', { writable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }) })
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as typeof HTMLCanvasElement.prototype.getContext
  Element.prototype.scrollIntoView = () => {}
  Object.defineProperty(window, 'speechSynthesis', { configurable: true, writable: true, value: { getVoices: () => [], speak() {}, cancel() {}, pause() {}, resume() {}, onvoiceschanged: null } })
  Object.defineProperty(navigator, 'languages', { value: ['en-US'], configurable: true })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetModules() })

async function renderApp() {
  const { default: App } = await import('./App')
  return render(<App />)
}

async function openAccounts() {
  fireEvent.click(screen.getByRole('button', { name: /^SETTINGS$/i }))
  fireEvent.click(screen.getByRole('button', { name: /Accounts & Connections/i }))
  return screen.getByPlaceholderText(PLACEHOLDER) as HTMLInputElement
}

describe('owner unlock survives (owner report 2026-12-11)', () => {
  it('an emptied GitHub token field does not delete the saved token; only SAVE writes', async () => {
    localStorage.setItem('gh_token', 'ghp_owner_token')
    await renderApp()
    const field = await openAccounts()
    // A cleared masked field (select-all + delete, a keyboard or password manager emptying it) fires one empty change.
    fireEvent.change(field, { target: { value: '' } })
    expect(localStorage.getItem('gh_token')).toBe('ghp_owner_token')
    // A half-typed edit is not saved either.
    fireEvent.change(field, { target: { value: 'ghp_new' } })
    expect(localStorage.getItem('gh_token')).toBe('ghp_owner_token')
    fireEvent.click(screen.getByTestId('github-token-save'))
    expect(localStorage.getItem('gh_token')).toBe('ghp_new')
  })

  it('a browser holding the relay owner key is the owner: no family-code prompt, no free-mode notice', async () => {
    localStorage.setItem('fc_relay_owner_key', 'owner-relay-key')
    await renderApp()
    expect(screen.queryByTestId('family-code-entry')).toBeNull()
    expect(screen.queryByRole('note')?.textContent ?? '').not.toMatch(/^Free mode:/)
  })

  it('with gh_token missing, the owner\'s image call goes to the relay with the owner key instead of the family-code error', async () => {
    localStorage.setItem('fc_relay_owner_key', 'owner-relay-key')
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => new Response('{}', { status: 500 }))
    vi.stubGlobal('fetch', fetchMock)
    const { executeTool, loadToolContext } = await import('./lib/forgeTools')
    const out = await executeTool({ id: 'img-1', name: 'generate_image', input: { prompt: 'a stealth tactical team' } }, loadToolContext())
    expect(out).not.toMatch(/family access|Enter the family code/)
    const dispatch = fetchMock.mock.calls.find(([url]) => String(url).startsWith(`${RELAY}/v1/family/repos/`))
    expect(dispatch).toBeTruthy()
    expect(new Headers(dispatch![1]?.headers).get('Authorization')).toBe('Bearer owner-relay-key')
  })

  it('with nothing saved, the error says "not unlocked as owner" and never only the family-code step', async () => {
    const { executeTool, loadToolContext } = await import('./lib/forgeTools')
    const out = await executeTool({ id: 'img-2', name: 'generate_image', input: { prompt: 'a lighthouse' } }, loadToolContext())
    expect(out).toContain('not unlocked as owner')
    expect(out).not.toContain('This device is not unlocked for family access')
  })
})

describe('an in-flight turn survives a reload when storage is full (owner report 2026-12-11)', () => {
  it('a new query is saved even when the stored pictures fill the localStorage quota', async () => {
    localStorage.setItem('gh_token', 'ghp_owner_token')
    // Four generated pictures of ~1.2M characters each: together they already fill jsdom's 5,000,000-unit quota
    // once anything is added, as base64 pictures did on the owner's phone.
    const build = (len: number) => {
      const picture = `data:image/png;base64,${'A'.repeat(len)}`
      return { picture, history: Array.from({ length: 4 }, (_, i) => [
        { id: `u${i}`, role: 'user', content: `picture ${i}`, timestamp: 1 + i },
        { id: `a${i}`, role: 'assistant', content: '', imageUrl: picture, timestamp: 2 + i },
      ]).flat() }
    }
    // The largest history that still fits, to within a few hundred characters of the quota.
    let len = 1_260_000
    let picture = ''
    for (;; len -= 100) {
      const built = build(len)
      try { localStorage.setItem('forgemind_history', JSON.stringify(built.history)); picture = built.picture; break } catch { /* too big: shrink */ }
    }
    await renderApp()
    const box = screen.getByRole('textbox') as HTMLTextAreaElement
    const ask = `Make the plan for the self-sculpt step ${'and keep going '.repeat(60)}`.trim()
    fireEvent.change(box, { target: { value: ask } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(localStorage.getItem('forgemind_history') ?? '').toContain(ask))
    const saved = JSON.parse(localStorage.getItem('forgemind_history')!) as Array<{ id: string; imageUrl?: string; content: string }>
    // The oldest picture made room; the newest pictures that still fit are kept.
    expect(saved.find(m => m.id === 'a0')?.imageUrl).toBeUndefined()
    expect(saved.find(m => m.id === 'a0')?.content).toContain('removed from the chat saved on this device')
    expect(saved.find(m => m.id === 'a3')?.imageUrl).toBe(picture)
  })
})
