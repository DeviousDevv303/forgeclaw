import { describe, expect, it, vi } from 'vitest'
import { runHeadlessCommand } from './commands'
import { runnerCommandFor, commandIgnoresProvider } from './commandRoute'
import type { QueryRunRequest, QueryRunStep } from './protocol'
import type { ToolCall, ToolContext } from '../forgeTools'

const base = (question: string, command: QueryRunRequest['command'], extra: Partial<QueryRunRequest> = {}): QueryRunRequest => ({
  v: 1, runId: 'qr-abc123-xyz9', createdAt: '2026-12-13T00:00:00Z', provider: 'nexus-intelligence', model: 'm',
  systemPrompt: '', messages: [], tools: [], owner: 'o', repo: 'r', question, command, ...extra,
})
const ctx = { ghToken: 't', ghOwner: 'o', ghRepo: 'r' } as ToolContext

describe('runnerCommandFor', () => {
  it('routes every typed command the page runs with its own engine', () => {
    const route = (p: string, hasImage = false, provider = 'nexus-intelligence') => runnerCommandFor(p, { hasImage, provider })
    expect(route('/qwen what is 2 plus 2 in binary')).toBe('qwen')
    expect(route('/swarm find where the warning is built and shown')).toBe('swarm')
    expect(route('/osint example.com')).toBe('osint')
    expect(route('/sculpt src/lib/elapsed.ts show milliseconds under one second')).toBe('sculpt')
    expect(route('/patch fix typo\n--- a/x\n+++ b/x\n')).toBe('sculpt')
    expect(route('$ ls -la')).toBe('shell')
    expect(route('web_search query="ufc tonight"')).toBe('tool')
    expect(route('tell me a fact about bees')).toBeNull()
  })
  it('leaves usage messages and instant answers to the page', () => {
    expect(runnerCommandFor('/swarm', { hasImage: false, provider: 'qwen' })).toBeNull()
    expect(runnerCommandFor('/sculpt', { hasImage: false, provider: 'qwen' })).toBeNull()
    expect(runnerCommandFor('/qwen', { hasImage: false, provider: 'qwen' })).toBeNull()
    expect(runnerCommandFor('/funds', { hasImage: false, provider: 'qwen' })).toBeNull()
  })
  it('a picture with /osint is an image pass; only model-free commands ignore the selected provider', () => {
    expect(runnerCommandFor('/osint', { hasImage: true, provider: 'qwen' })).toBe('osint')
    expect(commandIgnoresProvider('osint')).toBe(false)
    expect(commandIgnoresProvider('swarm')).toBe(false)
    expect(commandIgnoresProvider('shell')).toBe(true)
    expect(commandIgnoresProvider('sculpt')).toBe(true)
  })
})

describe('runHeadlessCommand', () => {
  it('runs a shell line through executeTool as the operator and logs the step', async () => {
    const calls: Array<{ call: ToolCall; ctx: ToolContext }> = []
    const steps: QueryRunStep[] = []
    const final = await runHeadlessCommand(base('$ ls', 'shell'), {
      execute: async (call, c) => { calls.push({ call, ctx: c }); return 'README.md\nsrc' },
      toolCtx: ctx, allTools: [], onStep: s => { steps.push(s) },
    })
    expect(calls[0].call.name).toBe('shell_exec')
    expect(calls[0].call.input).toMatchObject({ command: 'ls' })
    expect(calls[0].ctx.actor).toBe('operator')
    expect(final.status).toBe('complete')
    expect(final.text).toBe('README.md\nsrc')
    expect(steps.map(s => s.kind)).toEqual(['tool'])
  })
  it('a failed tool call ends BLOCKED with the reason', async () => {
    const final = await runHeadlessCommand(base('$ ls', 'shell'), { execute: async () => '[TOOL ERROR] denied', toolCtx: ctx, allTools: [] })
    expect(final.status).toBe('blocked')
    expect(final.notice).toContain('denied')
  })
  it('runs /swarm on the swarm engine with no hosted key', async () => {
    const swarm = vi.fn(async () => ({ ok: true, text: 'Combined report', provider: 'nexus-intelligence', model: 'nexus' }))
    const final = await runHeadlessCommand(base('/swarm find the warning and where it is shown', 'swarm'), {
      execute: async () => '', toolCtx: ctx, allTools: [], engines: { swarm: swarm as never },
    })
    expect(swarm).toHaveBeenCalledWith('find the warning and where it is shown', expect.objectContaining({ active: 'nexus-intelligence', keys: {} }))
    expect(final).toMatchObject({ status: 'complete', text: 'Combined report', provider: 'nexus-intelligence' })
  })
  it('passes the attached picture to /osint', async () => {
    const osint = vi.fn(async () => ({ ok: true, text: 'Image report' }))
    await runHeadlessCommand(base('/osint', 'osint', { imageUrl: 'data:image/png;base64,AAAA' }), {
      execute: async () => '', toolCtx: ctx, allTools: [], engines: { osint: osint as never },
    })
    expect(osint).toHaveBeenCalledWith(expect.any(String), 'image', expect.objectContaining({ imageUrl: 'data:image/png;base64,AAAA' }))
  })
  it('/sculpt uses the sculpt key state the page had, not the runner storage', async () => {
    const sculpt = vi.fn(async (_cmd: unknown, _run: unknown, unlocked: boolean) => ({ ok: unlocked, text: unlocked ? 'opened PR' : 'locked', steps: [] }))
    const final = await runHeadlessCommand(base('/sculpt src/lib/elapsed.ts show milliseconds', 'sculpt', { sculptUnlocked: true }), {
      execute: async () => '', toolCtx: ctx, allTools: [], engines: { sculpt: sculpt as never },
    })
    expect(sculpt.mock.calls[0][2]).toBe(true)
    expect(final.status).toBe('complete')
  })
  it('an engine that throws ends BLOCKED, never an unhandled crash', async () => {
    const final = await runHeadlessCommand(base('a fight simulation', 'simulation'), {
      execute: async () => '', toolCtx: ctx, allTools: [], engines: { simulation: (async () => { throw new Error('boom') }) as never },
    })
    expect(final.status).toBe('blocked')
    expect(final.text).toContain('boom')
  })
})
