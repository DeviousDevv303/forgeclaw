import { describe, expect, it } from 'vitest'
import { isResearchRequest, sendViaRouter } from './providerRouter'
import type { AIRequest } from './types'

const tools = ['qwen_reason', 'deep_research', 'github_repo_state'].map(name => ({ name, description: name, parameters: {} }))
const toolsWithSearch = [...tools, { name: 'web_search', description: 'web_search', parameters: {} }]
const ask = (content: string, extra: AIRequest['messages'] = [], toolset = tools): AIRequest => ({ model: 'qwen3-8b', systemPrompt: '', messages: [{ role: 'user', content }, ...extra], tools: toolset })
const NO_SOURCES: AIRequest['messages'] = [
  { role: 'assistant', content: '', tool_calls: [{ id: 'r1', name: 'deep_research', input: {} }] },
  { role: 'tool', content: '[TOOL ERROR] deep_research found no readable sources for "x". Nothing can be cited.', tool_call_id: 'r1' },
]

describe('Qwen deep research route', () => {
  it('gathers sources before Qwen reasons, even when the question mentions GitHub', async () => {
    const result = await sendViaRouter(ask('Research how GitHub Pages compares to Netlify for static sites'), '', 'qwen')
    expect(result).toMatchObject({ success: true, response: { stopReason: 'deterministic-deep-research' } })
    if (result.success) expect(result.response.toolCalls?.[0]).toMatchObject({ name: 'deep_research', input: { question: 'Research how GitHub Pages compares to Netlify for static sites', max_sources: 6 } })
  })

  it('then hands Qwen the numbered evidence', async () => {
    const evidence = '✓ Deep research: 2 source(s) for "x"\nWrite the answer only from these sources and cite them as [n].\n[1] A\nhttps://a.example\nfacts'
    const result = await sendViaRouter(ask('Research x', [
      { role: 'assistant', content: '', tool_calls: [{ id: 'r1', name: 'deep_research', input: {} }] },
      { role: 'tool', content: evidence, tool_call_id: 'r1' },
    ]), '', 'qwen')
    expect(result).toMatchObject({ success: true, response: { stopReason: 'deterministic-qwen-reasoning' } })
    if (result.success) expect(String(result.response.toolCalls?.[0]?.input.context)).toContain('cite them as [n]')
  })

  it('reports the miss as the result instead of letting Qwen answer from memory', async () => {
    const result = await sendViaRouter(ask('Research x', NO_SOURCES), '', 'qwen')
    expect(result).toMatchObject({ success: true, response: { stopReason: 'deterministic-research-no-sources' } })
    if (result.success) {
      expect(result.response.text).toMatch(/no readable sources/)
      expect(result.response.text).toMatch(/not been answered from the model's memory/)
      expect(result.response.toolCalls ?? []).toHaveLength(0)
    }
  })

  it('falls back to web_search when deep research finds no sources and search is available', async () => {
    const result = await sendViaRouter(ask('Research x', NO_SOURCES, toolsWithSearch), '', 'qwen')
    expect(result).toMatchObject({ success: true, response: { stopReason: 'deterministic-research-web-fallback' } })
    if (result.success) expect(result.response.toolCalls?.[0]).toMatchObject({ name: 'web_search' })
  })

  it('hands Qwen the web search results when the fallback finds sources', async () => {
    const found = 'Web search results for "x":\n1. Brazil releases documents — https://example.gov.br\nUNIQUE-FALLBACK-FINDING'
    const result = await sendViaRouter(ask('Research x', [
      ...NO_SOURCES,
      { role: 'assistant', content: '', tool_calls: [{ id: 'w1', name: 'web_search', input: {} }] },
      { role: 'tool', content: found, tool_call_id: 'w1' },
    ], toolsWithSearch), '', 'qwen')
    expect(result).toMatchObject({ success: true, response: { stopReason: 'deterministic-qwen-reasoning' } })
    if (result.success) expect(JSON.stringify(result.response.toolCalls?.[0]?.input)).toContain('UNIQUE-FALLBACK-FINDING')
  })

  it('reports the miss when the web search fallback also comes up empty', async () => {
    const result = await sendViaRouter(ask('Research x', [
      ...NO_SOURCES,
      { role: 'assistant', content: '', tool_calls: [{ id: 'w1', name: 'web_search', input: {} }] },
      { role: 'tool', content: 'No results for "x"', tool_call_id: 'w1' },
    ], toolsWithSearch), '', 'qwen')
    expect(result).toMatchObject({ success: true, response: { stopReason: 'deterministic-research-no-sources' } })
    if (result.success) expect(result.response.text).toMatch(/both found no readable sources/)
  })

  it('still hard-fails when Guardian blocked the research — no fallback routes around a block', async () => {
    const result = await sendViaRouter(ask('Research x', [
      { role: 'assistant', content: '', tool_calls: [{ id: 'r1', name: 'deep_research', input: {} }] },
      { role: 'tool', content: '[GUARDIAN BLOCKED] research request refused', tool_call_id: 'r1' },
    ], toolsWithSearch), '', 'qwen')
    expect(result.success).toBe(false)
    if (!result.success) expect(result.error.message).toMatch(/was not asked to answer from memory/)
  })

  it('does not treat ordinary questions as research', () => {
    expect(isResearchRequest('fix the failing test')).toBe(false)
    expect(isResearchRequest('what does the evidence say about intermittent fasting')).toBe(true)
    expect(isResearchRequest('compare the best static hosts')).toBe(true)
  })
})
