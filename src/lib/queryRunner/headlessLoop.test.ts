import { describe, expect, it, vi } from 'vitest'
import type { AIResponse, AIToolCall } from '../ai/types'
import { runHeadlessLoop, type RouterSend } from './headlessLoop'
import type { QueryRunRequest, QueryRunStep } from './protocol'

const REQUEST: QueryRunRequest = {
  v: 1, runId: 'qr-abc123-def456', createdAt: '2026-12-13T00:00:00Z', provider: 'qwen', model: 'qwen3-8b',
  systemPrompt: 'sys', messages: [{ role: 'user', content: 'what is in package.json' }],
  tools: [{ name: 'github_read_file', description: '', parameters: {} }, { name: 'web_search', description: '', parameters: {} }],
  owner: 'o', repo: 'r', question: 'what is in package.json',
}
const reply = (r: Partial<AIResponse>) => ({ success: true as const, response: { text: '', provider: 'qwen', model: 'qwen3-8b', stopReason: 'stop', ...r } as AIResponse })
const call = (name: string, input: Record<string, unknown>, extra: Partial<AIToolCall> = {}): AIToolCall => ({ id: `c-${Math.random()}`, name, input, ...extra })

function scripted(...steps: Array<ReturnType<typeof reply> | { success: false; error: { class: string; message: string; provider: string; retryable: boolean } }>): RouterSend {
  let i = 0
  return vi.fn(async () => steps[Math.min(i++, steps.length - 1)]) as unknown as RouterSend
}

