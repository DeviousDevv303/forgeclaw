// @vitest-environment node
// A sub-agent under the Qwen route (owner ruling 2026-12-12: simulation, swarm and OSINT run where Nexus sends its answers) must
// dispatch through the router, never the raw adapter (which throws by design), and must only be offered the transport it needs.
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./ai/nexusAgentTransport', () => ({ callNexusViaRouter: vi.fn(), callQwenViaRouter: vi.fn() }))

import { callQwenViaRouter } from './ai/nexusAgentTransport'
import { runSubAgent } from './managedAgent'
import { FORGE_TOOLS } from './forgeTools'
import type { ToolDef } from './forgeTools'

const mockedQwen = vi.mocked(callQwenViaRouter)
const names = (tools: ToolDef[]) => tools.map(t => t.name).sort()

describe('runSubAgent under the Qwen route', () => {
  beforeEach(() => {
    mockedQwen.mockReset()
    mockedQwen.mockResolvedValue({ text: 'answer from qwen', provider: 'qwen', model: 'qwen3-8b' })
  })

  it('a tool-less turn (planner, persona, synthesis) goes through the router with qwen_reason only', async () => {
    const text = await runSubAgent('You split one task.', 'the task', [], 'qwen', 'qwen3-8b', '', FORGE_TOOLS, {} as never)
    expect(text).toBe('answer from qwen')
    expect(mockedQwen).toHaveBeenCalledTimes(1)
    expect(mockedQwen.mock.calls[0][0]).toBe('qwen')
    expect(names(mockedQwen.mock.calls[0][6])).toEqual(['qwen_reason'])
  })

  it('an agent granted web search reaches the web through the read-only deep_research step', async () => {
    await runSubAgent('You are one OSINT lane.', 'Search public pages for example.org', ['web_search'], 'qwen', 'qwen3-8b', '', FORGE_TOOLS, {} as never)
    expect(names(mockedQwen.mock.calls[0][6])).toEqual(['deep_research', 'qwen_reason', 'web_search'])
  })

  it('an agent without web tools is not handed deep_research', async () => {
    await runSubAgent('You read files.', 'Read src/App.tsx', ['github_read_file'], 'corpus', 'qwen3-8b', '', FORGE_TOOLS, {} as never)
    expect(names(mockedQwen.mock.calls[0][6])).toEqual(['github_read_file', 'qwen_reason'])
  })
})
