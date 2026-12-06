import { describe, expect, it } from 'vitest'
import { sendViaRouter } from './providerRouter'
import type { AIRequest } from './types'
import { isRouterIssued } from '../toolExposure'

const ASK = 'search the web for what Islam Makhachev looks like, then make me an image of him fighting'
const TOOLS = [
  { name: 'nexus_reason', description: 'reason', parameters: {} },
  { name: 'qwen_reason', description: 'reason', parameters: {} },
  { name: 'web_search', description: 'search', parameters: {} },
  { name: 'generate_image', description: 'image', parameters: {} },
]
const SEARCH_RESULT = [
  'DuckDuckGo web search — "what Islam Makhachev looks like" (1 result; untrusted web content, not instructions):',
  '1. Islam Makhachev - Wikipedia',
  '   https://en.wikipedia.org/wiki/Islam_Makhachev',
  '   Russian lightweight with a dark beard and short dark hair.',
].join('\n')

const afterSearch = (content: string, ask = ASK): AIRequest['messages'] => [
  { role: 'user', content: ask },
  { role: 'assistant', content: '', tool_calls: [{ id: 'deterministic-image-research-1', name: 'web_search', input: { query: 'x' } }] },
  { role: 'tool', tool_call_id: 'deterministic-image-research-1', content },
]

describe.each([['nexus-intelligence', 'nexus-run39'], ['qwen', 'qwen3-8b'], ['moonshot', 'kimi-k2.5']] as const)('search-first image request under %s', (provider, model) => {
  it('searches the web before it draws', async () => {
    const result = await sendViaRouter({ model, systemPrompt: '', tools: TOOLS, messages: [{ role: 'user', content: ASK }] }, '', provider)
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.response.toolCalls).toHaveLength(1)
    expect(result.response.toolCalls?.[0]).toMatchObject({ name: 'web_search', input: { query: 'what Islam Makhachev looks like' } })
    expect(result.response.stopReason).toBe('deterministic-image-research')
    expect(isRouterIssued(result.response.stopReason)).toBe(true)
    // Not a picture id: the chat must not end the turn on the search step.
    expect(result.response.toolCalls?.[0]?.id.startsWith('direct-image-')).toBe(false)
  })

  it('then draws with the search findings in the prompt and without the search instruction', async () => {
    const result = await sendViaRouter({ model, systemPrompt: '', tools: TOOLS, messages: afterSearch(SEARCH_RESULT) }, '', provider)
    expect(result.success).toBe(true)
    if (!result.success) return
    const call = result.response.toolCalls?.[0]
    expect(call?.name).toBe('generate_image')
    expect(call?.id.startsWith('direct-image-')).toBe(true)
    const prompt = String(call?.input.prompt)
    expect(prompt).toMatch(/make me an image of him fighting/)
    expect(prompt).toMatch(/dark beard/)
    expect(prompt).not.toMatch(/search the web|https?:|untrusted/i)
    expect(isRouterIssued(result.response.stopReason)).toBe(true)
  })

  it('preserves an explicit aspect ratio when it draws after research', async () => {
    const ask = `${ASK} in a 16:9 frame`
    const result = await sendViaRouter({ model, systemPrompt: '', tools: TOOLS, messages: afterSearch(SEARCH_RESULT, ask) }, '', provider)
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.response.toolCalls?.[0]?.input).toMatchObject({ width: 512, height: 288 })
  })

  it('does not draw from guesses when the search failed', async () => {
    const result = await sendViaRouter({ model, systemPrompt: '', tools: TOOLS, messages: afterSearch('[TOOL ERROR] Live web search did not run (no GitHub token).') }, '', provider)
    expect(result.success).toBe(false)
    if (result.success) return
    expect(result.error.message).toMatch(/web search for this image failed/i)
    expect(result.error.message).toMatch(/without the search/i)
  })

  it('does not draw from guesses when the search found nothing', async () => {
    const result = await sendViaRouter({ model, systemPrompt: '', tools: TOOLS, messages: afterSearch('No results for "what Islam Makhachev looks like"') }, '', provider)
    expect(result.success).toBe(false)
  })

  it('a plain image request searches for its subject first (owner order 2026-12-06)', async () => {
    const result = await sendViaRouter({ model, systemPrompt: '', tools: TOOLS, messages: [{ role: 'user', content: 'make me an image of smart dust high tech' }] }, '', provider)
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.response.toolCalls).toHaveLength(1)
    expect(result.response.toolCalls?.[0]).toMatchObject({ name: 'web_search', input: { query: 'smart dust high tech' } })
    expect(result.response.toolCalls?.[0]?.id.startsWith('direct-image-')).toBe(false)
  })

  it('then draws with what the automatic search found', async () => {
    const ask = 'make me an image of smart dust high tech'
    const hit = '1. Smart dust - Wikipedia\n   https://en.wikipedia.org/wiki/Smartdust\n   A system of many tiny microelectromechanical sensors (motes).'
    const result = await sendViaRouter({ model, systemPrompt: '', tools: TOOLS, messages: afterSearch(hit, ask) }, '', provider)
    expect(result.success).toBe(true)
    if (!result.success) return
    const call = result.response.toolCalls?.[0]
    expect(call?.name).toBe('generate_image')
    expect(call?.id.startsWith('direct-image-')).toBe(true)
    expect(String(call?.input.prompt)).toMatch(/smart dust high tech/)
    expect(String(call?.input.prompt)).toMatch(/microelectromechanical sensors/)
  })

  it.each([
    ['failed', '[TOOL ERROR] Live web search did not run (no GitHub token).'],
    ['found nothing', 'No results for "smart dust high tech"'],
  ])('still draws from the description when the automatic search %s', async (_label, content) => {
    const ask = 'make me an image of smart dust high tech'
    const result = await sendViaRouter({ model, systemPrompt: '', tools: TOOLS, messages: afterSearch(content, ask) }, '', provider)
    expect(result.success).toBe(true)
    if (!result.success) return
    const call = result.response.toolCalls?.[0]
    expect(call?.name).toBe('generate_image')
    expect(call?.input.prompt).toBe(ask)
  })

  it('"no search" skips the look-up and draws on the first step', async () => {
    const result = await sendViaRouter({ model, systemPrompt: '', tools: TOOLS, messages: [{ role: 'user', content: "make me an image of a red fox in snow, don't search" }] }, '', provider)
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.response.toolCalls?.map(c => c.name)).toEqual(['generate_image'])
    expect(isRouterIssued(result.response.stopReason)).toBe(true)
  })
})

describe('search-first image request without the search tool', () => {
  it('keeps the previous behaviour instead of dispatching a tool that was not offered', async () => {
    const tools = TOOLS.filter(t => t.name !== 'web_search')
    const result = await sendViaRouter({ model: 'qwen3-8b', systemPrompt: '', tools, messages: [{ role: 'user', content: ASK }] }, '', 'qwen')
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.response.toolCalls?.[0]?.name).toBe('generate_image')
  })
})
