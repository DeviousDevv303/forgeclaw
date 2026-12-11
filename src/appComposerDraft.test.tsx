// @vitest-environment jsdom
// Owner report 2026-12-11: text pasted into the chat box vanished when a deploy landed. The auto-update reload stood
// down only for a run in progress, and the composer was saved nowhere (lib/composerDraft.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { DRAFT_KEY, mayAutoReload } from './lib/composerDraft'

const newer = vi.hoisted(() => ({ value: true, reloads: 0 }))
vi.mock('./lib/autoUpdate', () => ({ newerDeployAvailable: vi.fn(async () => newer.value), reloadPage: () => { newer.reloads++ } }))

beforeEach(() => {
  localStorage.clear()
  newer.value = true
  newer.reloads = 0
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })))
  Object.defineProperty(window, 'matchMedia', { writable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }) })
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as typeof HTMLCanvasElement.prototype.getContext
  Element.prototype.scrollIntoView = () => {}
  Object.defineProperty(window, 'speechSynthesis', { configurable: true, writable: true, value: { getVoices: () => [], speak() {}, cancel() {}, pause() {}, resume() {}, onvoiceschanged: null } })
  Object.defineProperty(navigator, 'languages', { value: ['en-US'], configurable: true })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.resetModules() })

const reloaded = () => newer.reloads > 0
const composer = () => document.querySelector('textarea.fc-composer-input') as HTMLTextAreaElement

async function returnToApp() {
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  await act(async () => { await new Promise(r => setTimeout(r, 0)) })
}

describe('the composer draft outranks automatic reloads', () => {
  it('mayAutoReload: never mid-run, never over unsent text', () => {
    expect(mayAutoReload({ running: false, draft: '' })).toBe(true)
    expect(mayAutoReload({ running: false, draft: '  \n' })).toBe(true)
    expect(mayAutoReload({ running: false, draft: 'pasted text' })).toBe(false)
    expect(mayAutoReload({ running: true, draft: '' })).toBe(false)
  })

  it('a newer deploy does not reload the page while the composer holds text, and the text is saved', async () => {
    const { default: App } = await import('./App')
    render(<App />)
    fireEvent.change(composer(), { target: { value: 'a long pasted paragraph' } })
    expect(localStorage.getItem(DRAFT_KEY)).toBe('a long pasted paragraph')
    await returnToApp()
    expect(reloaded()).toBe(false)
    expect(composer().value).toBe('a long pasted paragraph')
  })

  it('with an empty composer the newer deploy still loads (the auto-update rule stands)', async () => {
    const { default: App } = await import('./App')
    render(<App />)
    await returnToApp()
    expect(reloaded()).toBe(true)
  })

  it('a saved draft is back in the composer after a reload, and clearing it removes the saved copy', async () => {
    newer.value = false
    localStorage.setItem(DRAFT_KEY, 'half-written message')
    const { default: App } = await import('./App')
    render(<App />)
    expect(composer().value).toBe('half-written message')
    fireEvent.change(composer(), { target: { value: '' } })
    expect(localStorage.getItem(DRAFT_KEY)).toBeNull()
  })

  it('a restored draft stops an interrupted task from re-running by itself; it waits for RESUME', async () => {
    newer.value = false
    const t = Date.now() - 60_000 // inside the auto-resume window, so without a draft it would re-run
    localStorage.setItem('forgemind_history', JSON.stringify([
      { id: '1', role: 'user', content: 'What is the weather in Austin?', timestamp: t },
      { id: '2', role: 'assistant', content: '', streaming: true, timestamp: t },
    ]))
    localStorage.setItem(DRAFT_KEY, 'the paste I was about to send')
    const { default: App } = await import('./App')
    render(<App />)
    expect(await screen.findByText(/Tap RESUME to run it again/)).toBeTruthy()
    expect(screen.queryByText(/Resuming it now that you are back/)).toBeNull()
    expect(screen.getByText('What is the weather in Austin?')).toBeTruthy()
    expect(composer().value).toBe('the paste I was about to send')
  })
})
