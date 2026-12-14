import { describe, expect, it } from 'vitest'
import { getBestProvider, isNexusIntelligenceProvider, NEXUS_QWEN_ANSWER_STOP_REASON, sendViaRouter } from './providerRouter'
import type { AIRequest } from './types'
import { NEXUS_DIRECT_ANSWERS, NEXUS_MODEL_ID } from './nexusSeat'
import { buildNexusPrompt, NEXUS_QWEN_ANSWER_NOTE } from './nexusIntelligenceContext'
import { FORGE_TOOLS } from '../forgeTools'
import { isModelChosen, isRouterIssued, nexusDispatchToolNames } from '../toolExposure'

const TOOLS = [{ name: 'nexus_reason', description: 'reason', parameters: {} }]
const CALL_SEGMENT = '<|route:tool|><|call|>{"name":"github_read_file","arguments":{"path":"package.json"}}<|/call|>'
const ANSWER_SEGMENT = '<|ev:verified|><|answer|>The package is named forgeclaw.<|/answer|><|end|>'

function nexusResult(segment: string, id = 'nexus-1'): string {
  return `✓ Nexus Intelligence completed as ${id} on DeviousDevv303/forgeclaw@main.\nStages: dispatch=accepted; checkpoint=nexus-run39-sha256-4cbbcf102698.\nRun: https://github.com/DeviousDevv303/forgeclaw/actions/runs/1\n\n${segment}`
}

