// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.

import { PROVIDERS } from './modelProviders'
import type { ProviderId } from './modelProviders'
import { runSubAgent } from './managedAgent'
import type { ToolContext, ToolDef } from './forgeTools'
import { executeTool } from './forgeTools'
import { pickSimulationProvider, type HostedId } from './fightSimulation'
import { askRunModel } from './runModel'
import {
  osintChildSystemPrompt, formatOsint, OSINT_PLANNER_SYSTEM, osintImageTask, osintPlannerTask, parseOsintPlan,
  OSINT_SYNTHESIS_SYSTEM, osintSynthesisTask, type OsintChildResult, type OsintStage, type OsintTargetType,
} from './osint'
import { isSendableImage } from './imageInput'

export interface OsintRequestDeps {
  active: string
  keys: Partial<Record<HostedId, string>>
  models: Partial<Record<HostedId, string>>
  allTools: ToolDef[]
  toolCtx: ToolContext
  /** The message's attached image (data URL or https), when the /osint message carried one. */
  imageUrl?: string
  signal?: AbortSignal
  onAgent?: (event: { phase: 'start' | 'end'; index: number; provider: string; model: string; result?: OsintChildResult }) => void
  /** Called as each step starts (and as each agent returns), so the caller can show where a minutes-long pass is. */
  onStage?: (progress: OsintStage, route: { workflowRoute: boolean }) => void
  runSubAgentFn?: typeof runSubAgent
  callProviderFn?: typeof import('./modelProviders').callProvider
  executeToolFn?: typeof executeTool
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
  const subAgent = deps.runSubAgentFn ?? runSubAgent
  const ask = (system: string, task: string, maxTokens: number) => askRunModel(choice, system, task, maxTokens, deps)
  const providerId = choice.provider as ProviderId
  const label = `${PROVIDERS[providerId]?.name ?? choice.provider} · ${choice.model || 'default model'}`
  const attributed = { provider: choice.provider, model: choice.model }
  const stage = (progress: OsintStage) => { try { deps.onStage?.(progress, { workflowRoute: choice.provider === 'qwen' }) } catch { /* a progress display must never stop the pass */ } }

  // Image analysis uses the existing GitHub Actions vision workflow rather than the selected
  // text provider. This keeps the path keyless for Qwen/Nexus and makes failures explicit.
  let imageAnalysis: string | null = null
  let imageError: string | undefined
  if (deps.imageUrl) {
    if (!isSendableImage(deps.imageUrl)) {
      imageError = 'the attached image is not in a format the vision workflow can receive'
    } else {
      stage({ stage: 'image' })
      try {
        const analyze = deps.executeToolFn ?? executeTool
        imageAnalysis = (await analyze({
          id: `osint-image-${Date.now()}`,
          name: 'analyze_image',
          input: {
            image_url: deps.imageUrl.startsWith('https://') ? deps.imageUrl : 'attached',
            prompt: osintImageTask(target, targetType),
          },
        }, { ...deps.toolCtx, signal: deps.signal, actor: 'operator', actingProvider: providerId })).trim() || null
        if (!imageAnalysis) imageError = 'the vision workflow returned no image analysis'
      } catch (error) {
        imageError = `the image analysis step failed (${error instanceof Error ? error.message : String(error)})`
      }
    }
    if (imageError && targetType === 'image') {
      return { ok: false, text: formatOsint({ target, targetType, results: [], synthesis: null, imageError }, label), ...attributed, results: [] }
    }
  }

  stage({ stage: 'plan' })
  const planReply = await ask(OSINT_PLANNER_SYSTEM, osintPlannerTask(target, targetType, imageAnalysis), PLAN_MAX_TOKENS)
  const plan = parseOsintPlan(planReply)
  if (!plan.ok) return { ok: false, text: `No OSINT pass was run: ${plan.reason}. Planned by ${label}; no agent was started.`, ...attributed }

  let agentsDone = 0
  stage({ stage: 'agents', total: plan.agents.length, done: 0 })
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
    stage({ stage: 'agents', total: plan.agents.length, done: ++agentsDone })
    return result
  }))

  const returned = results.filter(result => result.status === 'returned')
  if (returned.length === 0) return { ok: false, text: formatOsint({ target, targetType, results, synthesis: null, imageAnalysis, imageError }, label), ...attributed, results }
  let synthesis: string | null = null
  let synthesisError: string | undefined
  stage({ stage: 'synthesis' })
  try {
    synthesis = (await ask(OSINT_SYNTHESIS_SYSTEM, osintSynthesisTask(target, targetType, results, imageAnalysis), SYNTHESIS_MAX_TOKENS)).trim() || null
    if (!synthesis) synthesisError = 'the synthesis step returned nothing'
  } catch (error) {
    synthesisError = `the synthesis step failed (${error instanceof Error ? error.message : String(error)})`
  }
  const ok = synthesis !== null && returned.length === results.length
  return { ok, text: formatOsint({ target, targetType, results, synthesis, synthesisError, imageAnalysis, imageError }, label), ...attributed, results }
}
