// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
//
// The Query Runner's command agents (owner order 2026-12-13: "every single query picked up by the query runner …
// image, coding, whatever … if not, make a series of agents"). A typed command (/swarm, /osint, a fight simulation,
// /sculpt and /patch, /qwen, a shell line, a direct tool call, a live-data question) runs here with the SAME engine the
// page uses (swarmRunner, osintRunner, simulationRunner, sculptCommand, executeTool), so a command does not behave
// differently in the background. Every tool call still goes through executeTool and Guardian; nobody is at the page
// to co-sign, so a call that needs a co-sign is refused, never assumed.

import type { ToolCall, ToolContext, ToolDef } from '../forgeTools'
import { extractExplicitShellCommand, extractExplicitToolCall, isExplicitToolRequest } from '../codingAgentRuntime'
import { buildLiveAnswerTask, buildSearchSummaryTask, cleanSearchDisplay, extractQwenAnswer, groundedLiveAnswer } from '../liveAnswer'
import { routeLiveDataQuestion } from '../liveDataRouting'
import { formatOsintProgress, parseOsintCommand } from '../osint'
import { runOsintRequest } from '../osintRunner'
import { parseDirectQwenCommand } from '../qwenCommand'
import { withResponseLanguage } from '../responseLanguage'
import { parseSculptCommand, runSculptCommand } from '../sculptCommand'
import { runSimulationRequest } from '../simulationRunner'
import { parseSwarmCommand } from '../swarm'
import { runSwarmRequest } from '../swarmRunner'
import { isToolFailureOutput } from '../toolOutcome'
import { excerpt, type QueryRunFinal, type QueryRunRequest, type QueryRunStep, type QueryRunToolResult } from './protocol'

type Execute = (call: ToolCall, ctx: ToolContext) => Promise<string>

export interface CommandDeps {
  execute: Execute
  /** The runner's tool context (the owner's token, Guardian posture, sculpt key state, no co-sign). */
  toolCtx: ToolContext
  /** Every tool, attribution contract applied (the page's ATTRIBUTED_TOOLS), for the agents a command spawns. */
  allTools: ToolDef[]
  onStep?: (step: QueryRunStep) => Promise<void> | void
  signal?: AbortSignal
  now?: () => number
  /** Test seams; the runner leaves them unset. */
  engines?: Partial<{ swarm: typeof runSwarmRequest; osint: typeof runOsintRequest; simulation: typeof runSimulationRequest; sculpt: typeof runSculptCommand }>
}

interface Outcome { ok: boolean; text: string; provider?: string; model?: string }

