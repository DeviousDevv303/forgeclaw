// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
import type { ToolCall, ToolContext, ToolDef } from './forgeTools'
import { executeTool } from './forgeTools'
import { callProvider, modelSupportsTools } from './modelProviders'
import type { ChatMessage, ProviderId } from './modelProviders'
import {
  injectToolSchemaWithinBudget,
  parseManualToolCalls,
  stripToolSyntax,
  toToolCalls,
} from './ai/manualToolMode'
import { boundPrefixByBudget, conservativeTokenCount } from './ai/nexusContext'
import { callNexusViaRouter, callQwenViaRouter } from './ai/nexusAgentTransport'

/** Tools that search or read the public web; under the Qwen route they are served by the router's deep_research step. */
const WEB_SEARCH_TOOLS: ReadonlySet<string> = new Set(['web_search', 'http_fetch', 'http_get', 'espn_fight_stats'])
import { toolCallRefusal } from './toolExposure'
import { isToolFailureOutput } from './toolOutcome'
import { recordCorrections, reviewToolCall, withNextStep } from './toolExperts'

// ─── Agent capability profiles ───────────────────────────────────────────────
// The runtime — not an agent's system prompt — decides which tools an agent may
// reach. A saved agent is filtered here before any tool description is handed to
// a provider, so a prompt that claims extra authority gains nothing.

export type AgentCapability = 'chat' | 'coding-readonly' | 'coding'

/** Tools that change repository state, spend external quota, or execute code. */
export const WRITE_TOOL_NAMES: ReadonlySet<string> = new Set([
  'github_write_file',
  'github_publish_site',
  'github_create_repo',
  'github_build_site',
  'sculpt_self',
  'shell_patch',
  'github_merge_pr',
  'github_create_issue',
  'github_run_workflow',
  'shell_exec',
  'browser_run',
  // Spawning is write-class: the child receives a caller-chosen tool list and
  // can be directed to write through it, so a read-only agent must never hold
  // the power to delegate its way past its own profile.
  'spawn_agent',
  'send_whatsapp',
  'gmail_send',
  'calendar_create',
])

/**
 * Priority order for repository work, highest value first. Order matters: a
 * browser-local provider has a small prompt budget, so the tools that establish
 * repository truth must be offered before optional ones. Inspection and
 * verification precede writes, which is also the safe sequence for a change.
 */
export const CODING_TOOL_ORDER: readonly string[] = [
  'qwen_reason',
  'ask_qwen',
  // The Nexus Intelligence dispatch tool, beside the Qwen reason tools: a coding-classified turn
  // under the Nexus provider is rebuilt from this list, and without nexus_reason in it the router
  // fails that turn with nexus-not-dispatched exactly as the chat path did.
  'nexus_reason',
  // Delegation, beside the other dispatch tools: the executor has always
  // supported spawn_agent (forgeTools), but it was missing from this order,
  // so no coding turn was ever offered it. Write-classified above, so the
  // read-only profile still excludes it.
  'spawn_agent',
  'github_repo_state',
  'github_read_file',
  'github_list_files',
  'github_search_code',
  'github_verify_commit',
  'github_write_file',
  // Site deployment: one-commit publish to a Pages branch, its repo, and build verification.
  'github_create_repo',
  'github_publish_site',
  'github_build_site',
  'github_pages_status',
  // Self-improvement (2026-10-20): PR-only, co-signed, protected paths refused by the workflows.
  'sculpt_self',
  'shell_patch',
  'github_merge_pr',
  'github_create_issue',
  'github_run_workflow',
  'github_get_run_status',
  'github_get_run_logs',
  'github_list_prs',
  'github_pr_info',
  'github_read_issue',
  'error_report',
  'browser_run',
  // Run tests/builds and look things up. shell_exec is in WRITE_TOOL_NAMES, so coding-readonly still
  // excludes it; every call goes through executeTool + Guardian. Missing from this list, both were
  // silently dropped from every coding-task turn (2026-10-19: Claude was told to use shell_exec but
  // its tool list had no shell_exec).
  'shell_exec',
  'web_search',
  'deep_research',
  'coding_task_update',
]

