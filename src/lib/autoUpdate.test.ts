// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { liveBundle, newerDeployAvailable, runningBundle } from './autoUpdate'

const html = (bundle: string) => `<!doctype html><html><head><script type="module" crossorigin src="/forgeclaw/assets/${bundle}"></script></head></html>`

describe('auto-update (owner rule 2026-12-07: no manual steps)', () => {
  it('reads the running bundle, and nothing in dev', () => {
    const doc = new DOMParser().parseFromString(html('index-AAA111.js'), 'text/html')
    expect(runningBundle(doc)).toBe('/assets/index-AAA111.js')
    expect(runningBundle(new DOMParser().parseFromString('<script type="module" src="/src/main.tsx"></script>', 'text/html'))).toBe('')
  })

  it('reports a newer deploy only when the live index names a different bundle, bypassing the cache', async () => {
    const doc = new DOMParser().parseFromString(html('index-AAA111.js'), 'text/html')
    const fetchNew = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => new Response(html('index-BBB222.js')))
    expect(await newerDeployAvailable('https://x/forgeclaw/index.html', doc, fetchNew as unknown as typeof fetch)).toBe(true)
    expect(fetchNew.mock.calls[0][1]?.cache).toBe('no-store')
    const fetchSame = vi.fn<(url: string) => Promise<Response>>(async () => new Response(html('index-AAA111.js')))
    expect(await newerDeployAvailable('https://x/forgeclaw/index.html', doc, fetchSame as unknown as typeof fetch)).toBe(false)
  })

  it('never reloads on an unreadable index (offline, error page)', async () => {
    expect(await liveBundle('https://x/i.html', vi.fn<(url: string) => Promise<Response>>(async () => new Response('', { status: 503 })) as unknown as typeof fetch)).toBe('')
    const doc = new DOMParser().parseFromString(html('index-AAA111.js'), 'text/html')
    expect(await newerDeployAvailable('https://x/i.html', doc, vi.fn<(url: string) => Promise<Response>>(async () => { throw new Error('offline') }) as unknown as typeof fetch)).toBe(false)
  })
})