describe('headless query loop', () => {
  // Owner, 2026-12-16: a coding run ended on the model's own deliberation ("hmm, wait, there's a subtle bug here! …
  // Let me search across all files…") followed by STATUS: BLOCKED. That text rode along with tool calls; it is a
  // working note, kept in the step record, and never the reply.
  const NOTE = "Hmm, wait, there's a subtle bug here! Let me search across all files for \"appropriate response\"."
  it('a run that stops mid-work never ships its working notes as the answer (failed tool, step cap)', async () => {
    const send = scripted(reply({ text: NOTE, toolCalls: [call('github_search_code', { query: `${Math.random()}` })], stopReason: 'tool_use' }))
    let k = 0
    const steps: QueryRunStep[] = []
    const final = await runHeadlessLoop({ ...REQUEST, maxIterations: 3 }, { send, execute: vi.fn(async () => (k++ === 0 ? '[TOOL ERROR] search failed' : `r${k}`)), onStep: s => { steps.push(s) } })
    expect(final.status).toBe('blocked')
    expect(final.text).toBe('')
    expect(final.notice).toContain('not successfully resolved')
    // the note is still auditable in the step record
    expect(steps.some(s => s.kind === 'model' && s.text?.includes('subtle bug'))).toBe(true)
  })

  it('a run that uses every step without answering says so, without the last note', async () => {
    const send = scripted(reply({ text: NOTE, toolCalls: [call('web_search', { query: `${Math.random()}` })], stopReason: 'tool_use' }))
    let k = 0
    const final = await runHeadlessLoop({ ...REQUEST, maxIterations: 2 }, { send, execute: vi.fn(async () => `r${k++}`) })
    expect(final).toMatchObject({ status: 'blocked', text: '' })
    expect(final.notice).toMatch(/used all 2 steps without writing an answer/)
  })

  it('the time budget and STOP also end without the working note', async () => {
    let t = 0
    const send = scripted(reply({ text: NOTE, toolCalls: [call('web_search', { query: `${Math.random()}` })], stopReason: 'tool_use' }))
    const final = await runHeadlessLoop(REQUEST, { send, execute: vi.fn(async () => 'r'), now: () => (t += 1000), deadlineMs: 5000 })
    expect(final.text).toBe('')
  })

  it('runs tool calls, feeds results back, and completes with the final answer', async () => {
    const send = scripted(reply({ toolCalls: [call('github_read_file', { path: 'package.json' })], stopReason: 'tool_use' }), reply({ text: 'It names **forgeclaw**.' }))
    const execute = vi.fn(async () => '{"name":"forgeclaw"}')
    const steps: QueryRunStep[] = []
    const final = await runHeadlessLoop(REQUEST, { send, execute, onStep: s => { steps.push(s) }, requiresRepositoryEvidence: true })
    expect(final).toMatchObject({ status: 'complete', text: 'It names forgeclaw.', notice: '' })
    expect(execute).toHaveBeenCalledTimes(1)
    expect(steps.map(s => s.kind)).toEqual(['model', 'tool', 'model'])
    expect(steps.map(s => s.n)).toEqual([1, 2, 3])
    const second = (send as unknown as ReturnType<typeof vi.fn>).mock.calls[1][0]
    expect(second.messages.at(-1)).toMatchObject({ role: 'tool', content: '{"name":"forgeclaw"}' })
  })

  it('refuses a tool the turn did not offer, and an unresolved failure blocks completion', async () => {
    const send = scripted(reply({ toolCalls: [call('github_create_repo', { name: 'x' })], stopReason: 'tool_use' }), reply({ text: 'Done.' }))
    const execute = vi.fn(async () => 'ran')
    const final = await runHeadlessLoop(REQUEST, { send, execute })
    expect(execute).not.toHaveBeenCalled()
    expect(final.status).toBe('blocked')
    expect(final.toolResults[0].output).toContain('was not offered')
  })

  it('never runs a call whose arguments were cut off', async () => {
    const send = scripted(reply({ toolCalls: [call('github_read_file', {}, { parseError: 'arguments were not valid JSON' })], stopReason: 'tool_use' }), reply({ text: 'ok' }))
    const execute = vi.fn(async () => 'ran')
    const final = await runHeadlessLoop(REQUEST, { send, execute })
    expect(execute).not.toHaveBeenCalled()
    expect(final.status).toBe('blocked')
  })

  it('a later success of the same call resolves an earlier failure', async () => {
    const read = () => call('github_read_file', { path: 'a.ts' })
    const send = scripted(reply({ toolCalls: [read()], stopReason: 'tool_use' }), reply({ toolCalls: [read()], stopReason: 'tool_use' }), reply({ text: 'Read it.' }))
    let n = 0
    const execute = vi.fn(async () => (n++ === 0 ? '[TOOL ERROR] timeout' : 'body'))
    expect((await runHeadlessLoop(REQUEST, { send, execute })).status).toBe('complete')
  })

  it('blocks an identical call repeated past its limit', async () => {
    const send = scripted(reply({ toolCalls: [call('web_search', { query: 'x' })], stopReason: 'tool_use' }))
    const execute = vi.fn(async () => 'results')
    const final = await runHeadlessLoop({ ...REQUEST, maxIterations: 5 }, { send, execute })
    expect(execute).toHaveBeenCalledTimes(2)
    expect(final.toolResults.some(r => r.output.includes('repeated tool call loop'))).toBe(true)
  })

  it('retries a transient model failure, and reports a hard one as an error', async () => {
    const transient = { success: false as const, error: { class: 'NETWORK_FAILURE', message: 'Failed to fetch', provider: 'qwen', retryable: true } }
    expect((await runHeadlessLoop(REQUEST, { send: scripted(transient, reply({ text: 'answer' })), execute: vi.fn() })).status).toBe('complete')
    const hard = { success: false as const, error: { class: 'UNKNOWN', message: 'qwen workflow failed', provider: 'qwen', retryable: false } }
    expect(await runHeadlessLoop(REQUEST, { send: scripted(hard), execute: vi.fn() })).toMatchObject({ status: 'error', notice: 'qwen workflow failed' })
  })

  it('a repository task without repository evidence is blocked', async () => {
    const final = await runHeadlessLoop(REQUEST, { send: scripted(reply({ text: 'From memory: forgeclaw.' })), execute: vi.fn(), requiresRepositoryEvidence: true })
    expect(final.status).toBe('blocked')
  })

  it('stops at the time budget instead of being killed mid-step', async () => {
    let t = 0
    const final = await runHeadlessLoop(REQUEST, { send: scripted(reply({ toolCalls: [call('web_search', { query: `${Math.random()}` })], stopReason: 'tool_use' })), execute: vi.fn(async () => 'r'), now: () => (t += 1000), deadlineMs: 5000 })
    expect(final.status).toBe('blocked')
    expect(final.notice).toContain('time budget')
  })

  it('the last iteration offers no tools, so the model must answer', async () => {
    const send = scripted(reply({ toolCalls: [call('web_search', { query: 'a' })], stopReason: 'tool_use' }), reply({ text: 'final' }))
    await runHeadlessLoop({ ...REQUEST, maxIterations: 2 }, { send, execute: vi.fn(async () => 'r') })
    const calls = (send as unknown as ReturnType<typeof vi.fn>).mock.calls
    expect(calls[0][0].tools).toHaveLength(2)
    expect(calls[1][0].tools).toBeUndefined()
  })

  it('an aborted run stops', async () => {
    const controller = new AbortController(); controller.abort()
    expect((await runHeadlessLoop(REQUEST, { send: scripted(reply({ text: 'x' })), execute: vi.fn(), signal: controller.signal })).status).toBe('stopped')
  })

  it('hands the picture generate_image made back in the final record, and a router-dispatched image ends there', async () => {
    const imageReq = { ...REQUEST, tools: [...REQUEST.tools, { name: 'generate_image', description: '', parameters: {} }] }
    const send = scripted(reply({ toolCalls: [call('generate_image', { prompt: 'a fox' }, { id: 'direct-image-1' })], stopReason: 'deterministic-image' }), reply({ text: 'never asked' }))
    const execute = vi.fn(async () => 'Image generated.\nInvocation: sd-123-abc')
    const take = vi.fn((id: string) => (id === 'sd-123-abc' ? 'data:image/png;base64,AAAA' : undefined))
    const final = await runHeadlessLoop(imageReq, { send, execute, takeGeneratedImage: take })
    expect(take).toHaveBeenCalledWith('sd-123-abc')
    expect(final).toMatchObject({ status: 'complete', imageUrl: 'data:image/png;base64,AAAA' })
    // The tool's report (invocation, prompt, run URL) stays in the step record, not the bubble beside the picture.
    expect(final.text).toBe('')
    expect(final.toolResults[0].output).toContain('Invocation: sd-123-abc')
    expect((send as unknown as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1)
  })

  it('a router-dispatched picture after the automatic look-up says only whether the look-up helped', async () => {
    const imageReq = { ...REQUEST, tools: [...REQUEST.tools, { name: 'web_search', description: '', parameters: {} }, { name: 'generate_image', description: '', parameters: {} }] }
    const report = '✓ Image generated by FLUX (512x512, 306 KB) via run #156.\nInvocation: sd-9-z\nEnhanced prompt: "a long enhanced prompt"\nRun: https://github.com/o/r/actions/runs/1'
    const send = scripted(
      reply({ toolCalls: [call('web_search', { query: 'jaggernaut armor' }, { id: 'deterministic-image-research-1' })], stopReason: 'deterministic-image-research' }),
      reply({ toolCalls: [call('generate_image', { prompt: 'jaggernaut' }, { id: 'direct-image-2' })], stopReason: 'deterministic-image' }),
    )
    const execute = vi.fn(async (c: { name: string }) => (c.name === 'web_search' ? '[TOOL ERROR] web_search: no results' : report))
    const final = await runHeadlessLoop(imageReq, { send, execute, takeGeneratedImage: () => 'data:image/png;base64,AAAA' })
    expect(final.status).toBe('complete')
    expect(final.imageUrl).toBe('data:image/png;base64,AAAA')
    expect(final.text).toBe('Searched the web first ("jaggernaut armor") but found nothing usable, so this picture was drawn from your description alone.')
    expect(final.text).not.toMatch(/Invocation|Enhanced prompt|Run:/)
  })

  it('runs a tool call the model wrote as text, as the page does, instead of returning the raw block (owner, 2026-12-14)', async () => {
    const raw = '{"name": "web_search", "arguments": {"query": "Mexican Spiderman character design", "count": 5}}'
    const send = scripted(reply({ text: raw, stopReason: 'stop' }), reply({ text: 'Here is what I found.' }))
    const execute = vi.fn(async () => '1. Spider-Man (Miguel O\'Hara) ...')
    const final = await runHeadlessLoop(REQUEST, { send, execute })
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ name: 'web_search', input: { query: 'Mexican Spiderman character design', count: 5 } }))
    // The call's arguments ride back so the app records the call in the run's training trace.
    expect(final.toolResults[0]).toMatchObject({ name: 'web_search', input: '{"query":"Mexican Spiderman character design","count":5}' })
    expect(final.status).toBe('complete')
    expect(final.text).toBe('Here is what I found.')
    expect(final.text).not.toContain('"name"')
  })

  it('a text call to a tool this turn did not offer stays text and is never run', async () => {
    const raw = '```tool_call\n{"name":"github_delete_file","arguments":{"path":"x"}}\n```'
    const execute = vi.fn()
    await runHeadlessLoop(REQUEST, { send: scripted(reply({ text: raw, stopReason: 'stop' })), execute })
    expect(execute).not.toHaveBeenCalled()
  })

  it('corrects a call with the tool-call experts before it runs (read_file + file → github_read_file + path)', async () => {
    const withSchema = { ...REQUEST, tools: [{ name: 'github_read_file', description: '', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } }] }
    const send = scripted(reply({ toolCalls: [call('read_file', { file: './package.json' })], stopReason: 'tool_use' }), reply({ text: 'ok' }))
    const execute = vi.fn(async () => '{"name":"forgeclaw"}')
    const steps: QueryRunStep[] = []
    await runHeadlessLoop(withSchema, { send, execute, onStep: s => { steps.push(s) } })
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ name: 'github_read_file', input: { path: 'package.json' } }))
    expect(steps.some(s => s.kind === 'note' && /experts corrected github_read_file/.test(s.text ?? ''))).toBe(true)
    // The history the model sees next holds the call that ran.
    const second = (send as unknown as ReturnType<typeof vi.fn>).mock.calls[1][0]
    expect(second.messages.at(-2).tool_calls[0]).toMatchObject({ name: 'github_read_file', input: { path: 'package.json' } })
  })
})

