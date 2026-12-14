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

  // Owner report 2026-12-06: after an image request and a photo of the picture he wanted, "Re render your version of it"
  // reached the Nexus language model, which answered with a garbled spawn_agent call. The redraw is resolved from the
  // conversation and goes the same way as an image request: look up the earlier subject, then draw it as the photo shows.
  const REDRAW_HISTORY: AIRequest['messages'] = [
    { role: 'user', content: 'Make me an image of smart dust high tech iots' },
    { role: 'assistant', content: '' },
    { role: 'user', content: 'This is what we were aiming for' },
    { role: 'assistant', content: "The image depicts a hand holding a small, glowing object that appears to be a miniature device.\n\nPhoto analyzed by ForgeClaw's vision workflow (Qwen/Qwen2-VL-2B-Instruct · run https://github.com/DeviousDevv303/forgeclaw/actions/runs/1); the text-only Nexus checkpoint was not asked to interpret the image." },
  ]
  it('"Re render your version of it" after a photo looks up the earlier subject, then draws it as the photo shows', async () => {
    const ask = { role: 'user' as const, content: 'Re render your version of it' }
    const first = await sendViaRouter({ model, systemPrompt: '', tools: TOOLS, messages: [...REDRAW_HISTORY, ask] }, '', provider)
    expect(first.success).toBe(true)
    if (!first.success) return
    expect(first.response.toolCalls?.map(c => c.name)).toEqual(['web_search'])
    expect(first.response.toolCalls?.[0]?.input.query).toBe('smart dust high tech iots')
    const hit = '1. Smart dust - Wikipedia\n   https://en.wikipedia.org/wiki/Smartdust\n   A system of many tiny microelectromechanical sensors (motes).'
    const second = await sendViaRouter({ model, systemPrompt: '', tools: TOOLS, messages: [
      ...REDRAW_HISTORY, ask,
      { role: 'assistant', content: '', tool_calls: [{ id: 'deterministic-image-research-1', name: 'web_search', input: { query: 'smart dust high tech iots' } }] },
      { role: 'tool', tool_call_id: 'deterministic-image-research-1', content: hit },
    ] }, '', provider)
    expect(second.success).toBe(true)
    if (!second.success) return
    const call = second.response.toolCalls?.[0]
    expect(call?.name).toBe('generate_image')
    expect(call?.id.startsWith('direct-image-')).toBe(true)
    const prompt = String(call?.input.prompt)
    expect(prompt).toMatch(/^Make me an image of smart dust high tech iots\. It should look like this: The image depicts a hand holding/)
    expect(prompt).toMatch(/microelectromechanical sensors/)
    expect(prompt).not.toMatch(/Re render|aiming for|ForgeClaw|workflow/i)
    expect(isRouterIssued(second.response.stopReason)).toBe(true)
  })

  it('"do it again" right after a picture draws the same subject; after something else it is not a picture', async () => {
    const drawn = await sendViaRouter({ model, systemPrompt: '', tools: TOOLS.filter(t => t.name !== 'web_search'), messages: [
      { role: 'user', content: 'make me an image of a red fox in snow' }, { role: 'assistant', content: '' }, { role: 'user', content: 'do it again' },
    ] }, '', provider)
    expect(drawn.success && drawn.response.toolCalls?.[0]).toMatchObject({ name: 'generate_image', input: { prompt: 'make me an image of a red fox in snow' } })
    const other = await sendViaRouter({ model, systemPrompt: '', tools: TOOLS.filter(t => t.name !== 'web_search'), messages: [
      { role: 'user', content: 'make me an image of a red fox in snow' }, { role: 'assistant', content: '' },
      { role: 'user', content: 'what is a fox?' }, { role: 'assistant', content: 'A small wild canid.' }, { role: 'user', content: 'do it again' },
    ] }, '', provider)
    expect(other.success && other.response.toolCalls?.some(c => c.name === 'generate_image')).toBeFalsy()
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

// Incident #002 (owner, 2026-12-13): after a photo analysis, "Generate me ur version of the jaggernaut" ended in prose.
describe.each([['nexus-intelligence', 'nexus-run39'], ['qwen', 'qwen3-8b']] as const)('Incident #002 redraw under %s', (provider, model) => {
  const PHOTO: AIRequest['messages'] = [
    { role: 'user', content: 'Me. A jaggernaut.' },
    { role: 'assistant', content: "The image shows a large armored figure standing in a ruined street.\n\nPhoto analyzed by ForgeClaw's vision workflow (Qwen/Qwen2-VL-2B-Instruct · run https://github.com/DeviousDevv303/forgeclaw/actions/runs/1); the text-only Nexus checkpoint was not asked to interpret the image." },
  ]
  const OWNER = { role: 'user' as const, content: 'Generate me ur version of the jaggernaut' }

  it('draws the picture the conversation holds', async () => {
    const result = await sendViaRouter({ model, systemPrompt: '', tools: TOOLS, messages: [...PHOTO, OWNER] }, '', provider)
    expect(result.success).toBe(true)
    if (!result.success) return
    const call = result.response.toolCalls?.[0]
    expect(call?.name).toBe('generate_image')
    expect(call?.id.startsWith('direct-image-')).toBe(true)
    expect(String(call?.input.prompt)).toMatch(/^jaggernaut\. It should look like this: The image shows a large armored figure/)
  })

  it('a chat with no picture is not turned into an image request', async () => {
    const result = await sendViaRouter({ model, systemPrompt: '', tools: TOOLS, messages: [OWNER] }, '', provider)
    const call = result.success ? result.response.toolCalls?.[0] : undefined
    expect(call?.name === 'generate_image' && call.id.startsWith('direct-image-')).toBe(false)
  })
})

// Owner, 2026-12-14: "Generate me Mexican Spiderman" ended in a search and a text answer. The page and the background runner
// both route through sendViaRouter, so these hold with Background ON and OFF.
describe.each([['nexus-intelligence', 'nexus-run39'], ['qwen', 'qwen3-8b']] as const)('"generate me <short name>" under %s', (provider, model) => {
  const send = (messages: AIRequest['messages']) => sendViaRouter({ model, systemPrompt: '', tools: TOOLS, messages }, '', provider)

  it('"Generate me Mexican Spiderman" looks up its subject, then draws it', async () => {
    const OWNER = 'Generate me Mexican Spiderman'
    const first = await send([{ role: 'user', content: OWNER }])
    expect(first).toMatchObject({ success: true, response: { stopReason: 'deterministic-image-research' } })
    if (first.success) expect(first.response.toolCalls?.[0]?.name).toBe('web_search')
    const drawn = await send(afterSearch(SEARCH_RESULT, OWNER))
    expect(drawn.success).toBe(true)
    if (!drawn.success) return
    expect(drawn.response.toolCalls?.[0]?.name).toBe('generate_image')
    expect(String(drawn.response.toolCalls?.[0]?.input.prompt)).toMatch(/Mexican Spiderman/)
  })

  it('"generate me a plan" and "make me a list" stay text', async () => {
    for (const ask of ['generate me a plan', 'make me a list']) {
      const result = await send([{ role: 'user', content: ask }])
      const call = result.success ? result.response.toolCalls?.[0] : undefined
      expect(call?.name === 'generate_image' || call?.id.startsWith('deterministic-image-research')).toBe(false)
    }
  })
})

// Owner, 2026-12-14: "Generate image of it" drew the words "Generate image of it" (Generate Image 49247665133).
describe.each([['nexus-intelligence', 'nexus-run39'], ['qwen', 'qwen3-8b']] as const)('a picture of "it" under %s', (provider, model) => {
  const BEFORE: AIRequest['messages'] = [
    { role: 'user', content: 'The sonic weapon the US used it in Venezuela. it literally caused Havana Syndrome' },
    { role: 'assistant', content: 'The device described is a directed-energy or acoustic weapon: a dish-shaped emitter that focuses pulsed energy.' },
  ]
  const ASK = { role: 'user' as const, content: 'Generate image of it' }
  it('looks up and draws what "it" refers to', async () => {
    const first = await sendViaRouter({ model, systemPrompt: '', tools: TOOLS, messages: [...BEFORE, ASK] }, '', provider)
    expect(first).toMatchObject({ success: true, response: { stopReason: 'deterministic-image-research' } })
    const drawn = await sendViaRouter({ model, systemPrompt: '', tools: TOOLS, messages: [...BEFORE, ASK,
      { role: 'assistant', content: '', tool_calls: [{ id: 'deterministic-image-research-1', name: 'web_search', input: { query: 'x' } }] },
      { role: 'tool', tool_call_id: 'deterministic-image-research-1', content: SEARCH_RESULT }] }, '', provider)
    expect(drawn.success).toBe(true)
    if (!drawn.success) return
    const prompt = String(drawn.response.toolCalls?.[0]?.input.prompt)
    expect(drawn.response.toolCalls?.[0]?.name).toBe('generate_image')
    expect(prompt).toMatch(/sonic weapon/)
    expect(prompt).toMatch(/dish-shaped emitter/)
    expect(prompt).not.toMatch(/^Generate image of it/)
  })
})
