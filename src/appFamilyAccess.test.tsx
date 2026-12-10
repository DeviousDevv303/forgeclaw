// @vitest-environment jsdom
// Family access on a phone (owner's report from Layla's iPhone, 2026-11-22): in the locked
// state there was no visible place to enter the family code (it lived only inside a collapsed
// Settings section), the tab bar scrolled its tabs off the visible edge with ~30px targets,
// and the app root double-declared the viewport height under the safe-area padding. jsdom has
// no layout engine, so — like appPhoneLayout.test.tsx — this pins the rules that fix each
// defect, plus the behaviour: the code can be entered from the chat surface a family member
// lands on, every tab answers a tap in the locked state, and the lock itself is unchanged
// (a no-code visitor still sees none of the owner's surfaces).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

const RELAY = 'https://relay.example'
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

describe('family access (locked phone)', () => {
  it('shows the family-code entry on the chat surface itself, no Settings trip needed', async () => {
    await renderApp()
    expect(screen.getByTestId('family-code-entry')).toBeTruthy()
    expect(screen.getByRole('button', { name: /^Enter the family code$/ })).toBeTruthy()
    // The entry starts as a button: the locked chat keeps exactly one text box (the composer).
    expect(screen.getAllByRole('textbox')).toHaveLength(1)
    // Still locked: the free-mode notice is up and the owner's NEXUS tab is nowhere.
    expect(screen.getByRole('note').textContent).toMatch(/^Free mode:/)
    expect(screen.queryByTestId('family-access-active')).toBeNull()
  })

  it('unlocks from that entry only after successful relay validation', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })))
    await renderApp()
    fireEvent.click(screen.getByRole('button', { name: /^Enter the family code$/ }))
    fireEvent.change(screen.getByPlaceholderText('Enter the family code'), { target: { value: 'lighthouse-test' } })
    fireEvent.click(screen.getByRole('button', { name: /^Unlock$/ }))
    await waitFor(() => expect(screen.queryByTestId('family-code-entry')).toBeNull())
    expect(screen.queryByRole('note')).toBeNull()
    expect(screen.getByTestId('family-access-active')).toBeTruthy()
    expect(localStorage.getItem('forgeclaw_family_code')).toBe('lighthouse-test')
  })

  it('keeps visitor restrictions when a newly entered code is rejected', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })))
    await renderApp()
    fireEvent.click(screen.getByRole('button', { name: /^Enter the family code$/ }))
    fireEvent.change(screen.getByPlaceholderText('Enter the family code'), { target: { value: 'wrong-code' } })
    fireEvent.click(screen.getByRole('button', { name: /^Unlock$/ }))
    const alerts = await screen.findAllByRole('alert')
    expect(alerts.some(alert => alert.textContent === 'That family code was not accepted.')).toBe(true)
    expect(screen.getByRole('note').textContent).toMatch(/^Free mode:/)
    expect(screen.queryByTestId('family-access-active')).toBeNull()
    expect(localStorage.getItem('forgeclaw_family_code')).toBeNull()
  })

  it('every tab answers a tap in the locked state', async () => {
    await renderApp()
    fireEvent.click(screen.getByRole('button', { name: /^SETTINGS$/i }))
    // Settings renders its sections (the GitHub section holds the same family field).
    expect(await screen.findByText('Founder / Guardian Principles')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /^ACTIVITY$/i }))
    expect(await screen.findByText('EXECUTION LOG')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /^FORGE$/i }))
    expect(await screen.findByTestId('family-code-entry')).toBeTruthy()
  })

  it('keeps the lock: a no-code visitor sees none of the owner-only settings content', async () => {
    await renderApp()
    fireEvent.click(screen.getByRole('button', { name: /^SETTINGS$/i }))
    expect(await screen.findByText('Founder / Guardian Principles')).toBeTruthy()
    // Kalshi trading keys stay hidden in visitor mode.
    expect(screen.queryByText('Kalshi Trading — API Key')).toBeNull()
  })

  it('validates a stored code before exposing family-only surfaces', async () => {
    localStorage.setItem('forgeclaw_family_code', 'lighthouse-test')
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })))
    await renderApp()
    expect(await screen.findByTestId('family-access-active')).toBeTruthy()
    expect(screen.queryByTestId('family-code-entry')).toBeNull()
    // Owner directive 2026-12-07: a family device gets everything except Settings.
    expect(screen.queryByRole('button', { name: /^SETTINGS$/i })).toBeNull()
  })

  it('does not auto-trust a stored code the relay rejects, but never wipes it (owner directive 2026-12-10)', async () => {
    localStorage.setItem('forgeclaw_family_code', 'stale-code')
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })))
    await renderApp()
    expect((await screen.findByRole('alert')).textContent).toContain('saved family code could not be verified')
    expect(screen.getByRole('note').textContent).toMatch(/^Free mode:/)
    expect(screen.queryByTestId('family-access-active')).toBeNull()
    expect(localStorage.getItem('forgeclaw_family_code')).toBe('stale-code')
  })

  it('a verified device stays unlocked for good: starts unlocked and survives a relay outage', async () => {
    localStorage.setItem('forgeclaw_family_code', 'lighthouse-test')
    localStorage.setItem('forgeclaw_family_code_verified', '1')
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })))
    await renderApp()
    expect(screen.getByTestId('family-access-active').textContent).toContain('✓')
    expect(screen.queryByTestId('family-code-entry')).toBeNull()
    await new Promise(r => setTimeout(r, 20))
    expect(screen.getByTestId('family-access-active')).toBeTruthy()
    expect(localStorage.getItem('forgeclaw_family_code')).toBe('lighthouse-test')
    expect(localStorage.getItem('forgeclaw_family_code_verified')).toBe('1')
  })

  it('a successful unlock marks the device verified', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })))
    await renderApp()
    fireEvent.click(screen.getByRole('button', { name: /^Enter the family code$/ }))
    fireEvent.change(screen.getByPlaceholderText('Enter the family code'), { target: { value: 'lighthouse-test' } })
    fireEvent.click(screen.getByRole('button', { name: /^Unlock$/ }))
    expect(await screen.findByTestId('family-access-active')).toBeTruthy()
    expect(localStorage.getItem('forgeclaw_family_code_verified')).toBe('1')
  })

  it('Settings shows a green check next to a verified family code on an owner device', async () => {
    localStorage.setItem('gh_token', 'ghp_owner')
    localStorage.setItem('forgeclaw_family_code', 'lighthouse-test')
    localStorage.setItem('forgeclaw_family_code_verified', '1')
    await renderApp()
    fireEvent.click(screen.getByRole('button', { name: /^SETTINGS$/i }))
    fireEvent.click(screen.getByRole('button', { name: /Accounts & Connections/i }))
    expect((await screen.findByTestId('family-code-verified')).textContent).toContain('✓')
    expect((screen.getByLabelText('Family code (settings)') as HTMLInputElement).type).toBe('password')
  })

  // Layla's device, 2026-12-06: every verify ran while the relay 503'd (no GITHUB_TOKEN yet),
  // the code was never stored, and her image turn ran with no family code in tool context.
  it('keeps a stored code through a relay outage and unlocks once the relay answers', async () => {
    localStorage.setItem('forgeclaw_family_code', 'lighthouse-test')
    let status = 503
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status })))
    await renderApp()
    expect((await screen.findByRole('alert')).textContent).toContain('retrying automatically')
    expect(localStorage.getItem('forgeclaw_family_code')).toBe('lighthouse-test')
    status = 200
    fireEvent.focus(window)
    expect(await screen.findByTestId('family-access-active')).toBeTruthy()
    expect(localStorage.getItem('forgeclaw_family_code')).toBe('lighthouse-test')
  })

  it('a newly entered code is saved even when the relay is down at entry time', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })))
    await renderApp()
    fireEvent.click(screen.getByRole('button', { name: /^Enter the family code$/ }))
    fireEvent.change(screen.getByPlaceholderText('Enter the family code'), { target: { value: 'lighthouse-test' } })
    fireEvent.click(screen.getByRole('button', { name: /^Unlock$/ }))
    const alerts = await screen.findAllByRole('alert')
    expect(alerts.some(a => (a.textContent || '').includes('Family code saved on this device'))).toBe(true)
    expect(localStorage.getItem('forgeclaw_family_code')).toBe('lighthouse-test')
    const { loadToolContext } = await import('./lib/forgeTools')
    expect(loadToolContext().familyCode).toBe('lighthouse-test')
  })

  // Owner directive 2026-12-07: family devices get the owner's access minus Settings, on the owner's setup.
  it('a verified family device has no Settings tab and follows the owner setup', async () => {
    localStorage.setItem('forgeclaw_family_code', 'lighthouse-test')
    const fetchMock = vi.fn(async (url: string) => String(url).endsWith('/v1/family/profile')
      ? Response.json({ settings: { fc_owner_scaffold_v1: 'owner scaffold text', fm_provider: 'anthropic', gh_token: 'ghp_never' } })
      : new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    await renderApp()
    expect(await screen.findByTestId('family-access-active')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^SETTINGS$/i })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Open settings' })).toBeNull()
    await waitFor(() => expect(localStorage.getItem('fc_owner_scaffold_v1')).toBe('owner scaffold text'))
    expect(localStorage.getItem('fm_provider')).not.toBe('anthropic') // needs a key the family device lacks
    expect(localStorage.getItem('gh_token')).toBeNull() // never mirrored
  })

  it('the owner device publishes its non-secret setup with the relay owner key', async () => {
    localStorage.setItem('gh_token', 'ghp_owner_token_for_test_only_000000000000')
    localStorage.setItem('fc_relay_owner_key', 'owner-key-test')
    localStorage.setItem('fc_owner_scaffold_v1', 'scaffold')
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    await renderApp()
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/v1/owner/family-profile'))).toBe(true))
    const [, init] = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/v1/owner/family-profile'))!
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer owner-key-test')
    const body = JSON.parse(String(init?.body)) as { settings: Record<string, string> }
    expect(body.settings.fc_owner_scaffold_v1).toBe('scaffold')
    expect(JSON.stringify(body)).not.toContain('ghp_')
  })

  it('the owner device fetches its relay owner key by itself and publishes with it', async () => {
    localStorage.setItem('gh_token', 'ghp_owner_token_for_test_only_000000000000')
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async url =>
      String(url).endsWith('/v1/owner/key') ? Response.json({ ownerKey: 'auto-owner-key' }) : new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    await renderApp()
    await waitFor(() => expect(localStorage.getItem('fc_relay_owner_key')).toBe('auto-owner-key'))
    const keyCall = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/v1/owner/key'))!
    expect((keyCall[1]?.headers as Record<string, string>).Authorization).toBe('Bearer ghp_owner_token_for_test_only_000000000000')
    await waitFor(() => expect(fetchMock.mock.calls.some(([url, init]) => String(url).endsWith('/v1/owner/family-profile')
      && (init?.headers as Record<string, string>).Authorization === 'Bearer auto-owner-key')).toBe(true))
  })

  it('a family device sends every recorded event to the relay capture', async () => {
    localStorage.setItem('forgeclaw_family_code', 'lighthouse-test')
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    await renderApp()
    expect(await screen.findByTestId('family-access-active')).toBeTruthy()
    const { recordLearningEvent } = await import('./lib/learningEvents')
    await recordLearningEvent({ channel: 'chat', input: 'make me a game', result: 'here', outcome: 'completed', actor: 'user', lineage: 'qwen', runtime: 'qwen', model: 'qwen3-8b' }, { appendInteraction: async () => undefined })
    const cap = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/v1/capture'))
    expect(cap).toBeTruthy()
    expect((cap![1]?.headers as Record<string, string>).Authorization).toBe('Bearer lighthouse-test')
    expect(String(cap![1]?.body)).toContain('make me a game')
  })

  it('owner-token browser never sees the family entry (it is already unlocked)', async () => {
    localStorage.setItem('gh_token', 'ghp_owner_token_for_test_only_000000000000')
    await renderApp()
    expect(screen.queryByTestId('family-code-entry')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /^ACTIVITY$/i }))
    expect(screen.getByRole('button', { name: /^NEXUS$/ })).toBeTruthy()
  })
})

describe('phone navigation rules (pinned styles)', () => {
  it('tab bar wraps so no tab can scroll off the visible edge, with real touch targets', async () => {
    const { container } = await renderApp()
    const settingsTab = screen.getByRole('button', { name: /^SETTINGS$/i })
    const tabBar = settingsTab.parentElement as HTMLElement
    expect(tabBar.style.flexWrap).toBe('wrap')
    expect(settingsTab.style.minHeight).toBe('40px')
    expect(settingsTab.style.touchAction).toBe('manipulation')
    // The app root fills the safe-area-padded #root box instead of re-declaring 100dvh
    // (which double-counted the viewport height and pushed content past the screen).
    const root = container.firstElementChild as HTMLElement
    expect(root.style.height).toBe('100%')
  })
})