export async function runHeadlessCommand(request: QueryRunRequest, deps: CommandDeps): Promise<QueryRunFinal> {
  const now = deps.now ?? Date.now
  const startedAt = new Date(now()).toISOString()
  const prompt = request.question
  const results: QueryRunToolResult[] = []
  let stepNo = 0
  const emit = async (step: Omit<QueryRunStep, 'n' | 'at'>) => {
    stepNo += 1
    try { await deps.onStep?.({ n: stepNo, at: new Date(now()).toISOString(), ...step }) } catch { /* a step log failure must not stop the command */ }
  }
  /** One tool call, logged as a step and kept for the final record. */
  const run = async (call: ToolCall, ctx: ToolContext = deps.toolCtx): Promise<string> => {
    const started = now()
    const output = await deps.execute(call, { ...ctx, signal: deps.signal })
    const ok = !isToolFailureOutput(output)
    results.push({ name: call.name, ok, output })
    await emit({ kind: 'tool', tool: call.name, input: excerpt(JSON.stringify(call.input ?? {}), 300), ok, output: excerpt(output, 600), durationMs: now() - started })
    return output
  }
  const operatorCtx: ToolContext = { ...deps.toolCtx, actor: 'operator', actingProvider: 'operator' }
  const engines = { swarm: runSwarmRequest, osint: runOsintRequest, simulation: runSimulationRequest, sculpt: runSculptCommand, ...deps.engines }
  const hosted = {
    active: request.provider,
    // No hosted key travels to the runner: the engines choose Nexus (their default) unless a keyless provider is named.
    keys: {},
    models: {},
    allTools: deps.allTools,
    toolCtx: deps.toolCtx,
    signal: deps.signal,
  }
  const agentNote = (kind: string) => (event: { phase: 'start' | 'end'; result?: { agent: { role: string }; status: string } }) => {
    if (event.phase === 'end' && event.result) void emit({ kind: 'note', text: `${kind} agent "${event.result.agent.role}" ${event.result.status}` })
  }

  let outcome: Outcome
  try {
    switch (request.command) {
      case 'qwen': {
        const question = parseDirectQwenCommand(prompt)?.question ?? ''
        const output = await run({ id: `direct-qwen-${now()}`, name: 'ask_qwen', input: { question: withResponseLanguage(question, request.responseLanguage ?? '') } })
        outcome = { ok: !isToolFailureOutput(output), text: output, provider: 'GitHub Actions', model: 'Qwen3-8B workflow dispatch' }
        break
      }
      case 'swarm': {
        const parsed = parseSwarmCommand(prompt)
        if (parsed?.kind !== 'run') throw new Error('not a /swarm task')
        await emit({ kind: 'note', text: 'Swarm: planning the agents' })
        outcome = await engines.swarm(parsed.task, { ...hosted, onAgent: agentNote('Swarm') })
        break
      }
      case 'osint': {
        const parsed = parseOsintCommand(prompt, { hasImage: Boolean(request.imageUrl) })
        if (parsed?.kind !== 'run') throw new Error('not an /osint target')
        outcome = await engines.osint(parsed.target, parsed.targetType, {
          ...hosted,
          imageUrl: request.imageUrl,
          onStage: (progress, route) => { void emit({ kind: 'note', text: formatOsintProgress(parsed.target, progress, route.workflowRoute) }) },
          onAgent: agentNote('OSINT'),
        })
        break
      }
      case 'simulation': {
        await emit({ kind: 'note', text: 'Simulation: researching both sides' })
        outcome = await engines.simulation(prompt, hosted)
        break
      }
      case 'sculpt': {
        const parsed = parseSculptCommand(prompt)
        if (!parsed || parsed.kind === 'usage') throw new Error('not a /sculpt or /patch command')
        const sculpt = await engines.sculpt(parsed, call => run(call, { ...deps.toolCtx, actor: 'operator', actingProvider: call.name === 'shell_patch' ? 'operator' : 'qwen' }), Boolean(request.sculptUnlocked))
        outcome = { ok: sculpt.ok, text: sculpt.text }
        break
      }
      case 'shell': {
        const command = extractExplicitShellCommand(prompt)
        if (!command) throw new Error('no shell command in the message')
        const output = await run({ id: `direct-shell-${now()}`, name: 'shell_exec', input: { command, working_directory: '.' } }, operatorCtx)
        outcome = { ok: !isToolFailureOutput(output), text: output }
        break
      }
      case 'tool': {
        outcome = await runDirectTool(prompt, run, operatorCtx, deps, now)
        break
      }
      default:
        throw new Error(`unknown command ${String(request.command)}`)
    }
  } catch (error) {
    outcome = { ok: false, text: `The ${request.command ?? ''} command failed in the background runner: ${error instanceof Error ? error.message : String(error)}` }
  }
  if (deps.signal?.aborted) {
    return { status: 'stopped', text: outcome.text, provider: outcome.provider ?? 'ForgeClaw', model: outcome.model ?? request.command ?? '', notice: 'The run was stopped before it finished.', steps: stepNo, toolResults: results, startedAt, endedAt: new Date(now()).toISOString() }
  }
  return {
    status: outcome.ok ? 'complete' : 'blocked',
    text: outcome.text,
    provider: outcome.provider ?? 'ForgeClaw',
    model: outcome.model ?? (request.command === 'tool' || request.command === 'shell' ? 'direct tool dispatch' : `/${request.command}`),
    notice: outcome.ok ? '' : excerpt(outcome.text, 300),
    steps: stepNo,
    toolResults: results,
    startedAt,
    endedAt: new Date(now()).toISOString(),
  }
}

/** A typed tool call, or a live-data question routed to its tool; a web search is answered from its hits, as in the page. */
async function runDirectTool(
  prompt: string, run: (call: ToolCall, ctx?: ToolContext) => Promise<string>,
  operatorCtx: ToolContext, deps: CommandDeps, now: () => number,
): Promise<Outcome> {
  const typed = isExplicitToolRequest(prompt) ? extractExplicitToolCall(prompt) : null
  const live = typed ? null : routeLiveDataQuestion(prompt)
  const explicit = typed ?? live
  if (!explicit) throw new Error('no tool call in the message')
  // A malformed call is reported with its usage and never executed.
  if (explicit.error) return { ok: false, text: explicit.error }
  const call: ToolCall = { id: `direct-tool-${now()}`, name: explicit.name, input: explicit.input }
  const raw = await run(call, operatorCtx)
  const failed = isToolFailureOutput(raw)
  if (failed || call.name !== 'web_search') {
    const shown = explicit.notes?.length && !live && call.name !== 'web_search' ? `[parser note: ${explicit.notes.join('; ')}]\n${raw}` : raw
    return { ok: !failed, text: shown, provider: 'ForgeClaw', model: 'direct tool dispatch' }
  }
  // One qwen_reason hop reads the hits and answers; an answer naming anything the hits never mention is withheld.
  try {
    const query = typeof call.input?.query === 'string' ? call.input.query : ''
    const task = live || !query ? buildLiveAnswerTask(prompt, raw) : buildSearchSummaryTask(query, raw)
    const synth = await run({ id: `live-answer-${now()}`, name: 'qwen_reason', input: { task, nexus_learn: false } }, { ...deps.toolCtx, actor: 'operator' })
    const drafted = isToolFailureOutput(synth) ? '' : extractQwenAnswer(synth)
    const answer = groundedLiveAnswer(drafted, raw)
    if (answer) return { ok: true, text: answer, provider: 'ForgeClaw', model: 'Qwen/Qwen3-8B' }
  } catch { /* fall through to the hit list */ }
  return { ok: true, text: cleanSearchDisplay(raw), provider: 'ForgeClaw', model: 'direct tool dispatch' }
}
