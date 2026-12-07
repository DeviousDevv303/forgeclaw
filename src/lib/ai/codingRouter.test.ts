// @vitest-environment jsdom
// Owner directive 2026-12-07: Qwen stays the provider; any coding call reaches the coding model by
// itself (relay /v1/family/chat/completions, where every call is recorded for NEXUS).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isCodingRequest } from '../codingRequest'

const RELAY = 'https://relay.example'

describe('isCodingRequest', () => {
  it.each([
    'make me a game where a cat jumps over boxes',
    'write a python script that renames my files',
    'fix this bug: TypeError: cannot read properties of undefined',
    'how do I make a for loop in javascript',
    'build a website for my bar',
    'can you debug my function',
    '```js\nconsole.log(1)\n```',
    'hazme un videojuego de carros',
  ])('routes %s', text => expect(isCodingRequest(text)).toBe(true))

  it.each([
    'make me a picture of a lighthouse',
    'write a story about a video game hero',
    'help me study for my history test',
    'what is the capital of France',
    'write an email to my teacher',
    'hi',
  ])('keeps %s on Qwen', text => expect(isCodingRequest(text)).toBe(false))
})

describe('router: coding requests reach the coding model by themselves', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.stubEnv('VITE_PUBLIC_RELAY_URL', RELAY)
  })
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetModules() })

  async function send(content: string, provider: 'qwen' | 'nexus-intelligence' = 'qwen') {
    const { sendViaRouter } = await import('./providerRouter')
    return sendViaRouter({ model: 'qwen3-8b', systemPrompt: 'sys', messages: [{ role: 'user', content }] }, '', provider)
  }

  it('sends a coding ask to the relay coding route with the family code and returns its answer', async () => {
    localStorage.setItem('forgeclaw_family_code', 'lighthouse-test')
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => Response.json({ model: '@cf/deepseek-ai/deepseek-v4-flash-0731', choices: [{ message: { content: 'Here is your game:\n```py\nprint(1)\n```' } }] }))
    vi.stubGlobal('fetch', fetchMock)
    const result = await send('make me a game where a cat jumps over boxes')
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.response.provider).toBe('coding-model')
    expect(result.response.stopReason).toBe('coding-intent')
    expect(result.response.text).toContain('Here is your game')
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(`${RELAY}/v1/family/chat/completions`)
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer lighthouse-test')
    const body = JSON.parse(String(init?.body)) as { messages: Array<{ role: string }>; stream: boolean }
    expect(body.messages[0]).toMatchObject({ role: 'system' })
    expect(body.stream).toBe(false)
  })

  it('the owner device uses the relay owner key', async () => {
    localStorage.setItem('fc_relay_owner_key', 'owner-key-test')
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => Response.json({ model: 'm', choices: [{ message: { content: 'code' } }] }))
    vi.stubGlobal('fetch', fetchMock)
    const result = await send('write a python script that renames my files', 'nexus-intelligence')
    expect(result.success && result.response.provider).toBe('coding-model')
    expect((fetchMock.mock.calls[0][1]?.headers as Record<string, string>).Authorization).toBe('Bearer owner-key-test')
  })

  it('a non-coding ask never touches the coding route', async () => {
    localStorage.setItem('forgeclaw_family_code', 'lighthouse-test')
    const fetchMock = vi.fn<(url: string) => Promise<Response>>(async () => new Response('{}', { status: 500 }))
    vi.stubGlobal('fetch', fetchMock)
    await send('what is the capital of France').catch(() => undefined)
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/v1/family/chat/completions'))).toBe(false)
  })

  it('falls back to the selected provider when the coding route refuses', async () => {
    localStorage.setItem('forgeclaw_family_code', 'lighthouse-test')
    const fetchMock = vi.fn(async (url: string) => String(url).includes('/v1/family/chat/completions') ? new Response('{}', { status: 503 }) : new Response('{}', { status: 500 }))
    vi.stubGlobal('fetch', fetchMock)
    const result = await send('make me a game where a cat jumps over boxes').catch(() => undefined)
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/v1/family/chat/completions'))).toBe(true)
    expect(result && result.success && result.response.provider === 'coding-model').toBe(false)
  })
})
