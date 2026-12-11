// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.

import { callProvider, PROVIDERS } from './modelProviders'
import type { ProviderId } from './modelProviders'
import { runSubAgent } from './managedAgent'
import type { ToolContext, ToolDef } from './forgeTools'
import { pickSimulationProvider, type HostedId } from './fightSimulation'
import {
  osintChildSystemPrompt, formatOsint, OSINT_NEEDS_KEY_NOTICE, OSINT_PLANNER_SYSTEM, osintPlannerTask, parseOsintPlan,
  OSINT_SYNTHESIS_SYSTEM, osintSynthesisTask, type OsintChildResult, type OsintTargetType,
} from './osint'

export interface OsintRequestDeps {
  active: string
  keys: Partial<Record<HostedId, string>>
  models: Partial<Record<HostedId, string>>
  allTools: ToolDef[]
  toolCtx: ToolContext
  signal?: AbortSignal
  onAgent?: (event: { phase: 'start' | 'end'; index: number; provider: string; model: string; result?: OsintChildResult }) => void
  runSubAgentFn?: typeof runSubAgent
  callProviderFn?: typeof callProvider
}

export interface OsintRequestResult {
  ok: boolean
  text: string
  provider?: string
  model?: string
  results?: OsintChildResult[]
}

const PLAN_MAX_TOKENS = 900
const SYNTHESIS_MAX_TOKENS = 900

export async function runOsintRequest(target: string, targetType: OsintTargetType, deps: OsintRequestDeps): Promise<OsintRequestResult> {
  const choice = pickSimulationProvider({ active: deps.active, keys: deps.keys, models: deps.models })
  if (!choice) return { ok: false, text: OSINT_NEEDS_KEY_NOTICE }
  const subAgent = deps.runSubAgentFn ?? runSubAgent
  const call = deps.callProviderFn ?? callProvider
  const providerId = choice.provider as ProviderId
  const label = `${PROVIDERS[providerId]?.name ?? choice.provider} · ${choice.model || 'default model'}`
  const attributed = { provider: choice.provider, model: choice.model }

  const planReply = (await call(providerId, choice.model, OSINT_PLANNER_SYSTEM, [{ role: 'user', content: osintPlannerTask(target, targetType) }], choice.apiKey, { signal: deps.signal, maxTokens: PLAN_MAX_TOKENS })).text
  const plan = parseOsintPlan(planReply)
  if (!plan.ok) return { ok: false, text: `No OSINT pass was run: ${plan.reason}. Planned by ${label}; no agent was started.`, ...attributed }

  const results = await Promise.all(plan.agents.map(async (agent, index): Promise<OsintChildResult> => {
    deps.onAgent?.({ phase: 'start', index, ...attributed })
    let result: OsintChildResult
    try {
      const text = await subAgent(
        osintChildSystemPrompt(agent), agent.task, agent.tools, providerId, choice.model, choice.apiKey, deps.allTools,
        { ...deps.toolCtx, signal: deps.signal, spawnAgent: undefined, readOnlyHttpGet: true },
      )
      result = text.trim() ? { agent, status: 'returned', text: text.trim() } : { agent, status: 'failed', text: 'the agent returned nothing' }
    } catch (error) {
      result = { agent, status: 'failed', text: error instanceof Error ? error.message : String(error) }
    }
    deps.onAgent?.({ phase: 'end', index, ...attributed, result })
    return result
  }))

  const returned = results.filter(result => result.status === 'returned')
  if (returned.length === 0) return { ok: false, text: formatOsint({ target, targetType, results, synthesis: null }, label), ...attributed, results }
  let synthesis: string | null = null
  let synthesisError: string | undefined
  try {
    synthesis = (await call(providerId, choice.model, OSINT_SYNTHESIS_SYSTEM, [{ role: 'user', content: osintSynthesisTask(target, targetType, results) }], choice.apiKey, { signal: deps.signal, maxTokens: SYNTHESIS_MAX_TOKENS })).text.trim() || null
    if (!synthesis) synthesisError = 'the synthesis step returned nothing'
  } catch (error) {
    synthesisError = `the synthesis step failed (${error instanceof Error ? error.message : String(error)})`
  }
  const ok = synthesis !== null && returned.length === results.length
  return { ok, text: formatOsint({ target, targetType, results, synthesis, synthesisError }, label), ...attributed, results }
}
