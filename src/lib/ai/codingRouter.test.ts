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
    'In src/lib/ai/responseFilter.ts, fix the narration leak, add a regression test, run the tests, and open a PR with the fix',
  ])('routes %s', text => expect(isCodingRequest(text)).toBe(true))

  it.each([
    'make me a picture of a lighthouse',
    'write a story about a video game hero',
    'help me study for my history test',
    'what is the capital of France',
    'write an email to my teacher',
    'hi',
    'What does src/lib/ai/responseFilter.ts do?',
    'Write a report about the changes in src/lib/ai/responseFilter.ts',
    'Please explain whether src/lib/ai/responseFilter.ts is safe',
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

describe('coder execution loop (2026-12-11)', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.stubEnv('VITE_PUBLIC_RELAY_URL', RELAY)
    localStorage.setItem('fc_relay_owner_key', 'owner-key-test')
  })
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetModules() })

  const tool = (name: string) => ({ name, description: name, parameters: { type: 'object', properties: {} } })
  const OFFERED = [tool('github_read_file'), tool('shell_exec'), tool('shell_patch'), tool('github_merge_pr'), tool('gmail_send')]
  const ASK = 'fix the bug in src/lib/codingRequest.ts and run the tests'

  function relayReturning(...replies: unknown[]) {
    const queue = [...replies]
    return vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => Response.json(queue.shift() ?? { model: 'm', choices: [{ message: { content: 'done' } }] }))
  }
  const bodyOf = (call: [string, RequestInit?]) => JSON.parse(String(call[1]?.body)) as {
    messages: Array<{ role: string; content: string; tool_call_id?: string; tool_calls?: unknown[] }>
    tools?: Array<{ function: { name: string } }>
  }

  it('hands the coder only allowlisted offered tools, with loop guidance, and returns its tool calls', async () => {
    const fetchMock = relayReturning({ model: 'qwen', choices: [{ message: { content: '', tool_calls: [{ function: { name: 'github_read_file', arguments: '{"path":"src/lib/codingRequest.ts"}' } }] } }] })
    vi.stubGlobal('fetch', fetchMock)
    const { sendViaRouter } = await import('./providerRouter')
    const result = await sendViaRouter({ model: 'qwen3-8b', systemPrompt: 'sys', tools: OFFERED, messages: [{ role: 'user', content: ASK }] }, '', 'qwen')
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.response.stopReason).toBe('coding-tool-call')
    expect(result.response.toolCalls?.[0]).toMatchObject({ name: 'github_read_file', input: { path: 'src/lib/codingRequest.ts' } })
    expect(result.response.toolCalls?.[0].id.startsWith('coder-')).toBe(true)
    const body = bodyOf(fetchMock.mock.calls[0])
    expect(body.tools?.map(t => t.function.name).sort()).toEqual(['github_read_file', 'shell_exec', 'shell_patch'])
    expect(body.messages[0].content).toContain('[CODER EXECUTION LOOP]')
  })

  it('sends tool results back to the coder (not Qwen) and finishes with its report', async () => {
    const fetchMock = relayReturning({ model: 'qwen', choices: [{ message: { content: 'Tests pass: 12/12. PR #9 opened.' } }] })
    vi.stubGlobal('fetch', fetchMock)
    const { sendViaRouter } = await import('./providerRouter')
    const result = await sendViaRouter({
      model: 'qwen3-8b', systemPrompt: 'sys', tools: OFFERED, messages: [
        { role: 'user', content: ASK },
        { role: 'assistant', content: '', tool_calls: [{ id: 'coder-x-0', name: 'shell_exec', input: { command: 'npx vitest run' } }] },
        { role: 'tool', content: 'Tests 12 passed', tool_call_id: 'coder-x-0' },
      ],
    }, '', 'qwen')
    expect(result.success && result.response).toMatchObject({ provider: 'coding-model', stopReason: 'coding-intent', text: 'Tests pass: 12/12. PR #9 opened.' })
    const msgs = bodyOf(fetchMock.mock.calls[0]).messages
    expect(msgs.find(m => m.role === 'assistant')?.tool_calls).toEqual([{ id: 'coder-x-0', type: 'function', function: { name: 'shell_exec', arguments: '{"command":"npx vitest run"}' } }])
    expect(msgs.at(-1)).toEqual({ role: 'tool', content: 'Tests 12 passed', tool_call_id: 'coder-x-0' })
  })

  it('withholds tools once the step budget is spent, forcing a report', async () => {
    const { CODER_MAX_STEPS } = await import('./codingModel')
    const fetchMock = relayReturning({ model: 'qwen', choices: [{ message: { content: 'Stopped: not verified.' } }] })
    vi.stubGlobal('fetch', fetchMock)
    const rounds = Array.from({ length: CODER_MAX_STEPS }, (_, i) => [
      { role: 'assistant' as const, content: '', tool_calls: [{ id: `coder-r-${i}`, name: 'shell_exec', input: { command: `try ${i}` } }] },
      { role: 'tool' as const, content: 'fail', tool_call_id: `coder-r-${i}` },
    ]).flat()
    const { sendViaRouter } = await import('./providerRouter')
    await sendViaRouter({ model: 'qwen3-8b', systemPrompt: 'sys', tools: OFFERED, messages: [{ role: 'user', content: ASK }, ...rounds] }, '', 'qwen')
    const body = bodyOf(fetchMock.mock.calls[0])
    expect(body.tools).toBeUndefined()
    expect(body.messages[0].content).toContain('[CODER BUDGET SPENT]')
  })

  it('fails honestly when the coding route drops mid-loop instead of switching models', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn(async () => Response.json({ error: 'model is not configured' }, { status: 503 }))
    vi.stubGlobal('fetch', fetchMock)
    const { sendViaRouter } = await import('./providerRouter')
    const { CODER_TRANSIENT_RETRY_DELAYS_MS } = await import('./codingModel')
    const pending = sendViaRouter({
      model: 'qwen3-8b', systemPrompt: 'sys', tools: OFFERED, messages: [
        { role: 'user', content: ASK },
        { role: 'assistant', content: '', tool_calls: [{ id: 'coder-y-0', name: 'github_read_file', input: { path: 'a.ts' } }] },
        { role: 'tool', content: 'file body', tool_call_id: 'coder-y-0' },
      ],
    }, '', 'qwen')
    await vi.runAllTimersAsync()
    const result = await pending
    vi.useRealTimers()
    expect(result.success).toBe(false)
    expect(fetchMock.mock.calls.length).toBe(1 + CODER_TRANSIENT_RETRY_DELAYS_MS.length)
    if (result.success) return
    expect(result.error.message).toContain('stopped answering after 1 tool round')
    expect(result.error.message).toContain('relay answered HTTP 503: model is not configured')
    expect(result.error.message).toContain(`after ${CODER_TRANSIENT_RETRY_DELAYS_MS.length} retries`)
  })

  // Live 2026-12-13: the relay answered step 2 (step-d71cb18eed7b) but the phone never received it.
  it('re-sends a mid-loop step whose connection dropped, and carries on with the answer', async () => {
    let calls = 0
    const fetchImpl = vi.fn(async () => {
      if (calls++ === 0) throw new TypeError('Load failed')
      return Response.json({ model: 'm', choices: [{ message: { content: null, tool_calls: [{ function: { name: 'github_search_code', arguments: '{"query": "stripReasoningArtifacts"}' } }] } }] })
    })
    const { callCodingModel } = await import('./codingModel')
    const reply = await callCodingModel({ systemPrompt: '', messages: [{ role: 'user', content: 'x' }], tools: [{ name: 'github_search_code', description: '', parameters: {} }], retryTransient: true }, { relayUrl: RELAY, credential: 'k', fetchImpl, retryDelaysMs: [0, 0] })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(reply && 'toolCalls' in reply ? reply.toolCalls?.[0].input : undefined).toEqual({ query: 'stripReasoningArtifacts' })
  })

  it('does not re-send a refused step (4xx), and does not wait on a fresh turn', async () => {
    const { callCodingModel } = await import('./codingModel')
    const tools = [{ name: 'shell_exec', description: '', parameters: {} }]
    const refused = vi.fn(async () => Response.json({ error: 'family code required' }, { status: 401 }))
    expect(await callCodingModel({ systemPrompt: '', messages: [{ role: 'user', content: 'x' }], tools, retryTransient: true }, { relayUrl: RELAY, credential: 'k', fetchImpl: refused, retryDelaysMs: [0, 0] }))
      .toEqual({ failure: 'relay answered HTTP 401: family code required' })
    expect(refused).toHaveBeenCalledTimes(1)
    const dropped = vi.fn(async () => { throw new TypeError('Load failed') })
    const fresh = await callCodingModel({ systemPrompt: '', messages: [{ role: 'user', content: 'x' }], tools }, { relayUrl: RELAY, credential: 'k', fetchImpl: dropped, retryDelaysMs: [0, 0] })
    expect(dropped).toHaveBeenCalledTimes(1)
    expect(fresh).toEqual({ failure: 'the connection to the relay failed (TypeError: Load failed)' })
  })

  it('retries an empty coder step mid-loop instead of dying on it', async () => {
    const fetchMock = relayReturning(
      { model: 'qwen', choices: [{ message: { content: '' } }] },
      { model: 'qwen', choices: [{ message: { content: 'Done: fix verified.' } }] },
    )
    vi.stubGlobal('fetch', fetchMock)
    const { sendViaRouter } = await import('./providerRouter')
    const result = await sendViaRouter({
      model: 'qwen3-8b', systemPrompt: 'sys', tools: OFFERED, messages: [
        { role: 'user', content: ASK },
        { role: 'assistant', content: '', tool_calls: [{ id: 'coder-z-0', name: 'github_read_file', input: { path: 'a.ts' } }] },
        { role: 'tool', content: 'file body', tool_call_id: 'coder-z-0' },
      ],
    }, '', 'qwen')
    expect(result.success && result.response).toMatchObject({ provider: 'coding-model', text: 'Done: fix verified.' })
    expect(fetchMock.mock.calls.length).toBe(2)
  })

  it('nudges an empty post-tool completion instead of repeating the identical prompt', async () => {
    const fetchMock = relayReturning(
      { model: 'qwen', choices: [{ message: { content: '' } }] },
      { model: 'qwen', choices: [{ message: { content: 'Continued: report complete.' } }] },
    )
    vi.stubGlobal('fetch', fetchMock)
    const { sendViaRouter } = await import('./providerRouter')
    const result = await sendViaRouter({
      model: 'qwen3-8b', systemPrompt: 'sys', tools: OFFERED, messages: [
        { role: 'user', content: ASK },
        { role: 'assistant', content: '', tool_calls: [{ id: 'coder-nudge-0', name: 'github_read_file', input: { path: 'src/lib/codingRequest.ts' } }] },
        { role: 'tool', content: 'file body', tool_call_id: 'coder-nudge-0' },
      ],
    }, '', 'qwen')
    expect(result.success && result.response.text).toBe('Continued: report complete.')
    const retryBody = bodyOf(fetchMock.mock.calls[1])
    expect(retryBody.messages.at(-1)).toMatchObject({ role: 'user', content: expect.stringContaining('[CODER CONTINUATION]') })
  })

  it('hands the coder only the current turn, not the whole chat history', async () => {
    const fetchMock = relayReturning({ model: 'qwen', choices: [{ message: { content: '', tool_calls: [{ function: { name: 'github_read_file', arguments: '{"path":"src/lib/codingRequest.ts"}' } }] } }] })
    vi.stubGlobal('fetch', fetchMock)
    const { sendViaRouter } = await import('./providerRouter')
    await sendViaRouter({
      model: 'qwen3-8b', systemPrompt: 'sys', tools: OFFERED, messages: [
        { role: 'user', content: 'what is the capital of France' },
        { role: 'assistant', content: 'Paris.' },
        { role: 'user', content: ASK },
      ],
    }, '', 'qwen')
    const body = bodyOf(fetchMock.mock.calls[0])
    expect(body.messages.map(m => m.role)).toEqual(['system', 'user'])
    expect(body.messages[1].content).toBe(ASK)
    expect(JSON.stringify(body.messages)).not.toContain('capital of France')
  })
})