describe('Nexus Intelligence router loop', () => {
  it('is registered as its own provider, distinct from the Qwen walk', async () => {
    expect(isNexusIntelligenceProvider('nexus-intelligence')).toBe(true)
    expect(isNexusIntelligenceProvider('qwen')).toBe(false)
    await expect(getBestProvider('', 'nexus-intelligence')).resolves.toEqual({ providerId: 'nexus-intelligence', model: NEXUS_MODEL_ID, level: 1 })
  })

  it('bootstraps a nexus_reason dispatch for a fresh message', async () => {
    const request: AIRequest = { model: 'nexus-run39', systemPrompt: '', messages: [{ role: 'user', content: 'github_read_file path="package.json"' }], tools: TOOLS }
    const result = await sendViaRouter(request, '', 'nexus-intelligence')
    expect(result).toMatchObject({ success: true, response: { provider: 'nexus-intelligence', stopReason: 'deterministic-nexus-reasoning' } })
    if (result.success) {
      expect(result.response.toolCalls?.[0]?.name).toBe('nexus_reason')
      expect(result.response.toolCalls?.[0]?.input.task).toBe('github_read_file path="package.json"')
      expect(result.response.toolCalls?.[0]?.input.context).toBeUndefined()
    }
  })

  describe('a research request under Nexus is answered by Qwen from sources, never refused (owner, 2026-12-14)', () => {
    const ASK = 'Lets do some research into that new human like AI from Nuance Labs'
    const QWEN_DONE = '✓ Qwen/Qwen3-8B completed as qwen-1; checkpoint=qwen3-8b\n\nNuance Labs builds ... [1]'
    const send = (messages: AIRequest['messages']) => sendViaRouter({ model: 'nexus-run39', systemPrompt: '', tools: TOOLS, messages }, '', 'nexus-intelligence')
    const step = (id: string, name: string, content: string): AIRequest['messages'] => [
      { role: 'assistant', content: '', tool_calls: [{ id, name, input: {} }] },
      { role: 'tool', tool_call_id: id, content },
    ]

    it('Nexus is asked first: it keeps the tool decision', async () => {
      const result = await send([{ role: 'user', content: ASK }])
      expect(result).toMatchObject({ success: true, response: { stopReason: 'deterministic-nexus-reasoning' } })
      if (result.success) expect(result.response.toolCalls?.[0]?.name).toBe('nexus_reason')
    })

    it('Nexus answered without a search: deep research runs, then Qwen answers from it', async () => {
      const base: AIRequest['messages'] = [{ role: 'user', content: ASK }, ...step('b1', 'nexus_reason', nexusResult('<|route:direct|><|answer|>Age<|/answer|><|end|>'))]
      const research = await send(base)
      expect(research).toMatchObject({ success: true, response: { stopReason: 'deterministic-deep-research', provider: 'nexus-intelligence' } })
      if (!research.success) return
      expect(research.response.toolCalls?.[0]).toMatchObject({ name: 'deep_research', input: { question: ASK } })
      const withSources = [...base, ...step('r1', 'deep_research', '[1] Nuance Labs launches ... https://example.com/a')]
      const handoff = await send(withSources)
      expect(handoff).toMatchObject({ success: true, response: { stopReason: NEXUS_QWEN_ANSWER_STOP_REASON } })
      if (!handoff.success) return
      expect(JSON.stringify(handoff.response.toolCalls?.[0]?.input)).toContain('Nuance Labs launches')
      const answered = await send([...withSources, ...step('q1', 'qwen_reason', QWEN_DONE)])
      expect(answered).toMatchObject({ success: true, response: { stopReason: 'nexus-qwen-answer-complete', text: 'Nuance Labs builds ... [1]' } })
      if (answered.success) expect(answered.response.text).not.toContain('not a reliable research')
    })

    it('Nexus searched itself: Qwen answers from that search, with no second look-up', async () => {
      const search = '<|route:tool|><|call|>{"name":"web_search","arguments":{"query":"Nuance Labs human like AI"}}<|/call|>'
      const result = await send([{ role: 'user', content: ASK }, ...step('b1', 'nexus_reason', nexusResult(search)),
        ...step('s1', 'web_search', '1. Nuance Labs unveils ...'), ...step('b2', 'nexus_reason', nexusResult('<|route:direct|><|answer|>Age<|/answer|><|end|>', 'nexus-2'))])
      expect(result).toMatchObject({ success: true, response: { stopReason: NEXUS_QWEN_ANSWER_STOP_REASON } })
      if (result.success) expect(JSON.stringify(result.response.toolCalls?.[0]?.input)).toContain('Nuance Labs unveils')
    })

    it('deep research found nothing: one web search, and nothing found at all ends honestly, not from memory', async () => {
      const base: AIRequest['messages'] = [{ role: 'user', content: ASK }, ...step('b1', 'nexus_reason', nexusResult('<|route:direct|><|answer|>Age<|/answer|><|end|>')),
        ...step('r1', 'deep_research', '[TOOL ERROR] deep_research: no readable sources')]
      const fallback = await send(base)
      expect(fallback).toMatchObject({ success: true, response: { stopReason: 'deterministic-research-web-fallback' } })
      const none = await send([...base, ...step('w1', 'web_search', 'No results for "x"')])
      expect(none).toMatchObject({ success: true, response: { stopReason: 'deterministic-research-no-sources' } })
    })
  })

  it('turns a call segment into a normal app tool call', async () => {
    const request: AIRequest = {
      model: 'nexus-run39', systemPrompt: '', tools: TOOLS,
      messages: [
        { role: 'user', content: 'github_read_file path="package.json"' },
        { role: 'assistant', content: '', tool_calls: [{ id: 'b1', name: 'nexus_reason', input: { task: 'github_read_file path="package.json"' } }] },
        { role: 'tool', tool_call_id: 'b1', content: nexusResult(CALL_SEGMENT) },
      ],
    }
    const result = await sendViaRouter(request, '', 'nexus-intelligence')
    expect(result).toMatchObject({ success: true, response: { provider: 'nexus-intelligence', stopReason: 'nexus-tool-call' } })
    if (result.success) {
      expect(result.response.toolCalls?.[0]?.name).toBe('github_read_file')
      expect(result.response.toolCalls?.[0]?.input).toEqual({ path: 'package.json' })
    }
  })

  it('still dispatches a fourth call in the turn instead of hitting the call cap', async () => {
    // The frozen swarm benchmark expects up to 6 spawns in a turn (sw-018; sw-006
    // expects 4). With the old cap of 3, this fourth spawn segment came back as the
    // nexus-call-cap text and the spawn never ran — those rows were unpassable in
    // the app even for a perfect model.
    const spawnSegment = (task: string) => `<|route:tool|><|call|>${JSON.stringify({ name: 'spawn_agent', arguments: { system_prompt: 'You are a research agent.', task, tools: 'web_search' } })}<|/call|>`
    const messages: AIRequest['messages'] = [{ role: 'user', content: 'check the repo state, the test suite, and the docs, in parallel' }]
    for (let i = 1; i <= 3; i++) {
      messages.push(
        { role: 'assistant', content: '', tool_calls: [{ id: `b${i}`, name: 'nexus_reason', input: { task: 'check things in parallel' } }] },
        { role: 'tool', tool_call_id: `b${i}`, content: nexusResult(spawnSegment(`subtask ${i}`), `nexus-${i}`) },
        { role: 'assistant', content: '', tool_calls: [{ id: `s${i}`, name: 'spawn_agent', input: { system_prompt: 'You are a research agent.', task: `subtask ${i}`, tools: 'web_search' } }] },
        { role: 'tool', tool_call_id: `s${i}`, content: `Sub-agent ${i} completed and returned its findings.` },
      )
    }
    messages.push(
      { role: 'assistant', content: '', tool_calls: [{ id: 'b4', name: 'nexus_reason', input: { task: 'check things in parallel' } }] },
      { role: 'tool', tool_call_id: 'b4', content: nexusResult(spawnSegment('subtask 4'), 'nexus-4') },
    )
    const request: AIRequest = { model: 'nexus-run39', systemPrompt: '', tools: TOOLS, messages }
    const result = await sendViaRouter(request, '', 'nexus-intelligence')
    expect(result).toMatchObject({ success: true, response: { provider: 'nexus-intelligence', stopReason: 'nexus-tool-call' } })
    if (result.success) {
      expect(result.response.toolCalls?.[0]?.name).toBe('spawn_agent')
      expect(result.response.toolCalls?.[0]?.input).toEqual({ system_prompt: 'You are a research agent.', task: 'subtask 4', tools: 'web_search' })
      expect(result.response.text).not.toMatch(/loop limit/)
    }
  })

  it('re-dispatches with the tool result injected into the transcript after the app runs the call', async () => {
    const request: AIRequest = {
      model: 'nexus-run39', systemPrompt: '', tools: TOOLS,
      messages: [
        { role: 'user', content: 'github_read_file path="package.json"' },
        { role: 'assistant', content: '', tool_calls: [{ id: 'b1', name: 'nexus_reason', input: { task: 'github_read_file path="package.json"' } }] },
        { role: 'tool', tool_call_id: 'b1', content: nexusResult(CALL_SEGMENT) },
        { role: 'assistant', content: '', tool_calls: [{ id: 'c1', name: 'github_read_file', input: { path: 'package.json' } }] },
        { role: 'tool', tool_call_id: 'c1', content: '{"name":"forgeclaw"}' },
      ],
    }
    const result = await sendViaRouter(request, '', 'nexus-intelligence')
    expect(result).toMatchObject({ success: true, response: { stopReason: 'deterministic-nexus-reasoning' } })
    if (result.success) {
      expect(result.response.toolCalls?.[0]?.name).toBe('nexus_reason')
      expect(result.response.toolCalls?.[0]?.input.context).toBe('<|route:tool|><|call|>{"name":"github_read_file","arguments":{"path":"package.json"}}<|/call|><|result:ok|>{"name":"forgeclaw"}<|/result|>')
    }
  })

  it('returns the answer text when a continuation segment answers', async () => {
    const request: AIRequest = {
      model: 'nexus-run39', systemPrompt: '', tools: TOOLS,
      messages: [
        { role: 'user', content: 'github_read_file path="package.json"' },
        { role: 'assistant', content: '', tool_calls: [{ id: 'b2', name: 'nexus_reason', input: { task: 'github_read_file path="package.json"' } }] },
        { role: 'tool', tool_call_id: 'b2', content: nexusResult(ANSWER_SEGMENT, 'nexus-2') },
      ],
    }
    const result = await sendViaRouter(request, '', 'nexus-intelligence')
    // 2026-12-07: a first text segment (no tool call yet this turn) is written by Qwen, never shown raw.
    expect(result).toMatchObject({ success: true, response: { provider: 'nexus-intelligence' } })
    if (result.success) expect(result.response.toolCalls?.[0]?.name).toBe('qwen_reason')
  })

  // 2026-12-07 (run 47923672817: trimmed prompt, completion_tokens=0 -> nexus-result-extract): an empty or failed FIRST
  // segment is a defer under "Qwen answers, Nexus learns". Qwen gets the turn; no error is surfaced.
  it('hands an empty first segment to Qwen instead of failing the turn', async () => {
    const request: AIRequest = {
      model: 'nexus-run39', systemPrompt: '', tools: [...TOOLS, { name: 'qwen_reason', description: 'q', parameters: {} }],
      messages: [
        { role: 'user', content: 'hello' },
        { role: 'assistant', content: '', tool_calls: [{ id: 'b1', name: 'nexus_reason', input: { task: 'hello' } }] },
        { role: 'tool', tool_call_id: 'b1', content: '[TOOL ERROR] nexus-result-extract: run #4 completed without a non-empty result.' },
      ],
    }
    const result = await sendViaRouter(request, '', 'nexus-intelligence')
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.response.stopReason).toBe(NEXUS_QWEN_ANSWER_STOP_REASON)
    expect(result.response.toolCalls?.[0]?.name).toBe('qwen_reason')
    expect(String((result.response.toolCalls?.[0]?.input as { task?: string }).task)).toMatch(/^hello/)
  })

  it('a failed first dispatch also goes to Qwen, and Qwen\'s answer then ends the turn (no second handoff)', async () => {
    const base: AIRequest['messages'] = [
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: '', tool_calls: [{ id: 'b1', name: 'nexus_reason', input: { task: 'hello' } }] },
      { role: 'tool', tool_call_id: 'b1', content: '[TOOL ERROR] nexus-dispatch failed: GitHub 404' },
    ]
    const handoff = await sendViaRouter({ model: 'nexus-run39', systemPrompt: '', tools: TOOLS, messages: base }, '', 'nexus-intelligence')
    expect(handoff.success && handoff.response.toolCalls?.[0]?.name).toBe('qwen_reason')
    const answered = await sendViaRouter({ model: 'nexus-run39', systemPrompt: '', tools: TOOLS, messages: [...base,
      { role: 'assistant', content: '', tool_calls: [{ id: 'q1', name: 'qwen_reason', input: { task: 'hello' } }] },
      { role: 'tool', tool_call_id: 'q1', content: '✓ Qwen/Qwen3-8B completed as qwen-1; checkpoint=qwen3-8b\n\nHi there.' },
    ] }, '', 'nexus-intelligence')
    expect(answered).toMatchObject({ success: true, response: { stopReason: 'nexus-qwen-answer-complete', text: 'Hi there.' } })
  })

  it('a failed segment after Nexus\'s own tool calls goes to Qwen, with the tool result (owner, 2026-12-14)', async () => {
    const result = await sendViaRouter({ model: 'nexus-run39', systemPrompt: '', tools: TOOLS, messages: [
      { role: 'user', content: 'read package.json' },
      { role: 'assistant', content: '', tool_calls: [{ id: 'b1', name: 'nexus_reason', input: { task: 'read package.json' } }] },
      { role: 'tool', tool_call_id: 'b1', content: nexusResult(CALL_SEGMENT) },
      { role: 'assistant', content: '', tool_calls: [{ id: 'c1', name: 'github_read_file', input: { path: 'package.json' } }] },
      { role: 'tool', tool_call_id: 'c1', content: '{"name":"forgeclaw"}' },
      { role: 'assistant', content: '', tool_calls: [{ id: 'b2', name: 'nexus_reason', input: {} }] },
      { role: 'tool', tool_call_id: 'b2', content: '[TOOL ERROR] nexus-dispatch failed: GitHub 404' },
    ] }, '', 'nexus-intelligence')
    expect(result).toMatchObject({ success: true, response: { stopReason: NEXUS_QWEN_ANSWER_STOP_REASON } })
    if (result.success) {
      expect(result.response.toolCalls?.[0]?.name).toBe('qwen_reason')
      expect(JSON.stringify(result.response.toolCalls?.[0]?.input)).toContain('forgeclaw')
    }
  })

  it('dispatches when the offered tools are the ones the app offers the Nexus provider', async () => {
    // The seam that broke in production: App.tsx offers the Nexus provider its tools via
    // nexusDispatchToolNames, and the router dispatches only if nexus_reason is among them.
    // Building the request's tools from that same offering pins the two sides together.
    const offered = FORGE_TOOLS.filter(t => nexusDispatchToolNames('nexus-intelligence').includes(t.name))
    expect(offered.map(t => t.name)).toEqual(['nexus_reason'])
    const request: AIRequest = { model: 'nexus-run39', systemPrompt: '', messages: [{ role: 'user', content: 'hello' }], tools: offered }
    const result = await sendViaRouter(request, '', 'nexus-intelligence')
    expect(result).toMatchObject({ success: true, response: { provider: 'nexus-intelligence', stopReason: 'deterministic-nexus-reasoning' } })
    if (result.success) expect(result.response.toolCalls?.[0]?.name).toBe('nexus_reason')
  })

  describe('attached photo analysis', () => {
    const photo = 'data:image/png;base64,aGVsbG8='
    const imageTools = [
      ...TOOLS,
      { name: 'analyze_image', description: 'Analyze attached image', parameters: {} },
    ]

    it('sends a Nexus photo turn to the vision workflow instead of the text-only checkpoint', async () => {
      const request: AIRequest = {
        model: 'nexus-run39', systemPrompt: '', tools: imageTools,
        messages: [{ role: 'user', content: 'What is in this photo? Please give me feedback.', image_url: photo }],
      }
      const result = await sendViaRouter(request, '', 'nexus-intelligence')
      expect(result).toMatchObject({ success: true, response: { provider: 'nexus-intelligence', stopReason: 'deterministic-image-analysis' } })
      if (result.success) {
        expect(result.response.toolCalls?.[0]).toMatchObject({ name: 'analyze_image', input: { image_url: 'attached', prompt: 'What is in this photo? Please give me feedback.' } })
        expect(result.response.toolCalls?.some(call => call.name === 'nexus_reason')).toBe(false)
      }
    })

    it('returns the actual vision result directly and never asks Nexus to rewrite it', async () => {
      const request: AIRequest = {
        model: 'nexus-run39', systemPrompt: '', tools: imageTools,
        messages: [
          { role: 'user', content: 'What is in this photo?', image_url: photo },
          { role: 'assistant', content: '', tool_calls: [{ id: 'vision-1', name: 'analyze_image', input: { image_url: 'attached' } }] },
          { role: 'tool', tool_call_id: 'vision-1', content: '✓ Image analysis by Qwen2-VL-2B (GitHub Actions, CPU) · run https://github.com/run/1\nA red bicycle leaning against a brick wall.' },
        ],
      }
      const result = await sendViaRouter(request, '', 'nexus-intelligence')
      expect(result).toMatchObject({ success: true, response: { provider: 'nexus-intelligence', model: 'Qwen2-VL-2B (GitHub Actions, CPU)', stopReason: 'nexus-image-analysis-complete' } })
      if (result.success) {
        expect(result.response.text).toContain('A red bicycle leaning against a brick wall.')
        expect(result.response.text).toContain('text-only Nexus checkpoint was not asked to interpret the image')
        expect(result.response.toolCalls ?? []).toHaveLength(0)
      }
    })

    it('surfaces vision-workflow failures instead of falling back to a Nexus guess', async () => {
      const request: AIRequest = {
        model: 'nexus-run39', systemPrompt: '', tools: imageTools,
        messages: [
          { role: 'user', content: 'Describe this picture', image_url: photo },
          { role: 'assistant', content: '', tool_calls: [{ id: 'vision-1', name: 'analyze_image', input: { image_url: 'attached' } }] },
          { role: 'tool', tool_call_id: 'vision-1', content: '[TOOL ERROR] image analysis run failed' },
        ],
      }
      const result = await sendViaRouter(request, '', 'nexus-intelligence')
      expect(result.success).toBe(false)
      if (!result.success) expect(result.error.message).toContain('picture could not be analyzed')
    })
  })

  it('sends an image request straight to the Nexus image generator, not through the language model', async () => {
    // Owner order 2026-12-06: "it should go straight to the Nexus image generator, which is Flux Klein". The 2026-11-11
    // behaviour (Nexus decides first) sent "make me an image of smart dust" to the Run 38 checkpoint, which answered with a
    // garbled github_read_file call; the picture came only a whole Nexus run later, from the image guarantee. The call is
    // router-issued and says so: the guaranteed id prefix and stopReason, never the model's.
    const request: AIRequest = { model: 'nexus-run39', systemPrompt: '', messages: [{ role: 'user', content: 'generate an image of a lighthouse' }], tools: TOOLS }
    const result = await sendViaRouter(request, '', 'nexus-intelligence')
    expect(result).toMatchObject({ success: true, response: { provider: 'nexus-intelligence', stopReason: 'deterministic-nexus-image-generator' } })
    if (result.success) {
      const call = result.response.toolCalls?.[0]
      expect(result.response.toolCalls).toHaveLength(1)
      expect(call?.name).toBe('generate_image')
      expect(call?.id.startsWith('direct-image-guaranteed-')).toBe(true)
      expect(call?.input).toMatchObject({ prompt: 'generate an image of a lighthouse', width: 512, height: 512 })
      expect(isRouterIssued(result.response.stopReason)).toBe(true)
    }
  })

  it('with the search tool offered, a Nexus image request looks up its subject before drawing, still without the language model', async () => {
    const request: AIRequest = { model: 'nexus-run39', systemPrompt: '', messages: [{ role: 'user', content: 'make me an image of smart dust high tech' }], tools: [...TOOLS, { name: 'web_search', description: 'search', parameters: {} }] }
    const result = await sendViaRouter(request, '', 'nexus-intelligence')
    expect(result.success && result.response.toolCalls?.map(c => c.name)).toEqual(['web_search'])
  })

  it('executes a generate_image segment through the nexus-tool-call route', async () => {
    const segment = '<|route:tool|><|call|>{"name":"generate_image","arguments":{"prompt":"a lighthouse at dusk"}}<|/call|>'
    const request: AIRequest = {
      model: 'nexus-run39', systemPrompt: '', tools: TOOLS,
      messages: [
        { role: 'user', content: 'generate an image of a lighthouse' },
        { role: 'assistant', content: '', tool_calls: [{ id: 'b1', name: 'nexus_reason', input: { task: 'generate an image of a lighthouse' } }] },
        { role: 'tool', tool_call_id: 'b1', content: nexusResult(segment) },
      ],
    }
    const result = await sendViaRouter(request, '', 'nexus-intelligence')
    expect(result).toMatchObject({ success: true, response: { provider: 'nexus-intelligence', stopReason: 'nexus-tool-call' } })
    if (result.success) {
      expect(result.response.toolCalls?.[0]?.name).toBe('generate_image')
      // The chat attaches the picture only for ids with this prefix (App.tsx), so the model-issued call needs it too.
      expect(result.response.toolCalls?.[0]?.id.startsWith('direct-image-')).toBe(true)
      expect(result.response.toolCalls?.[0]?.input).toEqual({ prompt: 'a lighthouse at dusk' })
    }
  })

  // THE IMAGE GUARANTEE (owner, 2026-11-11: "Need to make sure it actually calls on the Nexus Intelligence LLM image
  // generator we made it"). Live defect the same day, 10:15 CST: an image request under Nexus came back as a fragment of
  // trading grammar and no image, because the checkpoint's segment did not call generate_image.
  describe('the image guarantee', () => {
    const ask = 'generate an image of a lighthouse'
    const afterNexus = (segment: string): AIRequest => ({
      model: 'nexus-run39', systemPrompt: '', tools: TOOLS,
      messages: [
        { role: 'user', content: ask },
        { role: 'assistant', content: '', tool_calls: [{ id: 'b1', name: 'nexus_reason', input: { task: ask } }] },
        { role: 'tool', tool_call_id: 'b1', content: nexusResult(segment) },
      ],
    })

    it('calls the generator when the Nexus segment answers in text instead', async () => {
      const result = await sendViaRouter(afterNexus('<|ev:verified|><|answer|>Verdict: CON rate style with a str finished: CONFIRMED.<|/answer|><|end|>'), '', 'nexus-intelligence')
      expect(result).toMatchObject({ success: true, response: { provider: 'nexus-intelligence', stopReason: 'deterministic-nexus-image-generator' } })
      if (result.success) {
        expect(result.response.toolCalls).toHaveLength(1)
        expect(result.response.toolCalls?.[0]?.name).toBe('generate_image')
        expect(String(result.response.toolCalls?.[0]?.input.prompt)).toMatch(/lighthouse/)
        expect(result.response.toolCalls?.[0]?.id.startsWith('direct-image-guaranteed-')).toBe(true)
        expect(isRouterIssued(result.response.stopReason)).toBe(true)
      }
    })

    it('calls the generator when the Nexus segment calls some other tool', async () => {
      const result = await sendViaRouter(afterNexus(CALL_SEGMENT), '', 'nexus-intelligence')
      expect(result).toMatchObject({ success: true, response: { stopReason: 'deterministic-nexus-image-generator' } })
      if (result.success) expect(result.response.toolCalls?.[0]?.name).toBe('generate_image')
    })

    it('ends the turn naming the generator and who called it, without re-dispatching Nexus', async () => {
      const request = afterNexus(ANSWER_SEGMENT)
      request.messages.push(
        { role: 'assistant', content: '', tool_calls: [{ id: 'direct-image-guaranteed-1', name: 'generate_image', input: { prompt: 'a lighthouse' } }] },
        { role: 'tool', tool_call_id: 'direct-image-guaranteed-1', content: 'Image generated with Stable Diffusion v1.5.' },
      )
      const result = await sendViaRouter(request, '', 'nexus-intelligence')
      expect(result).toMatchObject({ success: true, response: { provider: 'nexus-intelligence', stopReason: 'nexus-image-generator-complete' } })
      if (result.success) {
        expect(result.response.toolCalls ?? []).toHaveLength(0)
        expect(result.response.text).toMatch(/Nexus Intelligence's image generator/)
        expect(result.response.text).toMatch(/language model did not issue the call/)
      }
    })

    it('never attributes a model-issued image call to the router', async () => {
      const segment = '<|route:tool|><|call|>{"name":"generate_image","arguments":{"prompt":"a lighthouse at dusk"}}<|/call|>'
      const first = await sendViaRouter(afterNexus(segment), '', 'nexus-intelligence')
      expect(first).toMatchObject({ success: true, response: { stopReason: 'nexus-tool-call' } })
      if (!first.success) return
      const callId = first.response.toolCalls?.[0]?.id ?? ''
      expect(callId.startsWith('direct-image-nexus-')).toBe(true)
      const request = afterNexus(segment)
      request.messages.push(
        { role: 'assistant', content: '', tool_calls: [{ id: callId, name: 'generate_image', input: { prompt: 'a lighthouse at dusk' } }] },
        { role: 'tool', tool_call_id: callId, content: 'Image generated with Stable Diffusion v1.5.' },
      )
      const result = await sendViaRouter(request, '', 'nexus-intelligence')
      if (result.success) {
        expect(result.response.stopReason).not.toBe('nexus-image-generator-complete')
        expect(result.response.text ?? '').not.toMatch(/did not issue the call/)
      }
    })

    it('reports a failed generator call as a failure, not as a picture', async () => {
      const request = afterNexus(ANSWER_SEGMENT)
      request.messages.push(
        { role: 'assistant', content: '', tool_calls: [{ id: 'direct-image-guaranteed-1', name: 'generate_image', input: { prompt: 'a lighthouse' } }] },
        { role: 'tool', tool_call_id: 'direct-image-guaranteed-1', content: '[TOOL ERROR] No GitHub token configured.' },
      )
      const result = await sendViaRouter(request, '', 'nexus-intelligence')
      expect(result.success).toBe(false)
      if (!result.success) expect(result.error.message).toMatch(/No GitHub token configured/)
    })

    it('leaves a non-image Nexus turn alone', async () => {
      const request: AIRequest = {
        model: 'nexus-run39', systemPrompt: '', tools: TOOLS,
        messages: [
          { role: 'user', content: 'what is the package name?' },
          { role: 'assistant', content: '', tool_calls: [{ id: 'b1', name: 'nexus_reason', input: { task: 'what is the package name?' } }] },
          { role: 'tool', tool_call_id: 'b1', content: nexusResult(ANSWER_SEGMENT) },
        ],
      }
      const result = await sendViaRouter(request, '', 'nexus-intelligence')
      // Not an image turn: no image guarantee; the first text segment goes to Qwen (2026-12-07).
      expect(result.success && result.response.toolCalls?.[0]?.name).toBe('qwen_reason')
    })
  })

  it('other providers still get the direct image dispatch', async () => {
    const request: AIRequest = { model: 'qwen3-8b', systemPrompt: '', messages: [{ role: 'user', content: 'generate an image of a lighthouse' }], tools: [] }
    const result = await sendViaRouter(request, '', 'qwen')
    expect(result).toMatchObject({ success: true, response: { provider: 'qwen', stopReason: 'direct-image-intent' } })
    if (result.success) expect(result.response.toolCalls?.[0]?.name).toBe('generate_image')
  })

  it('hands the turn to Qwen when the nexus_reason tool is unavailable at turn start', async () => {
    // 2026-12-07: this used to end the turn with nexus-not-dispatched. Under "Qwen answers,
    // Nexus learns" a turn Nexus cannot even start is Qwen's, like an empty first segment.
    const request: AIRequest = { model: 'nexus-run39', systemPrompt: '', messages: [{ role: 'user', content: 'hello' }], tools: [] }
    const result = await sendViaRouter(request, '', 'nexus-intelligence')
    expect(result).toMatchObject({ success: true, response: { stopReason: NEXUS_QWEN_ANSWER_STOP_REASON } })
    if (result.success) expect(result.response.toolCalls?.[0]?.name).toBe('qwen_reason')
  })

  it('resumes Nexus when a tools-withheld step follows completed tool work (the Bible-image turn)', async () => {
    // Owner's live turn 2026-12-07 23:52 CST: "Make one how they're described in the Bible" died with
    // nexus-not-dispatched after a web_search step, because the send loop's synthesis step withholds
    // every tool (App.tsx noMoreTools). The search completed under the app's search-then-render
    // choreography before Nexus was ever dispatched — but a completed call in the turn makes it a
    // mid-turn continuation under buildNexusTranscript's count, so Nexus resumes with the research
    // in its transcript and makes the image call itself, instead of the turn dying.
    const request: AIRequest = {
      model: 'nexus-run39', systemPrompt: '', tools: undefined,
      messages: [
        { role: 'user', content: "Make one how they're described in the Bible" },
        { role: 'assistant', content: '', tool_calls: [{ id: 'w1', name: 'web_search', input: { query: 'biblical seraphim description' } }] },
        { role: 'tool', tool_call_id: 'w1', content: 'Seraphim are described with six wings.' },
      ],
    }
    const result = await sendViaRouter(request, '', 'nexus-intelligence')
    expect(result).toMatchObject({ success: true, response: { stopReason: 'deterministic-nexus-reasoning' } })
    if (result.success) expect(result.response.toolCalls?.[0]?.name).toBe('nexus_reason')
  })

  it('still dispatches Nexus mid-turn when the app withholds tools for a synthesis step', async () => {
    // Nexus already worked this turn (a call segment ran github_read_file); the synthesis step
    // withholds tools, but nexus_reason is the provider's voice, not a budgeted tool — the turn
    // continues as a Nexus dispatch instead of dying with nexus-not-dispatched.
    const request: AIRequest = {
      model: 'nexus-run39', systemPrompt: '', tools: undefined,
      messages: [
        { role: 'user', content: 'what is the package name?' },
        { role: 'assistant', content: '', tool_calls: [{ id: 'b1', name: 'nexus_reason', input: { task: 'what is the package name?' } }] },
        { role: 'tool', tool_call_id: 'b1', content: nexusResult(CALL_SEGMENT) },
        { role: 'assistant', content: '', tool_calls: [{ id: 'f1', name: 'github_read_file', input: { path: 'package.json' } }] },
        { role: 'tool', tool_call_id: 'f1', content: '{ "name": "forgeclaw" }' },
      ],
    }
    const result = await sendViaRouter(request, '', 'nexus-intelligence')
    expect(result).toMatchObject({ success: true, response: { stopReason: 'deterministic-nexus-reasoning' } })
    if (result.success) expect(result.response.toolCalls?.[0]?.name).toBe('nexus_reason')
  })

  it('a looping Nexus answer after its own tool call is never shown: Qwen answers (owner, 2026-12-14)', async () => {
    // Before 2026-12-14 this answer was shown as Nexus's own with the loop cut out; Qwen now writes every answer.
    const looped = '<|ev:verified|><|answer|>the market is closed today the market is closed today the market is closed today the market is closed today<|/answer|><|end|>'
    const request: AIRequest = {
      model: 'nexus-run39', systemPrompt: '', tools: TOOLS,
      messages: [
        // After a tool call, Nexus's own answer is shown (a first text segment goes to Qwen since 2026-12-07).
        { role: 'user', content: 'what is the package name?' },
        { role: 'assistant', content: '', tool_calls: [{ id: 'b1', name: 'nexus_reason', input: { task: 'what is the package name?' } }] },
        { role: 'tool', tool_call_id: 'b1', content: nexusResult(CALL_SEGMENT) },
        { role: 'assistant', content: '', tool_calls: [{ id: 'c1', name: 'github_read_file', input: { path: 'package.json' } }] },
        { role: 'tool', tool_call_id: 'c1', content: '{"name":"forgeclaw"}' },
        { role: 'assistant', content: '', tool_calls: [{ id: 'b2', name: 'nexus_reason', input: {} }] },
        { role: 'tool', tool_call_id: 'b2', content: nexusResult(looped, 'nexus-2') },
      ],
    }
    const result = await sendViaRouter(request, '', 'nexus-intelligence')
    expect(result).toMatchObject({ success: true, response: { stopReason: NEXUS_QWEN_ANSWER_STOP_REASON, text: '' } })
    if (result.success) expect(result.response.toolCalls?.[0]?.name).toBe('qwen_reason')
  })

  it('names the un-run call at the loop cap instead of showing its JSON', async () => {
    const capSegment = '<|route:tool|><|call|>{"name":"funds_propose","arguments":{"market":"KXBTC-26JAN01","max_stake":0.57}}<|/call|>'
    const messages: AIRequest['messages'] = [{ role: 'user', content: 'propose a trade' }]
    for (const n of [1, 2, 3, 4, 5, 6]) {
      messages.push(
        { role: 'assistant', content: '', tool_calls: [{ id: `b${n}`, name: 'nexus_reason', input: { task: 'propose a trade' } }] },
        { role: 'tool', tool_call_id: `b${n}`, content: nexusResult(CALL_SEGMENT, `nexus-${n}`) },
        { role: 'assistant', content: '', tool_calls: [{ id: `c${n}`, name: 'github_read_file', input: { path: 'package.json' } }] },
        { role: 'tool', tool_call_id: `c${n}`, content: '{"name":"forgeclaw"}' },
      )
    }
    messages.push(
      { role: 'assistant', content: '', tool_calls: [{ id: 'b7', name: 'nexus_reason', input: { task: 'propose a trade' } }] },
      { role: 'tool', tool_call_id: 'b7', content: nexusResult(capSegment, 'nexus-7') },
    )
    const result = await sendViaRouter({ model: 'nexus-run39', systemPrompt: '', tools: TOOLS, messages }, '', 'nexus-intelligence')
    expect(result).toMatchObject({ success: true, response: { stopReason: 'nexus-call-cap' } })
    if (result.success) {
      expect(result.response.text).toContain('a call to `funds_propose` that was not run')
      expect(result.response.text).not.toContain('arguments')
      expect(result.response.text).not.toContain('max_stake')
    }
  })
})

