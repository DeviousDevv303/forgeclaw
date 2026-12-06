import { describe, expect, it, vi } from 'vitest'
import { sendViaRouter } from './providerRouter'
import type { AIRequest } from './types'

// Owner report 2026-11-30: on the Qwen path an image request took minutes (Qwen3-8B on a CPU runner) while the Nexus
// path produced the picture. Cause: the image detector missed everyday phrasings, so the turn went to Qwen, which can only
// answer in text. A recognised request must reach generate_image on the FIRST router step, with no Qwen dispatch.
const tools = ['qwen_reason', 'generate_image', 'web_search'].map(name => ({ name, description: name, parameters: {} }))
const ask = (content: string): AIRequest => ({ model: 'qwen3-8b', systemPrompt: '', messages: [{ role: 'user', content }], tools })

describe('Qwen path: image requests skip the Qwen run', () => {
  for (const prompt of ['draw a castle at sunset', 'can you draw me a unicorn', 'I want an image of a beach', 'hazme una imagen de un gato']) {
    it(`"${prompt}" -> generate_image immediately`, async () => {
      const fetchMock = vi.fn()
      vi.stubGlobal('fetch', fetchMock)
      const result = await sendViaRouter(ask(prompt), '', 'qwen')
      expect(result.success).toBe(true)
      if (!result.success) return
      const calls = result.response.toolCalls ?? []
      expect(calls.map(c => c.name)).toEqual(['generate_image'])
      expect(calls[0].input).toMatchObject({ width: 512, height: 512 })
      expect(fetchMock).not.toHaveBeenCalled()
      vi.unstubAllGlobals()
    })
  }

  it('passes explicit wide and tall aspect ratios through to the image renderer', async () => {
    for (const [prompt, dimensions] of [
      ['generate a cinematic 16:9 image of a mountain', { width: 512, height: 288 }],
      ['make a 9:16 story image of a lighthouse', { width: 288, height: 512 }],
    ] as const) {
      vi.stubGlobal('fetch', vi.fn())
      const result = await sendViaRouter(ask(prompt), '', 'qwen')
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