describe('codingModel helpers', () => {
  it('recovers Qwen text-format tool calls for offered tools only and strips think blocks', async () => {
    const { parseTextToolCalls } = await import('./codingModel')
    const out = parseTextToolCalls('<think>plan</think>Reading.\n<tool_call>{"name":"github_read_file","arguments":{"path":"a.ts"}}</tool_call>\n<tool_call>{"name":"github_merge_pr","arguments":{}}</tool_call>', new Set(['github_read_file']))
    expect(out.calls).toEqual([{ name: 'github_read_file', arguments: { path: 'a.ts' } }])
    expect(out.text).not.toContain('think')
    expect(out.text).toContain('github_merge_pr')
  })

  it('caps long tool results keeping the head and the tail', async () => {
    const { capToolResult } = await import('./codingModel')
    const out = capToolResult(`HEAD${'x'.repeat(50_000)}FAIL: 2 tests`, 1200)
    expect(out.length).toBeLessThan(1400)
    expect(out.startsWith('HEAD')).toBe(true)
    expect(out.endsWith('FAIL: 2 tests')).toBe(true)
  })

  it('flags invalid tool arguments instead of running them', async () => {
    const { callCodingModel } = await import('./codingModel')
    const fetchImpl = vi.fn(async () => Response.json({ model: 'm', choices: [{ message: { content: '', tool_calls: [{ function: { name: 'shell_exec', arguments: '{"command": "npx vit' } }] } }] }))
    const reply = await callCodingModel({ systemPrompt: '', messages: [{ role: 'user', content: 'x' }], tools: [{ name: 'shell_exec', description: '', parameters: {} }] }, { relayUrl: RELAY, credential: 'k', fetchImpl })
    expect(reply && 'toolCalls' in reply ? reply.toolCalls?.[0].parseError : undefined).toBeTruthy()
  })

  it('gives up after bounded retries when every coder step comes back empty', async () => {
    const { callCodingModel, CODER_EMPTY_STEP_RETRIES } = await import('./codingModel')
    const fetchImpl = vi.fn(async () => Response.json({ model: 'm', choices: [{ message: { content: '' } }] }))
    const reply = await callCodingModel({ systemPrompt: '', messages: [{ role: 'user', content: 'x' }], tools: [{ name: 'shell_exec', description: '', parameters: {} }] }, { relayUrl: RELAY, credential: 'k', fetchImpl })
    expect(reply).toEqual({ failure: `the model answered with neither text nor a tool call ${1 + CODER_EMPTY_STEP_RETRIES} times in a row` })
    expect(fetchImpl.mock.calls.length).toBe(1 + CODER_EMPTY_STEP_RETRIES)
  })
})