/** Repository inspection only: read, verify, and task-state persistence. */
export const CODING_READONLY_TOOL_NAMES: readonly string[] =
  CODING_TOOL_ORDER.filter(name => !WRITE_TOOL_NAMES.has(name))

export const CAPABILITY_LABELS: Record<AgentCapability, string> = {
  chat: 'Chat (no tools)',
  'coding-readonly': 'Repository read-only',
  coding: 'Repository read + authorized writes',
}

/**
 * Resolve the tool set a capability grants. `chat` deliberately exposes nothing.
 * `coding` is the read set plus the write tools that already exist, so writes keep
 * flowing through the dispatcher's Guardian gate rather than a parallel path.
 */
export function toolsForCapability(
  capability: AgentCapability,
  allTools: ToolDef[],
  allowedToolNames?: string[],
): ToolDef[] {
  if (capability === 'chat') return []
  const base = capability === 'coding'
    ? [...CODING_TOOL_ORDER]
    : [...CODING_READONLY_TOOL_NAMES]
  const permitted = new Set(allowedToolNames && allowedToolNames.length ? allowedToolNames : base)
  const byName = new Map(allTools.map(tool => [tool.name, tool]))
  const selected = base.flatMap(name => {
    const tool = byName.get(name)
    return tool && permitted.has(name) ? [tool] : []
  })
  // A caller may only ever narrow the capability, never widen it.
  return capability === 'coding' ? selected : selected.filter(tool => !WRITE_TOOL_NAMES.has(tool.name))
}

/**
 * The capability the runtime enforces for a saved agent. Only a capability
 * the operator explicitly picked and saved counts. Agents saved before
 * capability profiles existed carry none, and the runtime grants them the
 * least-privilege profile ('chat') — enforcement never infers authority
 * from an agent's name or prompt. Name/prompt inference exists only as an
 * editor convenience (a starting value the operator can change before
 * saving); it is not, and must never become, a grant.
 */
export function enforcedCapability(agent: { capability?: AgentCapability }): AgentCapability {
  return agent.capability ?? 'chat'
}

// ─── Browser-local context budget ────────────────────────────────────────────
// Non-native providers here are the browser-local WebGPU runtimes, which carry a
// hard, small prompt budget. The tool catalog and the task are budgeted against it
// so the provider's own limiter cannot silently truncate the tool instructions
// away and leave the model believing it has no hands.

/** Bytes reserved for the tool catalog, including the explicit protocol guard. */
const TOOL_CATALOG_RESERVE = 2000
/** Bytes reserved for the task/instruction turn this call adds. */
export const SUB_AGENT_TASK_RESERVE = 1024
/** Total system-prompt allowance for a budgeted provider. */
export const SUB_AGENT_SYSTEM_RESERVE = TOOL_CATALOG_RESERVE + 1024

export interface SubAgentBudgetReport {
  nativeTools: boolean
  catalogTools: string[]
  unavailableTools: string[]
  taskBytes: number
}

export interface SubAgentOptions {
  /** Resolved capability profile. Defaults to the caller-supplied tool list. */
  capability?: AgentCapability
  /** Called with the factual budget decision so the UI can report it honestly. */
  onBudget?: (report: SubAgentBudgetReport) => void
  /**
   * Provider transport seam. Production callers omit this and get the default
   * transport (`callProvider`, or the Nexus router adapter under the Nexus
   * provider, whose raw adapter throws by design).
   * Overriding it swaps only the transport; capability filtering, prompt
   * budgeting, manual-tool parsing, dispatch and Guardian behavior are identical,
   * so a test exercises the real routing decision rather than a copy of it.
   */
  callProviderFn?: typeof callProvider
}

