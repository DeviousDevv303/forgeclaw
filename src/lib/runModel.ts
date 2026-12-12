// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.

import { callProvider } from './modelProviders'
import { runSubAgent } from './managedAgent'
import type { ToolContext, ToolDef } from './forgeTools'
import type { HostedChoice } from './fightSimulation'

/**
 * One model turn with no tools (a planner, a persona, a synthesis). A hosted provider is called directly. The Qwen route cannot be
 * called directly — its adapter throws by design and every turn is a qwen_reason workflow dispatch — so the turn runs through the
 * sub-agent loop with no tools of its own, which drives the router's dispatch state machine through the normal tool path.
 */
export async function askRunModel(
  choice: HostedChoice, system: string, task: string, maxTokens: number,
  deps: { signal?: AbortSignal; allTools: ToolDef[]; toolCtx: ToolContext; callProviderFn?: typeof callProvider; runSubAgentFn?: typeof runSubAgent },
): Promise<string> {
  if (choice.provider === 'qwen') {
    const subAgent = deps.runSubAgentFn ?? runSubAgent
    return subAgent(system, task, [], 'qwen', choice.model, choice.apiKey, deps.allTools, { ...deps.toolCtx, signal: deps.signal, spawnAgent: undefined })
  }
  const call = deps.callProviderFn ?? callProvider
  return (await call(choice.provider, choice.model, system, [{ role: 'user', content: task }], choice.apiKey, { signal: deps.signal, maxTokens })).text
}
