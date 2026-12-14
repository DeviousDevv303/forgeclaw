import { describe, expect, it, vi } from 'vitest'
import { detectBestProvider, getBestProvider, NEXUS_QWEN_ANSWER_STOP_REASON, providers, sendViaRouter } from './providerRouter'
import type { AIRequest } from './types'
import { buildRuntimeRequestContext } from '../codingAgentRuntime'

describe('provider router', () => {
  it('uses Qwen/Qwen3-8B (provider id qwen) as the default without probing localhost', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await expect(getBestProvider('')).resolves.toEqual({ providerId: 'qwen', model: 'qwen3-8b', level: 1 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('does not promote local inference to a hidden fallback', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })))
    await expect(detectBestProvider('')).resolves.toMatchObject({ providerId: 'local', level: 2 })
  })

  it('carries the selected UI language into the Qwen task, which never sees the system prompt', async () => {
    const base: AIRequest = { model: 'qwen3-8b', systemPrompt: 'Respond in Spanish', messages: [{ role: 'user', content: 'Explain the architecture of the repository.' }], tools: [{ name: 'qwen_reason', description: 'reason', parameters: {} }] }
    const taskFor = async (responseLanguage?: string) => {
      const result = await sendViaRouter({ ...base, responseLanguage }, '', 'corpus')
      if (!result.success) throw new Error('router failed')
      return String(result.response.toolCalls?.[0]?.input.task)
    }
    expect(await taskFor('es')).toMatch(/\n\nReply language: Respond in Spanish \(Latin American/)
    expect(await taskFor('zh')).toMatch(/Reply language: Respond in Chinese/)
    // English adds no language line; every task carries today's date (currentInfo.ts).
    for (const lang of ['en', undefined]) {
      const task = await taskFor(lang)
      expect(task).toMatch(/^Explain the architecture of the repository\.\n\nToday's date is /)
      expect(task).not.toContain('Reply language')
    }
  })

  it('bootstraps the Qwen workflow before prose for a complex request', async () => {
    const request: AIRequest = { model: 'qwen3-8b', systemPrompt: '', messages: [{ role: 'user', content: 'Investigate the repository and explain the architecture.' }], tools: [{ name: 'qwen_reason', description: 'reason', parameters: {} }] }
    const result = await sendViaRouter(request, '', 'corpus')
    expect(result).toMatchObject({ success: true, response: { provider: 'corpus', stopReason: 'deterministic-qwen-reasoning' } })
    if (result.success) expect(result.response.toolCalls?.[0]?.name).toBe('qwen_reason')
  })

  it('establishes live repository evidence before Qwen when both tools are available', async () => {
    const request: AIRequest = {
      model: 'qwen3-8b', systemPrompt: '',
      messages: [{ role: 'user', content: 'Check the repository HEAD and explain the current build.' }],
      tools: [
        { name: 'github_repo_state', description: 'read repository state', parameters: {} },
        { name: 'qwen_reason', description: 'reason', parameters: {} },
      ],
    }
    const result = await sendViaRouter(request, '', 'corpus')
    expect(result).toMatchObject({ success: true, response: { provider: 'corpus', stopReason: 'deterministic-repository-evidence' } })
    if (result.success) expect(result.response.toolCalls?.[0]?.name).toBe('github_repo_state')
  })

  it('returns a terminal error instead of invoking a secondary model after a workflow failure', async () => {
    const request: AIRequest = {
      model: 'qwen3-8b', systemPrompt: '',
      messages: [
        { role: 'user', content: 'Investigate this failure.' },
        { role: 'assistant', content: '', tool_calls: [{ id: 'call-1', name: 'qwen_reason', input: { task: 'Investigate this failure.' } }] },
        { role: 'tool', tool_call_id: 'call-1', content: '[TOOL ERROR] qwen-run-poll: GitHub read timed out' },
      ],
      tools: [{ name: 'qwen_reason', description: 'reason', parameters: {} }],
    }
    const secondary = vi.spyOn(providers.nexus, 'send')
    const result = await sendViaRouter(request, '', 'corpus')
    expect(result.success).toBe(false)
    expect(secondary).not.toHaveBeenCalled()
  })

  it('returns the verified Qwen answer and checkpoint metadata', async () => {
    const request: AIRequest = {
      model: 'qwen3-8b', systemPrompt: '',
      messages: [
        { role: 'user', content: 'Answer from the workflow.' },
        { role: 'assistant', content: '', tool_calls: [{ id: 'call-1', name: 'qwen_reason', input: { task: 'Answer from the workflow.' } }] },
        { role: 'tool', tool_call_id: 'call-1', content: '✓ Qwen/Qwen3-8B completed as run-1; checkpoint=qwen3-8b\n\nVerified answer.' },
      ],
      tools: [{ name: 'qwen_reason', description: 'reason', parameters: {} }],
    }
    const result = await sendViaRouter(request, '', 'corpus')
    // D-016: the synthesis return attributes the SELECTED provider id ('corpus' here), not a hardcoded 'qwen'.
    expect(result).toMatchObject({ success: true, response: { provider: 'corpus', text: 'Verified answer.', model: 'Qwen/Qwen3-8B Actions (qwen3-8b)' } })
  })

  it('attributes every path of one selected provider with the same provider id (D-016)', async () => {
    const tools = [{ name: 'qwen_reason', description: 'reason', parameters: {} }]
    const greeting = await sendViaRouter({ model: 'qwen3-8b', systemPrompt: '', messages: [{ role: 'user', content: 'hello' }], tools }, '', 'corpus')
    const synthesis = await sendViaRouter({
      model: 'qwen3-8b', systemPrompt: '', tools,
      messages: [
        { role: 'user', content: 'Answer from the workflow.' },
        { role: 'assistant', content: '', tool_calls: [{ id: 'call-1', name: 'qwen_reason', input: { task: 'Answer from the workflow.' } }] },
        { role: 'tool', tool_call_id: 'call-1', content: '✓ Qwen/Qwen3-8B completed as run-1; checkpoint=qwen3-8b\n\nVerified answer.' },
      ],
    }, '', 'corpus')
    if (!greeting.success || !synthesis.success) throw new Error('router failed')
    expect(greeting.response.provider).toBe('corpus')
    expect(synthesis.response.provider).toBe(greeting.response.provider)
    // And a 'qwen'-selected session keeps 'qwen' on the synthesis path too.
    const qwenSynthesis = await sendViaRouter({
      model: 'qwen3-8b', systemPrompt: '', tools,
      messages: [
        { role: 'user', content: 'Answer from the workflow.' },
        { role: 'assistant', content: '', tool_calls: [{ id: 'call-1', name: 'qwen_reason', input: { task: 'Answer from the workflow.' } }] },
        { role: 'tool', tool_call_id: 'call-1', content: '✓ Qwen/Qwen3-8B completed as run-1; checkpoint=qwen3-8b\n\nVerified answer.' },
      ],
    }, '', 'qwen')
    if (!qwenSynthesis.success) throw new Error('router failed')
    expect(qwenSynthesis.response.provider).toBe('qwen')
  })

  it('says Qwen was not dispatched, not that GitHub is unreachable, when the request carries no qwen_reason tool', async () => {
    const request: AIRequest = {
      model: 'qwen3-8b', systemPrompt: '',
      messages: [{ role: 'user', content: 'What causes rainbows to form after rain?' }],
    }
    const result = await sendViaRouter(request, '', 'qwen')
    expect(result.success).toBe(false)
    if (result.success) return
    expect(result.error.message).toMatch(/^qwen-not-dispatched:/)
    expect(result.error.message).not.toMatch(/unreachable|temporarily unavailable/i)
  })

  // App.tsx appends this envelope to every user message before routing (effectivePrompt).
  const asSentByApp = (text: string) => `${text}\n\n${buildRuntimeRequestContext({ owner: 'DeviousDevv303', repo: 'forgeclaw', taskStatus: 'idle' })}`

  it('sends a greeting to the model too, with the app runtime envelope attached', async () => {
    for (const text of ['hi', 'hola', 'gracias']) {
      const result = await sendViaRouter({
        model: 'qwen3-8b', systemPrompt: '',
        messages: [{ role: 'user', content: asSentByApp(text) }],
        tools: [{ name: 'qwen_reason', description: 'reason', parameters: {} }],
      }, '', 'qwen')
      expect(result, text).toMatchObject({ success: true, response: { stopReason: 'deterministic-qwen-reasoning' } })
      if (result.success) expect(result.response.toolCalls?.[0]?.input, text).toMatchObject({ task: expect.stringContaining(text) })
    }
  })

  it('still dispatches Qwen for a real question carrying the same envelope', async () => {
    const result = await sendViaRouter({
      model: 'qwen3-8b', systemPrompt: '',
      messages: [{ role: 'user', content: asSentByApp('What causes rainbows to form after rain?') }],
      tools: [{ name: 'qwen_reason', description: 'reason', parameters: {} }],
    }, '', 'qwen')
    expect(result).toMatchObject({ success: true, response: { stopReason: 'deterministic-qwen-reasoning' } })
  })

  // Steering-note seam (App.tsx marks injected notes with steeringNote: true): a note is
  // advice for the next step, never the turn's start and never the task. Before the fix,
  // currentTurnMessages sliced the turn at the note, so completed tool results vanished
  // (hasToolResult false — steps could re-dispatch) and the note became the task.
  describe('steering-note seam', () => {
    const note = { role: 'user' as const, content: '[Steering note — regulator] cite at least two sources', steeringNote: true }

    it('Qwen: a completed tool result still synthesizes with a steering note injected after it', async () => {
      const base: AIRequest = {
        model: 'qwen3-8b', systemPrompt: '',
        messages: [
          { role: 'user', content: 'Answer from the workflow.' },
          { role: 'assistant', content: '', tool_calls: [{ id: 'call-1', name: 'qwen_reason', input: { task: 'Answer from the workflow.' } }] },
          { role: 'tool', tool_call_id: 'call-1', content: '✓ Qwen/Qwen3-8B completed as run-1; checkpoint=qwen3-8b\n\nVerified answer.' },
        ],
        tools: [{ name: 'qwen_reason', description: 'reason', parameters: {} }],
      }
      const without = await sendViaRouter(base, '', 'corpus')
      const withNote = await sendViaRouter({ ...base, messages: [...base.messages, note] }, '', 'corpus')
      expect(withNote).toEqual(without)
      expect(withNote).toMatchObject({ success: true, response: { text: 'Verified answer.' } })
    })

    it('Qwen: the dispatched task is the user task, identical with and without a steering note', async () => {
      const base: AIRequest = {
        model: 'qwen3-8b', systemPrompt: '',
        messages: [{ role: 'user', content: 'Investigate the repository and explain the architecture.' }],
        tools: [{ name: 'qwen_reason', description: 'reason', parameters: {} }],
      }
      const without = await sendViaRouter(base, '', 'corpus')
      const withNote = await sendViaRouter({ ...base, messages: [...base.messages, note] }, '', 'corpus')
      if (!without.success || !withNote.success) throw new Error('router failed')
      const taskWithout = String(without.response.toolCalls?.[0]?.input.task)
      const taskWith = String(withNote.response.toolCalls?.[0]?.input.task)
      expect(taskWith).toBe(taskWithout)
      expect(taskWith).toContain('Investigate the repository')
      expect(taskWith).not.toContain('Steering note')
    })

    it('Nexus: a completed tool result still answers with a steering note injected after it', async () => {
      const base: AIRequest = {
        model: 'nexus-run38', systemPrompt: '',
        messages: [
          { role: 'user', content: 'What is the capital of France?' },
          { role: 'assistant', content: '', tool_calls: [{ id: 'call-1', name: 'nexus_reason', input: { task: 'What is the capital of France?' } }] },
          { role: 'tool', tool_call_id: 'call-1', content: '✓ Nexus Intelligence completed as run-9; checkpoint=nexus-run38\n\nThe capital of France is Paris.' },
        ],
        tools: [{ name: 'nexus_reason', description: 'reason', parameters: {} }],
      }
      const without = await sendViaRouter(base, '', 'nexus-intelligence')
      const withNote = await sendViaRouter({ ...base, messages: [...base.messages, note] }, '', 'nexus-intelligence')
      // Since 2026-12-07 the first text segment is handed to Qwen; the steering note does not change that decision
      // (it may ride along in Qwen's input, as steering advice is meant to).
      expect(withNote.success && withNote.response.stopReason).toBe(without.success && without.response.stopReason)
      expect(withNote.success && withNote.response.toolCalls?.[0]?.name).toBe('qwen_reason')
      if (!withNote.success) throw new Error('router failed')
    })

    it('Nexus: the dispatched task is the user task, identical with and without a steering note', async () => {
      const base: AIRequest = {
        model: 'nexus-run38', systemPrompt: '',
        messages: [{ role: 'user', content: 'What is the capital of France?' }],
        tools: [{ name: 'nexus_reason', description: 'reason', parameters: {} }],
      }
      const without = await sendViaRouter(base, '', 'nexus-intelligence')
      const withNote = await sendViaRouter({ ...base, messages: [...base.messages, note] }, '', 'nexus-intelligence')
      if (!without.success || !withNote.success) throw new Error('router failed')
      expect(without.response.stopReason).toBe('deterministic-nexus-reasoning')
      const taskWithout = String(without.response.toolCalls?.[0]?.input.task)
      const taskWith = String(withNote.response.toolCalls?.[0]?.input.task)
      expect(taskWith).toBe(taskWithout)
      expect(taskWith).toContain('What is the capital of France?')
      expect(taskWith).not.toContain('Steering note')
    })
  })

  describe('Nexus truncated tool-call segment retry (Pad Crew repair)', () => {
    const task = 'Write a Python script that checks whether a word is a palindrome. Save it as palindrome.py, then run it on these words: racecar, hello, level, nexus. Show me the output for each word.'
    // The diagnosed live shape: the call segment ends mid-arguments, no <|/call|>.
    const truncatedSegment = '<|route:tool|><|call|>{"name":"write_file","arguments":{"path":"palindrome.py","content":"def is_palindrome(word):\\n    return word ='
    const callSegment = '<|route:tool|><|call|>{"name":"write_file","arguments":{"path":"palindrome.py"}}<|/call|>'
    const segmentResult = (segment: string, run: number) => `✓ Nexus Intelligence completed as run-${run}; checkpoint=nexus-run38\n\n${segment}`
    const requestWithSegments = (segments: string[]): AIRequest => {
      const messages: AIRequest['messages'] = [{ role: 'user', content: task }]
      segments.forEach((segment, i) => {
        messages.push({ role: 'assistant', content: '', tool_calls: [{ id: `call-${i + 1}`, name: 'nexus_reason', input: { task } }] })
        messages.push({ role: 'tool', tool_call_id: `call-${i + 1}`, content: segmentResult(segment, i + 1) })
      })
      return { model: 'nexus-run38', systemPrompt: '', messages, tools: [{ name: 'nexus_reason', description: 'reason', parameters: {} }] }
    }

    it('re-requests the segment instead of erroring, and never executes the partial call', async () => {
      const result = await sendViaRouter(requestWithSegments([truncatedSegment]), '', 'nexus-intelligence')
      if (!result.success) throw new Error(`expected a segment retry, got error: ${result.error.message}`)
      expect(result.response.stopReason).toBe('deterministic-nexus-segment-retry')
      // The only dispatch is the nexus_reason re-request: the partial write_file
      // call inside the truncated segment is discarded, never handed to the app.
      expect(result.response.toolCalls).toHaveLength(1)
      expect(result.response.toolCalls?.[0]?.name).toBe('nexus_reason')
    })

    it('completes the step when a later segment completes', async () => {
      const result = await sendViaRouter(requestWithSegments([truncatedSegment, truncatedSegment, callSegment]), '', 'nexus-intelligence')
      if (!result.success) throw new Error(`expected the step to complete, got error: ${result.error.message}`)
      expect(result.response.stopReason).toBe('nexus-tool-call')
      expect(result.response.toolCalls?.[0]?.name).toBe('write_file')
    })

    it('after exactly the bounded retries, Qwen writes the answer instead of a BLOCKED turn (owner, 2026-12-14)', async () => {
      // Initial segment + 2 re-requests, all truncated: no fourth Nexus dispatch, and no error.
      const result = await sendViaRouter(requestWithSegments([truncatedSegment, truncatedSegment, truncatedSegment]), '', 'nexus-intelligence')
      if (!result.success) throw new Error(`expected the Qwen handoff, got error: ${result.error.message}`)
      expect(result.response.stopReason).toBe(NEXUS_QWEN_ANSWER_STOP_REASON)
      expect(result.response.toolCalls?.map(call => call.name)).toEqual(['qwen_reason'])
      // The partial call is never handed to the app.
      expect(result.response.toolCalls?.some(call => call.name === 'write_file')).toBe(false)
    })

    it('does not retry a non-truncation failure: Qwen answers', async () => {
      const result = await sendViaRouter(requestWithSegments(['[NEXUS RUN FAILED] checkpoint sha256 mismatch']), '', 'nexus-intelligence')
      if (!result.success) throw new Error(`expected the Qwen handoff, got error: ${result.error.message}`)
      expect(result.response.stopReason).toBe(NEXUS_QWEN_ANSWER_STOP_REASON)
      expect(result.response.toolCalls?.map(call => call.name)).toEqual(['qwen_reason'])
    })

    it('starts a fresh retry budget for a truncation after completed work', async () => {
      const request = requestWithSegments([callSegment])
      // The write_file call the first segment produced ran, then the next
      // segment truncates: a new step's segment, not this step's retry chain.
      request.messages.push({ role: 'assistant', content: '', tool_calls: [{ id: 'call-write', name: 'write_file', input: { path: 'palindrome.py' } }] })
      request.messages.push({ role: 'tool', tool_call_id: 'call-write', content: 'Wrote palindrome.py' })
      request.messages.push({ role: 'assistant', content: '', tool_calls: [{ id: 'call-next', name: 'nexus_reason', input: { task } }] })
      request.messages.push({ role: 'tool', tool_call_id: 'call-next', content: segmentResult(truncatedSegment, 2) })
      const result = await sendViaRouter(request, '', 'nexus-intelligence')
      if (!result.success) throw new Error(`expected a segment retry, got error: ${result.error.message}`)
      expect(result.response.stopReason).toBe('deterministic-nexus-segment-retry')
    })
  })
})
