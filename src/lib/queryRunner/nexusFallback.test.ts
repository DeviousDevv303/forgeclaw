// Owner, 2026-12-14: "until Nexus can stand on its own, every Nexus provider run is Qwen rendering and Nexus learning".
// The live specimen (Query Runner 49238027918, 07:46Z, "… about parallel realities"): Nexus's segment hit its 256-token
// ceiling mid-call three times and the run ended "final: error", shown as STATUS: BLOCKED. These drive the real router
// through the background runner's loop; only the workflows (nexus_reason, qwen_reason, tools) are scripted.
import { describe, expect, it, vi } from 'vitest'
import { sendViaRouter } from '../ai/providerRouter'
import type { AIToolCall } from '../ai/types'
import { runHeadlessLoop, type RouterSend } from './headlessLoop'
import type { QueryRunRequest } from './protocol'

const ASK = 'Tell me about parallel realities'
const REQUEST: QueryRunRequest = {
  v: 1, runId: 'qr-specimen-1', createdAt: '2026-12-14T07:46:04Z', provider: 'nexus-intelligence', model: 'nexus-run39',
  systemPrompt: '', messages: [{ role: 'user', content: ASK }],
  tools: [{ name: 'nexus_reason', description: 'reason', parameters: {} }],
  owner: 'o', repo: 'r', question: ASK,
}
const send: RouterSend = (request, key) => sendViaRouter(request, key, 'nexus-intelligence')
const nexus = (segment: string) => `✓ Nexus Intelligence completed as nexus-1 on o/r@main.\nStages: dispatch=accepted; checkpoint=nexus-run39-sha256-4cbbcf102698.\nRun: https://github.com/o/r/actions/runs/1\n\n${segment}`
const qwen = (answer: string) => `✓ Qwen/Qwen3-8B completed as qwen-1; checkpoint=qwen3-8b\n\n${answer}`
// The specimen's shape: a tool call cut off by the token ceiling, no closing tag.
const CUT_OFF = '<|route:tool|><|call|>{"name":"web_search","arguments":{"query":"parallel realities many worlds interpretation quantum mechanics and the multiverse theories explained in'
const ANSWER = 'Parallel realities are an idea from physics and fiction: the many-worlds interpretation holds that ...'

function executor(outputs: Record<string, string[]>) {
  const used: Record<string, number> = {}
  return vi.fn(async (call: AIToolCall) => {
    const list = outputs[call.name]
    if (!list) throw new Error(`unexpected tool ${call.name}`)
    const i = used[call.name] = (used[call.name] ?? -1) + 1
    return list[Math.min(i, list.length - 1)]
  })
}
const names = (execute: ReturnType<typeof executor>) => execute.mock.calls.map(([call]) => call.name)

