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
})