describe('headless loop: malformed tool-call recovery (2026-12-18)', () => {
  it('repairs a complete text call whose fence was never closed, runs it, and completes with evidence', async () => {
    const send = scripted(
      reply({ text: 'Plan formed. Reading the runner.\n```tool_call\n{"name":"github_read_file","arguments":{"path":"package.json",}}' }),
      reply({ text: 'It names forgeclaw.' }),
    )
    const execute = vi.fn(async () => '{"name":"forgeclaw"}')
    const steps: QueryRunStep[] = []
    const final = await runHeadlessLoop(REQUEST, { send, execute, onStep: s => { steps.push(s) }, requiresRepositoryEvidence: true })
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ name: 'github_read_file', input: { path: 'package.json' } }))
    expect(final.status).toBe('complete')
    expect(steps.some(s => s.kind === 'note' && /Repaired a malformed github_read_file call/.test(s.text ?? ''))).toBe(true)
  })

  it('an unrepairable call is refused, the model is re-asked when it gives up, and its retry completes the run', async () => {
    const send = scripted(
      reply({ text: '```tool_call\n{"name":"github_read_file","arguments":{"path":"packa' }),
      reply({ text: 'I could not read the file.' }),
      reply({ text: '```tool_call\n{"name":"github_read_file","arguments":{"path":"package.json"}}\n```' }),
      reply({ text: 'It names forgeclaw.' }),
    )
    const execute = vi.fn(async () => '{"name":"forgeclaw"}')
    const final = await runHeadlessLoop(REQUEST, { send, execute, requiresRepositoryEvidence: true })
    expect(execute).toHaveBeenCalledTimes(1)
    expect(final.status).toBe('complete')
    // The loop keeps one message list, so the last call's view holds the whole run: refusal, give-up, re-ask, retry.
    const run = (send as unknown as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0].messages as Array<{ role: string; content: string }>
    expect(run.map(m => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant', 'user', 'assistant', 'tool'])
    expect(run[2].content).toContain('was not executed')
    expect(run[4].content).toContain('malformed or cut off')
  })

  it('re-asks a bounded number of times, then still ends BLOCKED without evidence', async () => {
    const send = scripted(
      reply({ text: '{"name":"github_read_file","arguments":{"path":"pa' }),
      reply({ text: 'Giving up.' }),
    )
    const execute = vi.fn(async () => 'x')
    const final = await runHeadlessLoop(REQUEST, { send, execute, requiresRepositoryEvidence: true })
    expect(execute).not.toHaveBeenCalled()
    expect(final.status).toBe('blocked')
    expect((send as unknown as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(4)
  })
})
