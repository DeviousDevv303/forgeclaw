import { describe, expect, it, vi } from 'vitest'
import { sendViaRouter } from './providerRouter'
import type { AIRequest } from './types'

// Owner report 2026-11-30: on the Qwen path an image request took minutes (Qwen3-8B on a CPU runner) while the Nexus
// path produced the picture. Cause: the image detector missed everyday phrasings, so the turn went to Qwen, which can only
// answer in text. A recognised request must reach generate_image on the FIRST router step, with no Qwen dispatch.
const tools = ['qwen_reason', 'generate_image', 'web_search'].map(name => ({ name, description: name, parameters: {} }))
const ask = (content: string): AIRequest => ({ model: 'qwen3-8b', systemPrompt: '', messages: [{ role: 'user', content }], tools })

// Owner order 2026-12-06: every image request first searches for its subject (router-issued web_search, no Qwen run),
// then draws; "no search" skips the look-up. Either way the first step is never a Qwen dispatch.
const SEARCH_HIT = '1. Reference page\n   https://example.org/ref\n   A short description of the subject.'
const afterSearch = (content: string): AIRequest => ({
  ...ask(content),
  messages: [
    { role: 'user', content },
    { role: 'assistant', content: '', tool_calls: [{ id: 'deterministic-image-research-1', name: 'web_search', input: { query: 'x' } }] },
    { role: 'tool', tool_call_id: 'deterministic-image-research-1', content: SEARCH_HIT },
  ],
})

describe('Qwen path: image requests skip the Qwen run', () => {
  for (const prompt of ['draw a castle at sunset', 'can you draw me a unicorn', 'I want an image of a beach', 'hazme una imagen de un gato']) {
    it(`"${prompt}" -> a router-issued look-up, then generate_image, never Qwen`, async () => {
      const fetchMock = vi.fn()
      vi.stubGlobal('fetch', fetchMock)
      const first = await sendViaRouter(ask(prompt), '', 'qwen')
      expect(first.success).toBe(true)
      if (!first.success) return
      expect((first.response.toolCalls ?? []).map(c => c.name)).toEqual(['web_search'])
      const second = await sendViaRouter(afterSearch(prompt), '', 'qwen')
      expect(second.success).toBe(true)
      if (!second.success) return
      const calls = second.response.toolCalls ?? []
      expect(calls.map(c => c.name)).toEqual(['generate_image'])
      expect(calls[0].input).toMatchObject({ width: 512, height: 512 })
      expect(fetchMock).not.toHaveBeenCalled()
      vi.unstubAllGlobals()
    })
  }

  it('"no search" draws on the first step', async () => {
    vi.stubGlobal('fetch', vi.fn())
    const result = await sendViaRouter(ask('draw a castle at sunset, no search'), '', 'qwen')
    expect(result.success && result.response.toolCalls?.map(c => c.name)).toEqual(['generate_image'])
    vi.unstubAllGlobals()
  })

  it('passes explicit wide and tall aspect ratios through to the image renderer', async () => {
    for (const [prompt, dimensions] of [
      ['generate a cinematic 16:9 image of a mountain', { width: 512, height: 288 }],
      ['make a 9:16 story image of a lighthouse', { width: 288, height: 512 }],
    ] as const) {
      vi.stubGlobal('fetch', vi.fn())
      const result = await sendViaRouter(afterSearch(prompt), '', 'qwen')
      expect(result.success).toBe(true)
      if (result.success) expect(result.response.toolCalls?.[0].input).toMatchObject(dimensions)
      vi.unstubAllGlobals()
    }
  })

  it('an ordinary question still goes to Qwen', async () => {
    vi.stubGlobal('fetch', vi.fn())
    const result = await sendViaRouter(ask('draw conclusions from the last build log'), '', 'qwen')
    expect(result.success && result.response.toolCalls?.map(c => c.name)).toEqual(['qwen_reason'])
    vi.unstubAllGlobals()
  })
})