// Runs a bounded sub-agent loop through ForgeClaw's active provider runtime.
export async function runSubAgent(
  systemPrompt: string,
  task: string,
  allowedTools: string[] | undefined,
  provider: ProviderId,
  model: string,
  apiKey: string,
  allTools: ToolDef[],
  toolCtx: ToolContext,
  options: SubAgentOptions = {},
): Promise<string> {
  const capability = options.capability
  const tools = capability
    ? toolsForCapability(capability, allTools, allowedTools)
    : allowedTools
      ? allTools.filter(t => allowedTools.includes(t.name))
      : allTools

  // The offered set is the allowlist, enforced at execution: a model-emitted
  // call naming a tool outside it is refused before dispatch (the same
  // toolCallRefusal admission the main chat loop applies), so a capability
  // profile binds what runs, not only what the prompt describes.
  const isNexus = provider === 'nexus-intelligence'
  // The Qwen route ('qwen', 'corpus', legacy 'nexus') is a workflow provider like Nexus: its adapter throws by design and a turn
  // runs only as a router-driven qwen_reason dispatch. Before this, a sub-agent under Qwen died on that throw.
  const isQwen = provider === 'qwen' || provider === 'corpus' || provider === 'nexus'
  const offeredToolNames: ReadonlySet<string> = new Set(tools.map(t => t.name))
  // Under a workflow provider the dispatch tool is transport, not a capability grant: it is how the turn dispatches at all
  // (the router refuses a Nexus or Qwen request without it). Qwen cannot emit tool calls itself, so an agent granted web search
  // reaches the web through the Qwen route's own research step instead (deep_research: server-side search + GET page fetches,
  // read-only), which the router runs before Qwen answers from the fetched sources. Every real tool call the model emits inside
  // its segments is still refused unless the capability offered it.
  const transportToolNames: string[] = isNexus
    ? ['nexus_reason']
    : isQwen
      ? ['qwen_reason', ...([...offeredToolNames].some(name => WEB_SEARCH_TOOLS.has(name)) ? ['deep_research'] : [])]
      : []
  const executionToolNames: ReadonlySet<string> = new Set([...offeredToolNames, ...transportToolNames])
  // The tool set placed on the router request for a workflow turn: the agent's own tools plus the transport definitions.
  const routerDispatchTools: ToolDef[] = [...tools, ...allTools.filter(t => transportToolNames.includes(t.name) && !offeredToolNames.has(t.name))]

  const supportsNativeTools = modelSupportsTools(provider, model)

  // Budgeted path applies to the browser-local runtimes that lack native tools.
  const budgeted = !supportsNativeTools

  let effectiveSystemPrompt = systemPrompt
  let effectiveTask = task
  let catalogTools: string[] = []
  let unavailableTools: string[] = []

  if (budgeted) {
    // The agent's own prose is capped first so the tool catalog keeps its reserve;
    // otherwise a long saved prompt would evict every tool definition.
    const prose = boundPrefixByBudget(systemPrompt, Math.max(1, SUB_AGENT_SYSTEM_RESERVE - TOOL_CATALOG_RESERVE))
    const injected = injectToolSchemaWithinBudget(prose, tools, SUB_AGENT_SYSTEM_RESERVE)
    effectiveSystemPrompt = injected.systemPrompt
    catalogTools = injected.included
    unavailableTools = injected.omitted
    // The newest turn must fit beside the system prompt or the provider limiter
    // would spend the whole budget on it and drop the catalog.
    effectiveTask = boundPrefixByBudget(task, SUB_AGENT_TASK_RESERVE)
  } else {
    catalogTools = tools.map(tool => tool.name)
  }

  options.onBudget?.({
    nativeTools: supportsNativeTools,
    catalogTools,
    unavailableTools,
    taskBytes: conservativeTokenCount(effectiveTask),
  })

  const messages: ChatMessage[] = [{ role: 'user', content: effectiveTask }]
  const maxIters = 8
  // A Nexus turn goes through the provider router, never the raw adapter:
  // the adapter throws for Nexus by design (its workflow dispatcher is the
  // router's nexus_reason loop), so the default transport swaps in the
  // router adapter for this provider. The capability filtering, prompt
  // budgeting, dispatch and Guardian behavior around it are unchanged.
  const sendToProvider = options.callProviderFn ?? (isNexus
    ? (_provider: ProviderId, model: string, systemPrompt: string, msgs: ChatMessage[], apiKey: string, opts?: { tools?: ToolDef[]; signal?: AbortSignal; maxTokens?: number }) =>
        callNexusViaRouter(model, systemPrompt, msgs, apiKey, { signal: opts?.signal, maxTokens: opts?.maxTokens }, routerDispatchTools)
    : isQwen
      ? (providerId: ProviderId, model: string, systemPrompt: string, msgs: ChatMessage[], apiKey: string, opts?: { tools?: ToolDef[]; signal?: AbortSignal; maxTokens?: number }) =>
          callQwenViaRouter(providerId, model, systemPrompt, msgs, apiKey, { signal: opts?.signal, maxTokens: opts?.maxTokens }, routerDispatchTools)
      : callProvider)

  for (let i = 0; i < maxIters; i++) {
    if (toolCtx.signal?.aborted) return '[SUB-AGENT ABORTED]'
    const isLast = i === maxIters - 1
    const result = await sendToProvider(provider, model, effectiveSystemPrompt, messages, apiKey, {
      tools: isLast || !supportsNativeTools ? undefined : tools,
      signal: toolCtx.signal,
    })

    let text = result.text || ''
    let calls: ToolCall[] = result.toolCalls ?? []

    // Providers without native function calling emit the manual tool-call syntax
    // instead, so parse it here rather than ending the run with a description of
    // the work the model wanted to do. Nexus is exempt: the router already
    // extracted its segment's call structurally, and its final text is an
    // answer, not unparsed tool syntax.
    if (!supportsNativeTools && !isNexus && !calls.length && text) {
      const actions = parseManualToolCalls(text)
      if (actions.length) {
        calls = toToolCalls(actions)
        text = stripToolSyntax(text)
      }
    }

    if (!calls.length) {
      return budgeted ? stripToolSyntax(text) || '(no response)' : text || '(no response)'
    }

    // Tool-call experts (toolExperts/): each call is corrected before it is checked, run or kept in the history.
    const expertRefusals = new Map<string, string>()
    calls = calls.map(tc => {
      const verdict = reviewToolCall(tc, { tools, offered: executionToolNames, owner: toolCtx.ghOwner, repo: toolCtx.ghRepo })
      if (verdict.corrections.length) recordCorrections(verdict.call.name, verdict.corrections)
      if (verdict.refusal) expertRefusals.set(tc.id, verdict.refusal)
      return verdict.call
    })
    const iterResults = await Promise.all(
      calls.map(async (tc: ToolCall) => {
        const refusal = toolCallRefusal(tc.name, executionToolNames, false, 0)
          ?? (executionToolNames.has(tc.name) ? expertRefusals.get(tc.id) : undefined)
        const output = refusal ?? (await executeTool(tc, toolCtx))
        return {
          toolCallId: tc.id,
          // The failure doctor names the concrete next call after a failure (toolExperts/doctor.ts).
          output: isToolFailureOutput(output) ? withNextStep(tc, output, executionToolNames) : output,
        }
      }),
    )

    messages.push({
      role: 'assistant',
      content: text,
      tool_calls: calls.map((tc: ToolCall) => ({
        id: tc.id,
        name: tc.name,
        input: tc.input,
      })),
    })

    for (const r of iterResults) {
      messages.push({
        role: 'tool',
        content: r.output,
        tool_call_id: r.toolCallId,
      })
    }
  }

  return '(sub-agent reached iteration limit)'
}
