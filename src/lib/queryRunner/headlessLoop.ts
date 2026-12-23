// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
//
// The agent loop the Query Runner executes off the phone (protocol.ts). It is the browser send loop (App.tsx)
// without the page: the same router (sendViaRouter) picks every step, the same executeTool runs every call, and
// the same guards stand in front of it — a call with cut-off arguments never runs, a tool the turn did not offer
// is refused, an identical call repeated past its limit is a loop, GitHub read arguments are checked — and the
// same completion rule ends it: a tool failure nothing later resolved, or a repository task with no repository
// evidence, is BLOCKED, never COMPLETE.
//
// Everything outside is injected (router, executor, clock, step sink), so the loop is tested without a network.

import { carriedByQwen } from '../ai/qwenCarried'
import type { AIMessage, AIRequest, AIResponse, AIError, AIToolCall } from '../ai/types'
import { isModelChosen, isRouterIssued, repeatedCallLimit, toolCallRefusal, truncatedToolCallResult } from '../toolExposure'
import { checkGithubReadArgs } from '../githubArgCheck'
import { isToolFailureOutput } from '../toolOutcome'
import { hasSuccessfulRepositoryEvidence } from '../codingAgentRuntime'
import { cleanOutput } from '../cleanOutput'
import { parseManualToolCalls, stripToolSyntax, toToolCalls } from '../ai/manualToolMode'
import { MALFORMED_CALL_REASKS, malformedCallReask, recoverMalformedToolCalls } from '../ai/toolCallRecovery'
import { directImageCaption } from '../imageCaption'
import { compactToolHistory } from '../historyCompaction'
import { describeCorrections, recordCorrections, reviewToolCall, withNextStep, type ExpertToolDef } from '../toolExperts'
import { NEXUS_SEGMENT_RETRY_STOP_REASON } from '../ai/nexusIntelligenceContext'
import { excerpt, type QueryRunFinal, type QueryRunRequest, type QueryRunStatus, type QueryRunStep, type QueryRunToolResult } from './protocol'

export type RouterSend = (request: AIRequest, apiKey: string, providerId: string) => Promise<{ success: true; response: AIResponse } | { success: false; error: AIError }>
export type ToolExecutor = (call: AIToolCall) => Promise<string>

export interface HeadlessLoopDeps {
  send: RouterSend
  execute: ToolExecutor
  /** Receives each step as it happens (the runner publishes it); awaited, so a slow sink paces the loop. */
  onStep?: (step: QueryRunStep) => Promise<void> | void
  now?: () => number
  signal?: AbortSignal
  /** Wall-clock budget; the loop stops cleanly before the workflow's own timeout would kill it mid-step. */
  deadlineMs?: number
  /** Whether the turn is repository work (the app's codingTask): such a turn needs a real repository read to complete. */
  requiresRepositoryEvidence?: boolean
  /** The picture generate_image produced, by its invocation id (imageArtifact.ts takeGeneratedImage). */
  takeGeneratedImage?: (invocationId: string) => string | undefined
}

/** Matches the browser loop (agentCore.ts MAX_AGENT_ITERATIONS). */
export const HEADLESS_MAX_ITERATIONS = 40
const TRUNCATED_ATTEMPT = '[truncated-arguments]'
const MODEL_STEP_RETRIES = 2

interface Attempt { name: string; input: string; ok: boolean; malformed?: boolean }

/** A call's arguments for the step log: long prose fields (a Qwen context, a file body) are named, not copied. */
function displayInput(input: Record<string, unknown>): string {
  const shown = Object.fromEntries(Object.entries(input).map(([k, v]) =>
    typeof v === 'string' && v.length > 160 ? [k, `(${v.length} chars)`] : [k, v]))
  return excerpt(JSON.stringify(shown), 300)
}

/** Tools whose last attempt was a call that never ran (cut off or malformed) and that no later success resolved. */
function malformedUnresolved(attempts: Attempt[]): string[] {
  return [...new Set(attempts.filter((attempt, i) => attempt.malformed && !attempt.ok &&
    !attempts.some((later, j) => j > i && later.ok && later.name === attempt.name)).map(attempt => attempt.name))]
}

