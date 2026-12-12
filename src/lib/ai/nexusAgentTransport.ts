// ForgeClaw — Nexus Intelligence transport for the sub-agent loop.
// The Nexus provider adapter (providers/nexusProvider) intentionally throws:
// Nexus runs only through the GitHub Actions workflow dispatcher, reached via
// the provider router's Nexus branch (nexus_reason dispatch -> segment parse ->
// app tool call -> re-dispatch). The main chat loop drives that state machine
// through sendViaRouter; saved agents and spawn_agent drove the raw adapter
// instead and died on the throw, so no agent turn under the Nexus provider
// ever dispatched. This adapter gives runSubAgent the router's contract in
// callProvider's shape: the caller supplies the turn's dispatch tool set (the
// agent's tools plus the nexus_reason definition — the router refuses a Nexus
// request whose tools lack nexus_reason), executes whatever calls come back
// under its own allowlist + Guardian path, and appends the results to the
// message history the router reads on the next call.
import type { ToolCall, ToolDef } from '../forgeTools'
import type { CallResult, ChatMessage, ProviderId } from '../modelProviders'
import { sendViaRouter } from './providerRouter'
import type { AIRequest } from './types'
import { NEXUS_MODEL_ID } from './nexusSeat'

/**
 * The Qwen route (provider ids 'qwen', 'corpus', legacy 'nexus') has the same contract as Nexus: its adapter throws by design and
 * every turn is a qwen_reason workflow dispatch driven by the router (optionally after a deep_research step). Same fold, same shape.
 */
export function callQwenViaRouter(
  providerId: ProviderId,
  model: string,
  systemPrompt: string,
  messages: ChatMessage[],
  apiKey: string,
  options: { signal?: AbortSignal; maxTokens?: number },
  dispatchTools: ToolDef[],
): Promise<CallResult> {
  return callViaRouter(providerId, model || 'qwen3-8b', systemPrompt, messages, apiKey, options, dispatchTools)
}

export function callNexusViaRouter(
  model: string,
  systemPrompt: string,
  messages: ChatMessage[],
  apiKey: string,
  options: { signal?: AbortSignal; maxTokens?: number },
  dispatchTools: ToolDef[],
): Promise<CallResult> {
  return callViaRouter('nexus-intelligence', model || NEXUS_MODEL_ID, systemPrompt, messages, apiKey, options, dispatchTools)
}

async function callViaRouter(
  providerId: ProviderId,
  model: string,
  systemPrompt: string,
  messages: ChatMessage[],
  apiKey: string,
  options: { signal?: AbortSignal; maxTokens?: number },
  dispatchTools: ToolDef[],
): Promise<CallResult> {
  // The router's workflow branches build their dispatch from request.messages alone —
  // request.systemPrompt never reaches the workflow on this path, so a spawned
  // child's role line was silently dropped and the child ran on the bare task
  // (a hosted child gets its role line; a workflow child did not). Fold the role
  // line into the child's first user message. A new array is built per call,
  // so the caller's history is never mutated and the fold never stacks across
  // the sub-agent loop's iterations.
  const roleLine = systemPrompt.trim()
  const firstUser = messages.findIndex(m => m.role === 'user')
  const foldedMessages = roleLine && firstUser >= 0
    ? messages.map((m, i) => (i === firstUser ? { ...m, content: `${roleLine}\n${m.content}` } : m))
    : messages
  const request: AIRequest = {
    systemPrompt,
    messages: foldedMessages,
    model,
    tools: dispatchTools,
    signal: options.signal,
    maxTokens: options.maxTokens,
  }
  const result = await sendViaRouter(request, apiKey, providerId)
  if (!result.success) throw new Error(result.error.message)
  const { response } = result
  return {
    text: response.text,
    provider: providerId,
    model: response.model,
    toolCalls: response.toolCalls?.map((tc): ToolCall => ({ id: tc.id, name: tc.name, input: tc.input })),
    stopReason: response.stopReason,
  }
}
