import { describe, expect, it, vi } from 'vitest'
import { runOsintRequest } from './osintRunner'
import { OSINT_SYNTHESIS_SYSTEM, formatOsintProgress, type OsintStage } from './osint'
import type { ToolContext, ToolDef } from './forgeTools'
import type { CallResult } from './modelProviders'

const context = { ghToken: '', ghOwner: '', ghRepo: '' } as ToolContext
const tools = [
  { name: 'web_search', description: 'search', parameters: {} },
  { name: 'http_fetch', description: 'fetch', parameters: {} },
] as ToolDef[]

describe('runOsintRequest', () => {
  it('plans, runs children in parallel with GET-only context, and synthesizes on the hosted provider', async () => {
    const calls: string[] = []
    const plan = JSON.stringify({ agents: [
      { role: 'searcher', task: 'Search public pages for the target and report URLs.', tools: ['web_search'] },
      { role: 'reader', task: 'Fetch public pages for the target and report URLs.', tools: ['http_fetch', 'shell_exec'] },
    ] })
    const callProviderFn = vi.fn(async (...args: Parameters<typeof import('./modelProviders').callProvider>): Promise<CallResult> => {
      const system = args[2]
      calls.push(system)
      return { provider: 'moonshot', model: 'kimi-test', text: system.includes('split one OSINT target') ? plan : 'CONFIRMED FINDING: Public page fetched https://example.org/target.' }
    })
    const runSubAgentFn = vi.fn(async (_system: string, task: string, allowedTools: string[] | undefined, _provider: string, _model: string, _key: string, _allTools: ToolDef[], childCtx: ToolContext) => {
      expect(childCtx.readOnlyHttpGet).toBe(true)
      expect(childCtx.spawnAgent).toBeUndefined()
      expect(allowedTools).not.toContain('shell_exec')
      return `CLAIM: Search result for ${task} https://example.org/search`
    })

    const result = await runOsintRequest('example.org', 'domain-ip', {
      active: 'moonshot', keys: { moonshot: 'sk-test' }, models: { moonshot: 'kimi-test' },
      allTools: tools, toolCtx: context, runSubAgentFn, callProviderFn,
    })
    expect(result.ok).toBe(true)
    expect(result.provider).toBe('moonshot')
    expect(result.model).toBe('kimi-test')
    expect(result.text).toContain('OSINT report: example.org')
    expect(result.text).toContain('Evidence labels are enforced')
    expect(runSubAgentFn).toHaveBeenCalledTimes(2)
    expect(callProviderFn).toHaveBeenCalledTimes(2)
    expect(calls.some(system => system.includes('combine read-only OSINT'))).toBe(true)
    expect(result.results?.[1].agent.droppedTools).toEqual(['shell_exec'])
  })

  it('under Nexus (the default) never calls a hosted provider: planner, agents and synthesis all run on the Qwen route', async () => {
    const callProviderFn = vi.fn()
    const plan = JSON.stringify({ agents: [
      { role: 'searcher', task: 'Search public pages for the target and report URLs.', tools: ['web_search'] },
      { role: 'reader', task: 'Fetch public pages for the target and report URLs.', tools: ['http_fetch'] },
    ] })
    const runSubAgentFn = vi.fn(async (...args: unknown[]) => String(args[0]).includes('split one OSINT target') ? plan : args[0] === OSINT_SYNTHESIS_SYSTEM ? 'Combined.' : 'CONFIRMED FINDING: x')
    const result = await runOsintRequest('example.org', 'domain-ip', {
      active: 'nexus-intelligence', keys: { moonshot: 'sk-stale' }, models: { moonshot: 'kimi-test' }, allTools: tools, toolCtx: context, callProviderFn, runSubAgentFn: runSubAgentFn as never,
    })
    expect(callProviderFn).not.toHaveBeenCalled()
    expect(result.provider).toBe('qwen')
    expect(result.ok).toBe(true)
    expect(runSubAgentFn).toHaveBeenCalledTimes(4)
    for (const call of runSubAgentFn.mock.calls) {
      expect(call[3]).toBe('qwen')
      expect(call[5]).toBe('')
    }
  })

  it('reports each step as it starts on the Qwen route, so a minutes-long pass never reads as a hang', async () => {
    const plan = JSON.stringify({ agents: [
      { role: 'searcher', task: 'Search public pages for the target and report URLs.', tools: ['web_search'] },
      { role: 'reader', task: 'Fetch public pages for the target and report URLs.', tools: ['http_fetch'] },
    ] })
    const runSubAgentFn = vi.fn(async (...args: unknown[]) => String(args[0]).includes('split one OSINT target') ? plan : args[0] === OSINT_SYNTHESIS_SYSTEM ? 'Combined.' : 'CONFIRMED FINDING: x')
    const seen: Array<{ progress: OsintStage; workflowRoute: boolean }> = []
    const result = await runOsintRequest('example.org', 'domain-ip', {
      active: 'nexus-intelligence', keys: {}, models: {}, allTools: tools, toolCtx: context, runSubAgentFn: runSubAgentFn as never,
      onStage: (progress, route) => { seen.push({ progress, workflowRoute: route.workflowRoute }) },
    })
    expect(result.ok).toBe(true)
    expect(seen.map(s => s.progress)).toEqual([
      { stage: 'plan' },
      { stage: 'agents', total: 2, done: 0 },
      { stage: 'agents', total: 2, done: 1 },
      { stage: 'agents', total: 2, done: 2 },
      { stage: 'synthesis' },
    ])
    expect(seen.every(s => s.workflowRoute)).toBe(true)
  })

  it('a throwing progress callback never stops the pass, and a keyed hosted provider is not the workflow route', async () => {
    const plan = JSON.stringify({ agents: [
      { role: 'searcher', task: 'Search public pages for the target and report URLs.', tools: ['web_search'] },
      { role: 'reader', task: 'Fetch public pages for the target and report URLs.', tools: ['http_fetch'] },
    ] })
    const callProviderFn = vi.fn(async (...args: Parameters<typeof import('./modelProviders').callProvider>): Promise<CallResult> =>
      ({ provider: 'moonshot', model: 'kimi-test', text: args[2].includes('split one OSINT target') ? plan : 'Combined.' }))
    const routes: boolean[] = []
    const result = await runOsintRequest('example.org', 'domain-ip', {
      active: 'moonshot', keys: { moonshot: 'sk-live' }, models: { moonshot: 'kimi-test' }, allTools: tools, toolCtx: context,
      callProviderFn, runSubAgentFn: (async () => 'CLAIM: x https://example.org') as never,
      onStage: (_progress, route) => { routes.push(route.workflowRoute); throw new Error('render failed') },
    })
    expect(result.ok).toBe(true)
    expect(routes.length).toBe(5)
    expect(routes.every(r => r === false)).toBe(true)
  })

  it('formats the in-progress text with the step and, on the workflow route, the expected duration', () => {
    const qwen = formatOsintProgress('example.org', { stage: 'agents', total: 3, done: 1 }, true)
    expect(qwen).toContain('OSINT pass on example.org')
    expect(qwen).toContain('1 of 3 returned')
    expect(qwen).toContain('10–20 minutes')
    expect(qwen).toContain('STOP')
    const hosted = formatOsintProgress('example.org', { stage: 'image' }, false)
    expect(hosted).toContain('Analyzing the attached image')
    expect(hosted).not.toContain('GitHub Actions')
  })

  const IMAGE_URL = 'https://example.org/profile-shot.png'
  const planJson = JSON.stringify({ agents: [
    { role: 'searcher', task: 'Search public pages for the target and report URLs.', tools: ['web_search'] },
    { role: 'reader', task: 'Fetch public pages for the target and report URLs.', tools: ['http_fetch'] },
  ] })
  const subAgentOk = async () => 'CLAIM: Search snippet for the target https://example.org/search'

  it('analyzes an attached image first and feeds the analysis to the planner and the report', async () => {
    let plannerBrief = ''
    let visionImageUrl: string | undefined
    const executeToolFn = vi.fn(async (call: { input: Record<string, unknown> }) => {
      visionImageUrl = String(call.input.image_url)
      return 'Visible text: @alice. Screenshot of a profile page. Identifiers: @alice'
    })
    const callProviderFn = vi.fn(async (...args: Parameters<typeof import('./modelProviders').callProvider>): Promise<CallResult> => {
      const system = args[2]
      const messages = args[3] as Array<{ content: string }>
      if (system.includes('split one OSINT target')) {
        plannerBrief = messages[0].content
        return { provider: 'moonshot', model: 'kimi-test', text: planJson }
      }
      return { provider: 'moonshot', model: 'kimi-test', text: 'CONFIRMED FINDING: Public page fetched https://example.org/target.' }
    })
    const runSubAgentFn = vi.fn(subAgentOk)

    const result = await runOsintRequest('@alice', 'username', {
      active: 'moonshot', keys: { moonshot: 'sk-test' }, models: { moonshot: 'kimi-test' },
      allTools: tools, toolCtx: context, imageUrl: IMAGE_URL, runSubAgentFn, callProviderFn, executeToolFn: executeToolFn as never,
    })
    expect(result.ok).toBe(true)
    expect(visionImageUrl).toBe(IMAGE_URL)
    expect(plannerBrief).toContain('Attached image analysis')
    expect(plannerBrief).toContain('Visible text: @alice')
    expect(result.text).toContain('Attached image analysis (user-supplied image, analyzed directly by the hosted model):')
    expect(result.text).toContain('Visible text: @alice')
    expect(callProviderFn).toHaveBeenCalledTimes(2)
    expect(executeToolFn).toHaveBeenCalledTimes(1)
    expect(runSubAgentFn).toHaveBeenCalledTimes(2)
  })

  it('fails an image-only pass legibly when the vision step fails, without starting agents', async () => {
    const executeToolFn = vi.fn(async () => { throw new Error('vision boom') })
    const callProviderFn = vi.fn(async (): Promise<CallResult> => ({
      provider: 'moonshot', model: 'kimi-test', text: planJson,
    }))
    const runSubAgentFn = vi.fn(subAgentOk)

    const result = await runOsintRequest('attached image', 'image', {
      active: 'nexus-intelligence', keys: { moonshot: 'sk-test' }, models: { moonshot: 'kimi-test' },
      allTools: tools, toolCtx: context, imageUrl: IMAGE_URL, runSubAgentFn, callProviderFn, executeToolFn: executeToolFn as never,
    })
    expect(result.ok).toBe(false)
    expect(result.text).toContain('Attached image analysis FAILED: the image analysis step failed (vision boom)')
    expect(runSubAgentFn).not.toHaveBeenCalled()
    expect(callProviderFn).not.toHaveBeenCalled()
  })

  it('still completes a text-target pass when the image analysis fails, and says so in the report', async () => {
    const executeToolFn = vi.fn(async () => { throw new Error('vision boom') })
    const callProviderFn = vi.fn(async (...args: Parameters<typeof import('./modelProviders').callProvider>): Promise<CallResult> => {
      const system = args[2]
      if (system.includes('split one OSINT target')) return { provider: 'moonshot', model: 'kimi-test', text: planJson }
      return { provider: 'moonshot', model: 'kimi-test', text: 'CONFIRMED FINDING: Public page fetched https://example.org/target.' }
    })
    const runSubAgentFn = vi.fn(subAgentOk)

    const result = await runOsintRequest('example.org', 'domain-ip', {
      active: 'moonshot', keys: { moonshot: 'sk-test' }, models: { moonshot: 'kimi-test' },
      allTools: tools, toolCtx: context, imageUrl: IMAGE_URL, runSubAgentFn, callProviderFn, executeToolFn: executeToolFn as never,
    })
    expect(result.ok).toBe(true)
    expect(result.text).toContain('Attached image analysis FAILED: the image analysis step failed (vision boom)')
    expect(runSubAgentFn).toHaveBeenCalledTimes(2)
  })
})