// Owner ruling 2026-12-06, "Qwen answers, Nexus learns" (seat.json direct_answers 'qwen'). The live turn that prompted it:
// nexus-1796536244077-o7xk3q answered "What's your theory on life" with a subword loop, shown to the owner verbatim.
describe('Nexus text answers are written by Qwen while the seat says so', () => {
  const LOOP = '<|route:direct|><|ev:not_verified|><|answer|>Agentelligentelow as a more systems own evidence. intelligentelligentelligentelligent property.<|/answer|><|end|>'
  const turn = (segment: string, extra: AIRequest['messages'] = []): AIRequest => ({
    model: 'nexus-run38', systemPrompt: '', tools: TOOLS,
    messages: [
      { role: 'user', content: 'Give me a crazy theory on Intelligence' },
      { role: 'assistant', content: 'Intelligence is an emergent property of complex information processing.' },
      { role: 'user', content: "What's your theory on life" },
      { role: 'assistant', content: '', tool_calls: [{ id: 'n1', name: 'nexus_reason', input: { task: "What's your theory on life" } }] },
      { role: 'tool', tool_call_id: 'n1', content: nexusResult(segment) },
      ...extra,
    ],
  })

  it('the seated manifest hands text answers to Qwen (the ruling, as served)', () => {
    expect(NEXUS_DIRECT_ANSWERS).toBe('qwen')
  })

  it('a first segment that answers in text dispatches Qwen with the question, never the segment', async () => {
    for (const segment of [LOOP, '<|route:defer|><|ev:blocked|><|answer|>Not mine to answer.<|/answer|><|end|>']) {
      const result = await sendViaRouter(turn(segment), '', 'nexus-intelligence')
      expect(result).toMatchObject({ success: true, response: { provider: 'nexus-intelligence', stopReason: NEXUS_QWEN_ANSWER_STOP_REASON } })
      if (!result.success) continue
      const call = result.response.toolCalls?.[0]
      expect(call?.name).toBe('qwen_reason')
      expect(String(call?.input.task)).toMatch(/^What's your theory on life\n\nToday's date is /)
      const context = String(call?.input.context ?? '')
      expect(context).toContain('emergent property of complex information processing')  // the real conversation rides
      expect(context).not.toContain('intelligentelligent')                               // the checkpoint's segment does not
      expect(context).not.toContain('nexus_reason')
      expect(result.response.text).toBe('')
      expect(isRouterIssued(result.response.stopReason)).toBe(true)
      expect(isModelChosen(result.response.stopReason)).toBe(false)
    }
  })

  it("Qwen's answer ends the turn, labelled as Qwen's, and the loop is never shown", async () => {
    const result = await sendViaRouter(turn(LOOP, [
      { role: 'assistant', content: '', tool_calls: [{ id: 'q1', name: 'qwen_reason', input: { task: "What's your theory on life" } }] },
      { role: 'tool', tool_call_id: 'q1', content: '✓ Qwen/Qwen3-8B completed as qwen-1; checkpoint=qwen3-8b\n\nLife is matter that learned to keep a record of itself.' },
    ]), '', 'nexus-intelligence')
    expect(result).toMatchObject({ success: true, response: { provider: 'nexus-intelligence', stopReason: 'nexus-qwen-answer-complete' } })
    if (!result.success) return
    expect(result.response.text).toBe('Life is matter that learned to keep a record of itself.')
    expect(result.response.text).not.toContain('intelligentelligent')
    expect(result.response.model).toMatch(/^Qwen\/Qwen3-8B Actions/)
    expect(NEXUS_QWEN_ANSWER_NOTE).toContain('Qwen3-8B wrote this answer')
  })

  it('a failed Qwen run ends the turn as an error, not with the checkpoint text', async () => {
    const result = await sendViaRouter(turn(LOOP, [
      { role: 'assistant', content: '', tool_calls: [{ id: 'q2', name: 'qwen_reason', input: { task: "What's your theory on life" } }] },
      { role: 'tool', tool_call_id: 'q2', content: '[TOOL ERROR] qwen_reason: workflow run failed (timeout)' },
    ]), '', 'nexus-intelligence')
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.message).toContain('workflow run failed')
      expect(result.error.message).not.toContain('intelligentelligent')
    }
  })

  it('tool decisions stay with Nexus; the answer after its own tool calls is Qwen\'s (owner, 2026-12-14)', async () => {
    const call = await sendViaRouter(turn(CALL_SEGMENT), '', 'nexus-intelligence')
    expect(call).toMatchObject({ success: true, response: { stopReason: 'nexus-tool-call' } })
    const afterTool = await sendViaRouter({
      model: 'nexus-run38', systemPrompt: '', tools: TOOLS,
      messages: [
        { role: 'user', content: 'github_read_file path="package.json"' },
        { role: 'assistant', content: '', tool_calls: [{ id: 'b1', name: 'nexus_reason', input: {} }] },
        { role: 'tool', tool_call_id: 'b1', content: nexusResult(CALL_SEGMENT) },
        { role: 'assistant', content: '', tool_calls: [{ id: 'c1', name: 'github_read_file', input: { path: 'package.json' } }] },
        { role: 'tool', tool_call_id: 'c1', content: '{"name":"forgeclaw"}' },
        { role: 'assistant', content: '', tool_calls: [{ id: 'b2', name: 'nexus_reason', input: {} }] },
        { role: 'tool', tool_call_id: 'b2', content: nexusResult('<|route:direct|><|ev:verified|><|answer|>The package is named forgeclaw.<|/answer|><|end|>', 'nexus-2') },
      ],
    }, '', 'nexus-intelligence')
    expect(afterTool).toMatchObject({ success: true, response: { stopReason: NEXUS_QWEN_ANSWER_STOP_REASON } })
    if (afterTool.success) {
      expect(afterTool.response.toolCalls?.[0]?.name).toBe('qwen_reason')
      // Qwen reads the verified tool result Nexus fetched, not Nexus's segments.
      const input = JSON.stringify(afterTool.response.toolCalls?.[0]?.input)
      expect(input).toContain('github_read_file result')
      expect(input).not.toContain('The package is named forgeclaw.')
    }
  })

  it("owner's live turn 2026-12-14: Nexus searched, then wrote 6 tokens (\"Age\"); Qwen writes the answer from the search", async () => {
    const ASK = 'Give me a declassified CIA document that you find most interesting. What and why, elaborate'
    const SEARCH_CALL = '<|route:tool|><|call|>{"name":"web_search","arguments":{"query":"declassified CIA document"}}<|/call|>'
    const messages: AIRequest['messages'] = [
      { role: 'user', content: ASK },
      { role: 'assistant', content: '', tool_calls: [{ id: 'b1', name: 'nexus_reason', input: {} }] },
      { role: 'tool', tool_call_id: 'b1', content: nexusResult(SEARCH_CALL) },
      { role: 'assistant', content: '', tool_calls: [{ id: 's1', name: 'web_search', input: { query: 'declassified CIA document' } }] },
      { role: 'tool', tool_call_id: 's1', content: '1. Project MKUltra (CIA reading room) ...' },
      { role: 'assistant', content: '', tool_calls: [{ id: 'b2', name: 'nexus_reason', input: {} }] },
      { role: 'tool', tool_call_id: 'b2', content: nexusResult('<|route:direct|><|answer|>Age<|/answer|><|end|>', 'nexus-2') },
    ]
    const tools = [...TOOLS, { name: 'web_search', description: 'search', parameters: {} }]
    const handoff = await sendViaRouter({ model: 'nexus-run39', systemPrompt: '', tools, messages }, '', 'nexus-intelligence')
    expect(handoff).toMatchObject({ success: true, response: { stopReason: NEXUS_QWEN_ANSWER_STOP_REASON, text: '' } })
    if (!handoff.success) return
    expect(handoff.response.toolCalls?.[0]?.name).toBe('qwen_reason')
    expect(JSON.stringify(handoff.response.toolCalls?.[0]?.input)).toContain('Project MKUltra')
    const answered = await sendViaRouter({ model: 'nexus-run39', systemPrompt: '', tools, messages: [...messages,
      { role: 'assistant', content: '', tool_calls: [{ id: 'q1', name: 'qwen_reason', input: {} }] },
      { role: 'tool', tool_call_id: 'q1', content: '✓ Qwen/Qwen3-8B completed as qwen-1; checkpoint=qwen3-8b\n\nThe MKUltra files stand out because ...' },
    ] }, '', 'nexus-intelligence')
    expect(answered).toMatchObject({ success: true, response: { stopReason: 'nexus-qwen-answer-complete', text: 'The MKUltra files stand out because ...' } })
  })

  it("Qwen's answer reaches later Nexus prompts as conversation, without the note", () => {
    const prompt = buildNexusPrompt([{ role: 'assistant', content: `Life is a record.\n\n${NEXUS_QWEN_ANSWER_NOTE}\n\n— ForgeClaw` }], 'and death?')
    expect(prompt).toBe('Life is a record.\nand death?')
  })
})

