// @vitest-environment jsdom
// The delivery rules for page-dispatched Nexus runs (owner order 2026-12-16): discharged only once the reply has rendered;
// a published result the page has not picked up is continued (at once with no live loop, after 2 minutes with one); no
// result past the run's window fails legibly with the run id — never an endless spinner.
import { beforeEach, describe, expect, it } from 'vitest'
import {
  continuationMessages, decideFromChat, decideFromRun, DELIVERY_WINDOW_MS, forgetNexusDeliveriesFor, HANDOFF_LIMIT_MS, loadNexusDeliveries,
  markNexusConsumed, openDeliveryMessageIds, PICKUP_GRACE_MS, recordNexusDispatch, UNREADABLE_LIMIT_MS,
  type DeliveryState, type NexusDeliveryRecord,
} from './nexusDelivery'

const NOW = Date.parse('2026-12-16T19:20:00Z')
const record = (over: Partial<NexusDeliveryRecord> = {}): NexusDeliveryRecord => ({
  invocationId: 'nexus-1797448034292-9hu2dv', messageId: 'm1', dispatchedAt: Date.parse('2026-12-16T19:07:16Z'), owner: 'o', repo: 'r', ref: 'main',
  call: { id: 'bootstrap-nexus-1', name: 'nexus_reason', input: { task: 'q' } },
  continuation: { provider: 'nexus-intelligence', model: 'nexus-run39', systemPrompt: 's', tools: [], messages: [{ role: 'user', content: 'q' }], question: 'q', owner: 'o', repo: 'r' },
  ...over,
})
const state = (over: Partial<DeliveryState> = {}): DeliveryState => ({ message: { streaming: true }, loopAlive: false, qwenOwns: false, handoffPending: false, ...over })
const RUN = 'https://github.com/o/r/actions/runs/49880346858'
const finished = (agoMs: number) => ({ kind: 'finished' as const, runUrl: RUN, finishedAt: NOW - agoMs, toolOutput: '✓ Nexus Intelligence completed as x' })

beforeEach(() => localStorage.clear())

describe('discharge happens only on render', () => {
  it('discharges when the reply is gone, rendered COMPLETE, or the hand-off run rendered into it', () => {
    expect(decideFromChat(record(), state({ message: undefined })).kind).toBe('discharge')
    expect(decideFromChat(record(), state({ message: { streaming: false, agentPhase: 'COMPLETE' } })).kind).toBe('discharge')
    expect(decideFromChat(record({ handoffRunId: 'qr-1' }), state({ handoffPending: false })).kind).toBe('discharge')
  })
  it('never discharges a reply still running, however long its result has been on the branch', () => {
    expect(decideFromChat(record(), state()).kind).toBe('observe')
    expect(decideFromChat(record({ handoffRunId: 'qr-1' }), state({ handoffPending: true })).kind).toBe('wait')
    expect(decideFromRun(record(), state({ loopAlive: true }), finished(60_000), NOW).kind).toBe('wait')
  })
  it('a reply the page ended with an error (not COMPLETE) is still delivered from the published result', () => {
    expect(decideFromChat(record(), state({ message: { streaming: false, agentPhase: 'BLOCKED' } })).kind).toBe('observe')
    expect(decideFromRun(record(), state({ message: { streaming: false, agentPhase: 'BLOCKED' } }), finished(1000), NOW).kind).toBe('continue')
  })
})

describe('pickup', () => {
  it('no live loop (left, reloaded): continue at once', () => {
    expect(decideFromRun(record(), state(), finished(5000), NOW)).toMatchObject({ kind: 'continue', runUrl: RUN })
  })
  it('a live loop gets 2 minutes; past that it is a pickup failure and is taken over', () => {
    expect(decideFromRun(record(), state({ loopAlive: true }), finished(PICKUP_GRACE_MS - 1), NOW).kind).toBe('wait')
    expect(decideFromRun(record(), state({ loopAlive: true }), finished(PICKUP_GRACE_MS), NOW).kind).toBe('take-over')
  })
  it('a loop that already has the result is left alone; once it ended the reply, that render is the delivery', () => {
    expect(decideFromChat(record({ consumedAt: NOW }), state({ loopAlive: true })).kind).toBe('wait')
    expect(decideFromChat(record({ consumedAt: NOW }), state({ message: { streaming: false, agentPhase: 'BLOCKED' } })).kind).toBe('discharge')
    // The page died after taking the result but before rendering: still delivered.
    expect(decideFromChat(record({ consumedAt: NOW }), state()).kind).toBe('observe')
  })
  it('a saved Qwen run for the reply is left to the Qwen re-attach path', () => {
    expect(decideFromChat(record({ consumedAt: NOW }), state({ qwenOwns: true })).kind).toBe('wait')
  })
})