export async function runHeadlessLoop(request: QueryRunRequest, deps: HeadlessLoopDeps): Promise<QueryRunFinal> {
  const now = deps.now ?? Date.now
  const startedAt = new Date(now()).toISOString()
  const maxIterations = Math.max(1, Math.min(request.maxIterations ?? HEADLESS_MAX_ITERATIONS, HEADLESS_MAX_ITERATIONS))
  const messages: AIMessage[] = [...request.messages]
  const offered = new Set(request.tools.map(tool => tool.name))
  const attempts: Attempt[] = []
  const results: QueryRunToolResult[] = []
  const recentCalls: string[] = []
  let stepNo = 0
  let provider = request.provider
  let model = request.model
  let finalText = ''
  /** True once the model wrote a reply with no tool call: the only text that is ever an answer. */
  let answered = false
  let modelReportedBlocked = false
  // Re-asks spent on a model that answered in prose after a malformed call of its own (toolCallRecovery.ts).
  let malformedReasks = 0
  // Set when the answer is Qwen's for a Nexus Intelligence turn (the router's response.fallback).
  let fallback: QueryRunFinal['fallback']

  const emit = async (step: Omit<QueryRunStep, 'n' | 'at'>) => {
    stepNo += 1
    await deps.onStep?.({ n: stepNo, at: new Date(now()).toISOString(), ...step })
  }
  let imageUrl: string | undefined
  let directImageText: string | undefined
  const finish = (status: QueryRunStatus, text: string, notice: string): QueryRunFinal => ({
    status, text, provider, model, notice, steps: stepNo, toolResults: results, startedAt, endedAt: new Date(now()).toISOString(),
    ...(imageUrl ? { imageUrl } : {}),
  })

  for (let iter = 0; iter < maxIterations; iter++) {
    if (deps.signal?.aborted) return finish('stopped', finalText, 'The run was stopped before it finished.')
    if (deps.deadlineMs && now() >= deps.deadlineMs) {
      return finish('blocked', finalText, `The background run used its whole time budget after ${iter} step${iter === 1 ? '' : 's'}; ask again to continue from here.`)
    }
    const lastIter = iter === maxIterations - 1
    const routerRequest: AIRequest = {
      model: request.model,
      systemPrompt: request.systemPrompt,
      // Claude and Kimi re-read the whole run every step: older bulky results are cut, as in the page (historyCompaction.ts).
      messages: request.compactHistory ? compactToolHistory(messages) : messages,
      ...(request.workspaceId ? { workspaceId: request.workspaceId } : {}),
      tools: lastIter ? undefined : request.tools,
      responseLanguage: request.responseLanguage,
      signal: deps.signal,
    }
    const stepStarted = now()
    let routed = await deps.send(routerRequest, '', request.provider)
    // A transient failure (network, rate limit) is re-asked a bounded number of times before it ends the run.
    for (let retry = 0; !routed.success && routed.error.retryable && retry < MODEL_STEP_RETRIES && !deps.signal?.aborted; retry++) {
      await emit({ kind: 'note', text: `Model step failed (${excerpt(routed.error.message, 200)}); retrying.` })
      routed = await deps.send(routerRequest, '', request.provider)
    }
    if (!routed.success) {
      await emit({ kind: 'model', provider: routed.error.provider, ok: false, output: excerpt(routed.error.message, 1000), durationMs: now() - stepStarted })
      return finish('error', finalText, routed.error.message)
    }
    const response = routed.response
    provider = response.provider || provider
    model = response.model || model
    // Tool-call experts (toolExperts/): each call is corrected before it is guarded, run, logged or kept in the history.
    const expertRefusals = new Map<string, string>()
    const expertNotes = new Map<string, string>()
    // A model without native function calling writes its call as text (the manual tool protocol, manualToolMode.ts).
    // The page runs that call (App.tsx parseManualToolCalls); the runner returned it as the answer instead, so
    // "Generate me Mexican Spiderman" ended on a raw {"name":"web_search",...} block (owner, 2026-12-14).
    // Only offered tools are taken from text; the call then goes through the same experts, guards and dispatcher.
    if (!response.toolCalls?.length && response.text && response.stopReason !== 'clean-fallback-no-tools') {
      const manual = parseManualToolCalls(response.text).filter(action => offered.has(action.toolName))
      if (manual.length) {
        response.toolCalls = toToolCalls(manual)
        response.text = stripToolSyntax(response.text)
      } else {
        // A call the parser skipped as malformed is repaired where nothing is lost, or returned with parseError so the
        // guard below refuses it and the model is told to send it again. Before, the broken call became the final
        // answer and the run ended BLOCKED on the evidence gate (owner, 2026-12-18).
        const recovered = recoverMalformedToolCalls(response.text, offered)
        if (recovered.calls.length) {
          response.toolCalls = recovered.calls
          response.text = recovered.text
          for (const note of recovered.notes) await emit({ kind: 'note', text: note })
        }
      }
    }
    const calls = (response.toolCalls ?? []).map(call => {
      if (call.parseError) return call
      const verdict = reviewToolCall(call, { tools: request.tools as unknown as ExpertToolDef[], offered, owner: request.owner, repo: request.repo })
      if (verdict.corrections.length) {
        recordCorrections(verdict.call.name, verdict.corrections)
        expertNotes.set(call.id, describeCorrections(verdict.corrections))
      }
      if (verdict.refusal) expertRefusals.set(call.id, verdict.refusal)
      return verdict.call
    })
    await emit({
      kind: 'model', provider: response.provider, model: response.model, stopReason: response.stopReason,
      text: response.text ? excerpt(response.text, 1200) : undefined, ok: true, durationMs: now() - stepStarted,
    })
    if (/STATUS:\s*BLOCKED/i.test(response.text || '')) modelReportedBlocked = true
    if (!calls.length) {
      // The model's last call was malformed and never ran, and now it answers without sending it again. While steps
      // remain, it is re-asked a bounded number of times instead of the run ending on a call that never happened.
      const unresolvedMalformed = malformedUnresolved(attempts)
      if (unresolvedMalformed.length && malformedReasks < MALFORMED_CALL_REASKS && !lastIter) {
        malformedReasks += 1
        await emit({ kind: 'note', text: `The model answered without re-sending its malformed ${unresolvedMalformed.join(', ')} call; asking it to send the call again (${malformedReasks}/${MALFORMED_CALL_REASKS}).` })
        messages.push({ role: 'assistant', content: response.text || '' })
        messages.push({ role: 'user', content: malformedCallReask(unresolvedMalformed) })
        continue
      }
      finalText = response.text || ''
      answered = true
      fallback = response.fallback
      break
    }
    // Text written alongside a tool call is the model's working note ("Let me search…"), not an answer. It stays in
    // the step record above and never becomes the reply: a run that stopped mid-work used to ship its last note as
    // the answer (owner, 2026-12-16: a coding run ended on a page of the model's own deliberation + STATUS: BLOCKED).

    const routerIssued = isRouterIssued(response.stopReason)
    const modelChosen = isModelChosen(response.stopReason)
    const toolMessages: AIMessage[] = []
    for (const call of calls) {
      if (deps.signal?.aborted) break
      const record = (output: string, ok: boolean, attemptInput: string) => {
        attempts.push({ name: call.name, input: attemptInput, ok, ...(call.parseError ? { malformed: true } : {}) })
        results.push({ name: call.name, ok, output: excerpt(output, 4000), input: JSON.stringify(call.input ?? {}).slice(0, 500) })
        toolMessages.push({ role: 'tool', content: output, tool_call_id: call.id })
      }
      const inputKey = JSON.stringify(call.input ?? {}, Object.keys(call.input ?? {}).sort())
      const shown = displayInput(call.input ?? {})
      if (call.parseError) {
        const output = truncatedToolCallResult(call.name, call.parseError)
        record(output, false, TRUNCATED_ATTEMPT)
        await emit({ kind: 'tool', tool: call.name, input: '(arguments cut off)', ok: false, output: excerpt(output) })
        continue
      }
      if (expertNotes.has(call.id)) await emit({ kind: 'note', text: `Tool-call experts corrected ${call.name}: ${excerpt(expertNotes.get(call.id)!, 300)}` })
      const expertRefusal = offered.has(call.name) ? expertRefusals.get(call.id) : undefined
      if (expertRefusal) {
        record(expertRefusal, false, TRUNCATED_ATTEMPT)
        await emit({ kind: 'tool', tool: call.name, input: shown, ok: false, output: excerpt(expertRefusal) })
        continue
      }
      const priorRepoCreations = results.filter(r => r.name === 'github_create_repo' && r.ok).length
      const refusal = toolCallRefusal(call.name, offered, routerIssued, priorRepoCreations, modelChosen)
        ?? (checkGithubReadArgs(call.name, call.input) ? `[TOOL ERROR] ${checkGithubReadArgs(call.name, call.input)}` : null)
      if (refusal) {
        record(refusal, false, refusal.startsWith('[TOOL ERROR]') ? TRUNCATED_ATTEMPT : inputKey)
        await emit({ kind: 'tool', tool: call.name, input: shown, ok: false, output: excerpt(refusal) })
        continue
      }
      const callKey = `${call.name}:${JSON.stringify(call.input)}`
      const sanctionedReplay = response.stopReason === NEXUS_SEGMENT_RETRY_STOP_REASON && call.name === 'nexus_reason'
      if (!sanctionedReplay) {
        recentCalls.push(callKey)
        if (recentCalls.length > 20) recentCalls.shift()
      }
      if (!sanctionedReplay && recentCalls.filter(k => k === callKey).length >= repeatedCallLimit(call.name)) {
        const output = '[GUARDIAN BLOCKED] Detected repeated tool call loop. Task paused to prevent infinite loop.'
        record(output, false, inputKey)
        await emit({ kind: 'tool', tool: call.name, input: shown, ok: false, output })
        continue
      }
      const toolStarted = now()
      let output: string
      try {
        output = await deps.execute(call)
      } catch (error) {
        output = `[TOOL ERROR] ${call.name} threw: ${error instanceof Error ? error.message : String(error)}`
      }
      const ok = !isToolFailureOutput(output)
      // The failure doctor names the concrete next call after a failure (toolExperts/doctor.ts).
      if (!ok) output = withNextStep(call, output, offered)
      // A picture the run made goes to the bubble (the page's takeSuccessfulGeneratedImage).
      if (ok && call.name === 'generate_image') {
        const invocation = output.match(/Invocation:\s*((?:sd|img)-[A-Za-z0-9-]+)/)?.[1]
        const picture = invocation ? deps.takeGeneratedImage?.(invocation) : undefined
        if (picture) {
          imageUrl = picture
          // An image request the router dispatched itself ends here, as in the page: the picture, plus one line when an
          // automatic look-up ran first. The tool's report (prompt, invocation, run URL) stays in the step record.
          if (call.id.startsWith('direct-image-')) directImageText = directImageCaption(messages)
        }
      }
      record(output, ok, inputKey)
      await emit({ kind: 'tool', tool: call.name, input: shown, ok, output: excerpt(output), durationMs: now() - toolStarted })
    }
    messages.push({
      role: 'assistant',
      content: response.text || '',
      tool_calls: calls.map(call => ({ id: call.id, name: call.name, input: call.input })),
      ...(response.reasoningContent ? { reasoning_content: response.reasoningContent } : {}),
      ...(response.reasoningDetails?.length ? { reasoning_details: response.reasoningDetails } : {}),
    })
    messages.push(...toolMessages)
    if (directImageText !== undefined) return finish('complete', directImageText, '')
  }

  if (deps.signal?.aborted) return finish('stopped', cleanOutput(finalText), 'The run was stopped before it finished.')
  const text = cleanOutput(finalText)
  // The browser loop's completion rule (App.tsx hasUnresolvedToolFailure / completionBlocked).
  // A failed Nexus step that Qwen's answer carried is not unresolved (qwenCarried.ts): the run is completed-with-fallback.
  const unresolved = attempts.some((attempt, i) => !attempt.ok && !carriedByQwen(attempts, i, !!fallback) && !attempts.some((later, j) =>
    j > i && later.ok && later.name === attempt.name && (attempt.input === TRUNCATED_ATTEMPT || later.input === attempt.input)))
  const evidenceMissing = !!deps.requiresRepositoryEvidence && !hasSuccessfulRepositoryEvidence(attempts.map(a => ({ name: a.name, isError: !a.ok })))
  if (evidenceMissing) return finish('blocked', text, 'Repository evidence was not obtained from an actual GitHub tool result; the answer was not accepted as complete.')
  if (unresolved) return finish('blocked', text, 'A requested tool execution failed and was not successfully resolved; the task was not accepted as complete.')
  if (!answered) return finish('blocked', '', `The run used all ${maxIterations} steps without writing an answer; ask again to continue from here.`)
  if (!text.trim()) return finish('error', text, 'The run ended without an answer.')
  if (modelReportedBlocked) return finish('blocked', text, 'The agent reported BLOCKED.')
  if (fallback) return { ...finish('completed-with-fallback', text, ''), fallback }
  return finish('complete', text, '')
}