describe('Nexus Intelligence through the background runner: Qwen carries what Nexus cannot', () => {
  it('the specimen: a cut-off tool call hands to Qwen on the first cut-off, and the run is completed-with-fallback', async () => {
    const execute = executor({ nexus_reason: [nexus(CUT_OFF)], qwen_reason: [qwen(ANSWER)] })
    const final = await runHeadlessLoop(REQUEST, { send, execute })
    expect(final).toMatchObject({ status: 'completed-with-fallback', text: ANSWER, fallback: { carrier: 'qwen', reason: 'cut-off-call' }, notice: '' })
    // One Nexus dispatch (no re-requests), then Qwen. The cut-off call is never run.
    expect(names(execute)).toEqual(['nexus_reason', 'qwen_reason'])
    // The cut-off segment stays in the run's record, so it is learning material like every other step.
    expect(final.toolResults[0]).toMatchObject({ name: 'nexus_reason', ok: true })
    expect(final.toolResults[0].output).toContain('<|call|>{"name":"web_search"')
  })

  it('a normal Nexus turn still runs Nexus\'s own tool decision, then Qwen writes the answer from its result', async () => {
    const CALL = '<|route:tool|><|call|>{"name":"web_search","arguments":{"query":"parallel realities"}}<|/call|>'
    const execute = executor({
      nexus_reason: [nexus(CALL), nexus('<|route:direct|><|answer|>Age<|/answer|><|end|>')],
      web_search: ['1. Many-worlds interpretation - Wikipedia ...'],
      qwen_reason: [qwen(ANSWER)],
    })
    const final = await runHeadlessLoop(REQUEST, { send, execute })
    expect(names(execute)).toEqual(['nexus_reason', 'web_search', 'nexus_reason', 'qwen_reason'])
    expect(execute.mock.calls[1][0].input).toEqual({ query: 'parallel realities' })
    expect(JSON.stringify(execute.mock.calls[3][0].input)).toContain('Many-worlds interpretation')
    expect(final).toMatchObject({ status: 'completed-with-fallback', text: ANSWER, fallback: { reason: 'text-answer' } })
  })

  // Owner, 2026-12-14: "fix the BLOCKED status when Qwen answers a failed Nexus run".
  it('a Nexus run that fails outright is carried by Qwen: completed-with-fallback, not BLOCKED', async () => {
    const execute = executor({ nexus_reason: ['[TOOL ERROR] Nexus Intelligence workflow failed: runner lost'], qwen_reason: [qwen(ANSWER)] })
    const final = await runHeadlessLoop(REQUEST, { send, execute })
    expect(names(execute)).toEqual(['nexus_reason', 'qwen_reason'])
    expect(final).toMatchObject({ status: 'completed-with-fallback', text: ANSWER, fallback: { carrier: 'qwen', reason: 'nexus-run-failed' }, notice: '' })
    // The failed Nexus step stays in the record.
    expect(final.toolResults[0]).toMatchObject({ name: 'nexus_reason', ok: false })
  })

  it('a failed Nexus run after Nexus\'s own tool call is carried by Qwen too', async () => {
    const CALL = '<|route:tool|><|call|>{"name":"web_search","arguments":{"query":"parallel realities"}}<|/call|>'
    const execute = executor({
      nexus_reason: [nexus(CALL), '[TOOL ERROR] Nexus Intelligence workflow failed: runner lost'],
      web_search: ['1. Many-worlds interpretation - Wikipedia ...'],
      qwen_reason: [qwen(ANSWER)],
    })
    const final = await runHeadlessLoop(REQUEST, { send, execute })
    expect(names(execute)).toEqual(['nexus_reason', 'web_search', 'nexus_reason', 'qwen_reason'])
    expect(final).toMatchObject({ status: 'completed-with-fallback', text: ANSWER, fallback: { reason: 'nexus-run-failed' } })
  })

  it('a failed real tool is still unresolved when Qwen answers: the completion rule is unchanged for it', async () => {
    const CALL = '<|route:tool|><|call|>{"name":"web_search","arguments":{"query":"parallel realities"}}<|/call|>'
    const execute = executor({
      nexus_reason: [nexus(CALL), nexus('<|route:direct|><|answer|>Age<|/answer|><|end|>')],
      web_search: ['[TOOL ERROR] web_search failed: upstream 503'],
      qwen_reason: [qwen(ANSWER)],
    })
    const final = await runHeadlessLoop(REQUEST, { send, execute })
    expect(final.status).toBe('blocked')
    expect(final.notice).toContain('failed and was not successfully resolved')
  })

  it('a genuinely unrecoverable turn (Qwen fails too) ends as a legible error, never an empty answer', async () => {
    const execute = executor({ nexus_reason: [nexus(CUT_OFF)], qwen_reason: ['[TOOL ERROR] Qwen/Qwen3-8B workflow failed: runner lost'] })
    const final = await runHeadlessLoop(REQUEST, { send, execute })
    expect(final.status).toBe('error')
    expect(final.notice).toContain('Qwen/Qwen3-8B workflow failed: runner lost')
    expect(final.fallback).toBeUndefined()
  })
})