describe('no endless spinner: legible failures name the run', () => {
  it('no result past the window fails with the invocation id (and the run URL when GitHub listed one)', () => {
    const late = record().dispatchedAt + DELIVERY_WINDOW_MS + 1
    expect(decideFromRun(record(), state(), { kind: 'running', runUrl: RUN }, record().dispatchedAt + 60_000).kind).toBe('wait')
    const notListed = decideFromRun(record(), state(), { kind: 'not-listed' }, late)
    expect(notListed).toMatchObject({ kind: 'fail' })
    expect(notListed.kind === 'fail' && notListed.text).toMatch(/nexus-1797448034292-9hu2dv.*GitHub never listed a run/)
    const running = decideFromRun(record(), state(), { kind: 'running', runUrl: RUN }, late)
    expect(running.kind === 'fail' && running.text).toContain(RUN)
  })
  it('a finished run whose result cannot be read fails after the limit, with its URL', () => {
    const obs = { kind: 'unreadable' as const, runUrl: RUN, finishedAt: NOW - UNREADABLE_LIMIT_MS - 1, reason: 'mirror 404' }
    const action = decideFromRun(record(), state(), obs, NOW)
    expect(action.kind === 'fail' && action.text).toMatch(/nexus-1797448034292-9hu2dv finished \(https:\/\/github.com\/o\/r\/actions\/runs\/49880346858\).*mirror 404/)
  })
  it('a hand-off that keeps failing fails legibly instead of retrying forever', () => {
    const r = record({ handoffFailures: 3, handoffError: 'Failed to fetch', firstHandoffFailureAt: NOW - HANDOFF_LIMIT_MS - 1 })
    const action = decideFromRun(r, state(), finished(1000), NOW)
    expect(action.kind === 'fail' && action.text).toContain('Failed to fetch')
  })
  it('a record with no turn copy fails legibly rather than spinning', () => {
    expect(decideFromRun(record({ continuation: undefined }), state(), finished(1000), NOW).kind).toBe('fail')
  })
})

describe('the record', () => {
  it('records, marks consumed, lists open replies, and STOP forgets', () => {
    recordNexusDispatch(record())
    markNexusConsumed('nexus-1797448034292-9hu2dv', 5)
    expect(loadNexusDeliveries()[0].consumedAt).toBe(5)
    expect([...openDeliveryMessageIds()]).toEqual(['m1'])
    forgetNexusDeliveriesFor('m1')
    expect(loadNexusDeliveries()).toEqual([])
  })
  it('drops a picture too large to keep', () => {
    recordNexusDispatch(record({ continuation: { ...record().continuation!, messages: [{ role: 'user', content: 'q', image_url: `data:image/png;base64,${'A'.repeat(300_000)}` }] } }))
    expect(loadNexusDeliveries()[0].continuation!.messages[0].image_url).toBeUndefined()
  })
  it('the continuation is the turn plus the nexus_reason call and its result under the same id', () => {
    const msgs = continuationMessages(record(), 'RESULT')
    expect(msgs.slice(-2)).toEqual([
      { role: 'assistant', content: '', tool_calls: [{ id: 'bootstrap-nexus-1', name: 'nexus_reason', input: { task: 'q' } }] },
      { role: 'tool', content: 'RESULT', tool_call_id: 'bootstrap-nexus-1' },
    ])
  })
})

describe('the continuation resumes the turn where the page stopped (real router, seated policy)', () => {
  it('a published text segment goes to the Qwen hand-off, and Nexus is not dispatched again', async () => {
    const { sendViaRouter } = await import('./ai/providerRouter')
    const { nexusToolResultText } = await import('./nexusDelivery')
    const { NEXUS_CHECKPOINT_SHA256, NEXUS_DIRECT_ANSWERS } = await import('./ai/nexusSeat')
    const segment = '<|route:direct|><|ev:not_verified|><|answer|>Life records itself.<|/answer|><|end|>'
    const output = nexusToolResultText('nexus-1797448034292-9hu2dv', 'o', 'r', 'main', {
      run: { html_url: RUN, conclusion: 'success' }, result: segment, source: 'mirror', checkpointSha256: NEXUS_CHECKPOINT_SHA256,
    })
    const r = record({ continuation: { ...record().continuation!, messages: [{ role: 'user', content: "What's your theory on life" }] } })
    const result = await sendViaRouter({
      model: 'nexus-run39', systemPrompt: '', messages: continuationMessages(r, output),
      tools: [{ name: 'nexus_reason', description: '', parameters: {} }, { name: 'qwen_reason', description: '', parameters: {} }],
    }, '', 'nexus-intelligence')
    expect(NEXUS_DIRECT_ANSWERS).toBe('qwen')
    expect(result.success).toBe(true)
    const names = result.success ? (result.response.toolCalls ?? []).map(c => c.name) : []
    expect(names).toEqual(['qwen_reason'])
  })
})