// Owner's live turn 2026-12-13 ("Good morning tell me the interesting fact of the day", nexus-1797187174001-p5imfo):
// the first segment called web_search with a subword-loop query, DuckDuckGo found nothing (ddg-1797187225446-n5lhsn),
// and the second segment's garbage was shown under STATUS: BLOCKED.
describe('a Nexus tool call that cannot carry the answer goes to Qwen', () => {
  const ASK = 'Good morning tell me the interesting fact of the day like in advancing technology'
  const LOOP_CALL = '<|route:tool|><|call|>{"name":"web_search","arguments":{"query":"tay likevancing factvationvationvationvationvationvation."}}<|/call|>'
  const GARBAGE = '<|route:direct|><|answer|>Not tokenhe]: file: the owner\'satehe]: the smallest state first<|/answer|><|end|>'
  const SEARCH_TOOLS = [...TOOLS, { name: 'web_search', description: 'search', parameters: {} }]

  it('a first call whose arguments are a decoder loop is never run: Qwen answers instead', async () => {
    const result = await sendViaRouter({
      model: 'nexus-run39', systemPrompt: '', tools: SEARCH_TOOLS,
      messages: [
        { role: 'user', content: ASK },
        { role: 'assistant', content: '', tool_calls: [{ id: 'n1', name: 'nexus_reason', input: { task: ASK } }] },
        { role: 'tool', tool_call_id: 'n1', content: nexusResult(LOOP_CALL) },
      ],
    }, '', 'nexus-intelligence')
    expect(result).toMatchObject({ success: true, response: { stopReason: NEXUS_QWEN_ANSWER_STOP_REASON } })
    if (!result.success) return
    expect(result.response.toolCalls?.map(c => c.name)).toEqual(['qwen_reason'])
    expect(String(result.response.toolCalls?.[0].input.task)).toContain(ASK)
    expect(JSON.stringify(result.response.toolCalls?.[0].input)).not.toContain('vationvation')
  })

  it('a well-formed first call still runs', async () => {
    const result = await sendViaRouter({
      model: 'nexus-run39', systemPrompt: '', tools: SEARCH_TOOLS,
      messages: [
        { role: 'user', content: ASK },
        { role: 'assistant', content: '', tool_calls: [{ id: 'n1', name: 'nexus_reason', input: { task: ASK } }] },
        { role: 'tool', tool_call_id: 'n1', content: nexusResult('<|route:tool|><|call|>{"name":"web_search","arguments":{"query":"technology news today"}}<|/call|>') },
      ],
    }, '', 'nexus-intelligence')
    expect(result).toMatchObject({ success: true, response: { stopReason: 'nexus-tool-call' } })
    if (result.success) expect(result.response.toolCalls?.[0]).toMatchObject({ name: 'web_search', input: { query: 'technology news today' } })
  })

  it('text after tool calls that all failed is not shown: Qwen answers, without the failed result', async () => {
    const result = await sendViaRouter({
      model: 'nexus-run39', systemPrompt: '', tools: SEARCH_TOOLS,
      messages: [
        { role: 'user', content: ASK },
        { role: 'assistant', content: '', tool_calls: [{ id: 'n1', name: 'nexus_reason', input: { task: ASK } }] },
        { role: 'tool', tool_call_id: 'n1', content: nexusResult('<|route:tool|><|call|>{"name":"web_search","arguments":{"query":"technology fact"}}<|/call|>') },
        { role: 'assistant', content: '', tool_calls: [{ id: 's1', name: 'web_search', input: { query: 'technology fact' } }] },
        { role: 'tool', tool_call_id: 's1', content: '[TOOL ERROR] web_search: DDGSException: No results found.' },
        { role: 'assistant', content: '', tool_calls: [{ id: 'n2', name: 'nexus_reason', input: { task: ASK } }] },
        { role: 'tool', tool_call_id: 'n2', content: nexusResult(GARBAGE, 'nexus-2') },
      ],
    }, '', 'nexus-intelligence')
    expect(result).toMatchObject({ success: true, response: { stopReason: NEXUS_QWEN_ANSWER_STOP_REASON } })
    if (!result.success) return
    expect(result.response.text).toBe('')
    const input = JSON.stringify(result.response.toolCalls?.[0].input)
    expect(result.response.toolCalls?.[0].name).toBe('qwen_reason')
    expect(input).not.toContain('tokenhe')
    expect(input).not.toContain('DDGSException')
  })
})
