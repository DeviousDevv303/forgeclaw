// ForgeClaw — Qwen/Qwen3-8B via GitHub Actions (provider id 'qwen') is the canonical reasoning runtime.
import { referenceImageAsk } from '../followUpResolver'
import { ATTACHED_IMAGE } from '../imageInput'
import { VISION_MODEL_LABEL } from '../visionInput'
import type { AIRequest, AIResponse, AIError, AIMessage, NexusFallbackReason } from './types'
import { classifyError } from './types'
import { anthropicProvider } from './providers/anthropicProvider'
import { moonshotProvider } from './providers/moonshotProvider'
import { metaProvider } from './providers/metaProvider'
import { openrouterProvider } from './providers/openrouterProvider'
import { localInferenceProvider, DEFAULT_LOCAL_MODEL } from './providers/localInferenceProvider'
import { corpusProvider } from './providers/corpusProvider'
import { nexusProvider } from './providers/nexusProvider'
import { buildNexusPrompt, buildNexusTranscript, parseNexusSegment, NEXUS_IMAGE_GENERATOR_NOTE, NEXUS_MAX_CALLS, NEXUS_MAX_SEGMENT_RETRIES, NEXUS_MODEL_ID, NEXUS_SEGMENT_RETRY_STOP_REASON, NEXUS_TEXT_ANSWER_NOTE } from './nexusIntelligenceContext'
import { extractImagePrompt, inferImageDimensions, inferImageStyle, isImageGenerationRequest } from '../imageRequest'
import { isCodingRequest } from '../codingRequest'
import { callCodingModel, coderStepsTaken, coderTools, CODER_MAX_STEPS, isCoderLoopInProgress } from './codingModel'
import { autoImageResearchQuery, imagePromptFromResearch, imageResearchQuery } from '../imageResearch'
import { redrawImageAsk, type ImageAsk } from '../imageRedraw'
import { NEXUS_DIRECT_ANSWERS } from './nexusSeat'
import { isSimulationRequest, SIMULATION_UNAVAILABLE_NOTICE } from '../simulationRequest'
import { DEFAULT_PROVIDER } from '../providerDefaults'
import { buildQwenTaskPayload, extractOriginalQwenTask, formatQwenConversation } from './qwenContext'
import { stripReasoningArtifacts, truncateRepetitionLoop } from './responseFilter'
import { withResponseLanguage } from '../responseLanguage'
import { currentDateNote, needsCurrentInfo } from '../currentInfo'
import { nexusGuidanceForQwen } from '../nexusGuidance'
import { extractRewrittenFile, readFileBody, sculptTarget, sculptTask } from './qwenSculpt'
import { qwenRunLabel } from '../qwenCheckpoints'
import { extractSiteHtml, isSiteDeployRequest, parseCreatedRepo, parsePublishedCommit, siteGenerationTask, siteRepoName } from './qwenSite'

/** True for providers that run Qwen/Qwen3-8B via GitHub Actions (provider ids 'corpus'/'qwen'; legacy 'deepseek'). */
/** Appended to every plain-text Nexus answer: the checkpoint is a tool-call specialist, not a general chat model.
 * The text lives in nexusIntelligenceContext.ts, which strips it back out of stored answers on follow-up turns. */
export { NEXUS_TEXT_ANSWER_NOTE }

export function isQwenProvider(providerId: string): boolean {
  return providerId === 'corpus' || providerId === 'qwen' || providerId === 'deepseek';  // 'deepseek' = the legacy id in saved sessions and stored records
}

export const providers = { moonshot: moonshotProvider, corpus: corpusProvider, qwen: corpusProvider, anthropic: anthropicProvider, muse: metaProvider, openrouter: openrouterProvider, local: localInferenceProvider, nexus: corpusProvider, 'nexus-intelligence': nexusProvider } as const
export type ProviderId = keyof typeof providers
export interface ProviderChoice { providerId: ProviderId; model: string; level: 1 | 2 | 3 | 4 }
export const LOCAL_PROVIDER_TIMEOUT_MS = 4_000

export async function detectBestProvider(apiKey = '', preferredModel = DEFAULT_LOCAL_MODEL): Promise<ProviderChoice> {
  void apiKey
  // Local is an explicit operator-selected runtime. Availability is checked by
  // the provider heartbeat and send path; do not perform a dead probe here.
  return { providerId: 'local', model: preferredModel, level: 2 }
}
export async function getBestProvider(apiKey: string, preferred: ProviderId = DEFAULT_PROVIDER, preferredModel = ''): Promise<ProviderChoice> {
  if (preferred === 'nexus') preferred = 'qwen'
  if (preferred !== 'local') return { providerId: preferred, model: preferredModel || providers[preferred].models[0]?.id || 'qwen3-8b', level: 1 }
  return detectBestProvider(apiKey, preferredModel || DEFAULT_LOCAL_MODEL)
}
async function sendLocalWithTimeout(request: AIRequest, apiKey: string): Promise<AIResponse> {
  const controller = new AbortController(); const parentSignal = request.signal
  const onParentAbort = () => controller.abort(); parentSignal?.addEventListener('abort', onParentAbort, { once: true })
  const timer = setTimeout(() => controller.abort(), LOCAL_PROVIDER_TIMEOUT_MS)
  try { return await localInferenceProvider.send({ ...request, signal: controller.signal }, apiKey) }
  catch (error) { if (parentSignal?.aborted) throw error; if (controller.signal.aborted) throw new Error(`llama.cpp routing timed out after ${LOCAL_PROVIDER_TIMEOUT_MS}ms`); throw error }
  finally { clearTimeout(timer); parentSignal?.removeEventListener('abort', onParentAbort) }
}
function success(response: AIResponse): { success: true; response: AIResponse } { return { success: true, response } }
/** A user message that carries the turn's task. Steering notes (AIMessage.steeringNote) are
 * injected mid-turn by the send loop: they are advice for the next step, never the turn's
 * start and never the task — every lookup below that locates "the user's message" skips them. */
function isTaskUserMessage(message: AIMessage): boolean { return message.role === 'user' && !message.steeringNote }
function currentTurnMessages(request: AIRequest) { let latestUserIndex = -1; request.messages.forEach((message, index) => { if (isTaskUserMessage(message)) latestUserIndex = index }); return latestUserIndex >= 0 ? request.messages.slice(latestUserIndex) : request.messages }
function hasToolResult(request: AIRequest, toolName: string): boolean {
  const turn = currentTurnMessages(request); const completed = new Set(turn.filter(m => m.role === 'tool' && typeof m.tool_call_id === 'string').map(m => m.tool_call_id))
  return turn.some(m => m.role === 'assistant' && m.tool_calls?.some(call => call.name === toolName && completed.has(call.id)))
}
function latestCurrentToolResult(request: AIRequest): { name: string; content: string } | undefined {
  const turn = currentTurnMessages(request); const names = new Map<string, string>()
  for (const message of turn) if (message.role === 'assistant') for (const call of message.tool_calls ?? []) names.set(call.id, call.name)
  const result = [...turn].reverse().find(m => m.role === 'tool' && m.tool_call_id); if (!result?.tool_call_id) return undefined
  return { name: names.get(result.tool_call_id) || '', content: result.content }
}
/** Call-id prefixes of generate_image calls under the Nexus provider. Both begin with 'direct-image-',
 * the prefix the chat (App.tsx) keys on to attach the generated picture to the reply and end the turn;
 * without it the picture is generated and never shown (found by driving the built app in a browser,
 * 2026-11-12). The two prefixes are disjoint on purpose: the end-of-turn line for a router-guaranteed
 * call states that the language model did not issue the call, which is true only of the guaranteed
 * prefix — a call the model issued itself must never take that branch (review fix, Muse, 2026-11-11). */
const NEXUS_IMAGE_GUARANTEE_ID = 'direct-image-guaranteed-'
/** Call-id prefix of a generate_image call the Nexus model issued itself (the nexus-tool-call route). */
const NEXUS_IMAGE_CALL_ID = 'direct-image-nexus-'
/** The latest tool result of this turn when it answers a router-guaranteed generate_image call; otherwise undefined. */
function guaranteedImageResult(request: AIRequest): { content: string } | undefined {
  const turn = currentTurnMessages(request)
  const result = [...turn].reverse().find(m => m.role === 'tool' && m.tool_call_id)
  if (result?.role !== 'tool' || !result.tool_call_id?.startsWith(NEXUS_IMAGE_GUARANTEE_ID)) return undefined
  return { content: result.content }
}
function failedQwenToolResult(request: AIRequest): { content: string } | undefined {
  const turn = currentTurnMessages(request); const names = new Map<string, string>()
  for (const message of turn) if (message.role === 'assistant') for (const call of message.tool_calls ?? []) names.set(call.id, call.name)
  const result = [...turn].reverse().find(m => m.role === 'tool' && m.tool_call_id && names.get(m.tool_call_id) === 'qwen_reason' && !isSuccessfulQwenToolResult(m.content))
  return result?.role === 'tool' ? { content: result.content } : undefined
}
function isGuardianBlockedResult(content: string) { return /^\s*\[GUARDIAN (?:BLOCKED?|REJECTED)\]/i.test(content) }
/** When the workflow cut the prompt to fit the model window, the chat says so (the Stages line carries the facts). */
function promptTrimNote(content: string): string {
  const header = content.split('\n\n')[0] ?? ''
  if (!/\bprompt-trimmed=true\b/.test(header)) return ''
  const guidance = /\bnexus-guidance=(\w+)/.exec(header)?.[1]
  const conversation = /\bconversation=(\w+)/.exec(header)?.[1]
  // A cut conversation is named as what it is — the user loses the thread, not an anonymous "part of the context".
  const cut = conversation === 'cut' ? 'your conversation history was cut' : 'part of the context was cut'
  const conversationTail = conversation === 'kept' ? ' Your conversation history was kept.' : ''
  const guidanceTail = guidance === 'kept' ? ' Your NEXUS guidance was kept.' : guidance === 'cut' ? ' Your NEXUS guidance was also cut.' : ''
  return `Note: the model's window could not hold everything supplied, so ${cut}.${conversationTail}${guidanceTail}`
}
function isSuccessfulQwenToolResult(content: string) { return content.startsWith('✓ Qwen/Qwen3-8B completed as ') }

/** True for the standalone Nexus Intelligence provider (the seated checkpoint alone, no Qwen). */
export function isNexusIntelligenceProvider(providerId: string): boolean {
  return providerId === 'nexus-intelligence'
}
function isSuccessfulNexusToolResult(content: string) { return content.startsWith('✓ Nexus Intelligence completed as ') }
/** The generation segment inside a nexus_reason tool result (the header line rides above it). */
function nexusSegmentOf(content: string): string { return content.split('\n\n').slice(1).join('\n\n').trim() }
/**
 * How many of this turn's trailing nexus_reason segments were truncated tool calls,
 * walking back from the latest result and stopping at the first result that is not
 * one (a completed call's own tool result, a finished segment, the step boundary).
 * This is the retry budget's memory: the router is stateless between dispatches,
 * so the count is read off the turn itself. A truncation after other work counts
 * fresh — it is a new step's segment, not this step's retry chain.
 */
function trailingTruncatedNexusSegments(request: AIRequest): number {
  const turn = currentTurnMessages(request); const names = new Map<string, string>()
  for (const message of turn) if (message.role === 'assistant') for (const call of message.tool_calls ?? []) names.set(call.id, call.name)
  let count = 0
  for (const message of [...turn].reverse()) {
    if (message.role !== 'tool' || !message.tool_call_id) continue
    if (names.get(message.tool_call_id) !== 'nexus_reason' || !isSuccessfulNexusToolResult(message.content)) break
    const parsed = parseNexusSegment(nexusSegmentOf(message.content))
    if (parsed.kind === 'failed' && parsed.truncatedCall) count++
    else break
  }
  return count
}
function failedNexusToolResult(request: AIRequest): { content: string } | undefined {
  const turn = currentTurnMessages(request); const names = new Map<string, string>()
  for (const message of turn) if (message.role === 'assistant') for (const call of message.tool_calls ?? []) names.set(call.id, call.name)
  const result = [...turn].reverse().find(m => m.role === 'tool' && m.tool_call_id && names.get(m.tool_call_id) === 'nexus_reason' && !isSuccessfulNexusToolResult(m.content))
  return result?.role === 'tool' ? { content: result.content } : undefined
}
/**
 * Nexus dispatch input: the flattened prompt (prior turns + current message) as the task,
 * and this turn's rebuilt call/result transcript as the context. Continuation dispatches
 * differ from the bootstrap only in that the transcript is non-empty.
 */
function buildNexusToolInput(request: AIRequest): { task: string; context?: string; mode: 'create' } {
  const turn = currentTurnMessages(request)
  const task = [...turn].reverse().find(m => isTaskUserMessage(m))?.content || ''
  const turnStart = request.messages.length - turn.length
  const prompt = buildNexusPrompt(request.messages.slice(0, turnStart), task)
  const { transcript } = buildNexusTranscript(turn)
  return { task: prompt, ...(transcript ? { context: transcript } : {}), mode: 'create' }
}
function qwenCheckpointLabel(content: string) { return content.match(/\bcheckpoint=([^\s;]+)/i)?.[1] || 'checkpoint metadata unavailable' }
function shouldBootstrapRepositoryEvidence(request: AIRequest, providerId: ProviderId): boolean {
  if (!isQwenProvider(providerId) || !request.tools?.some(t => t.name === 'github_repo_state') || hasToolResult(request, 'github_repo_state')) return false
  const text = [...request.messages].reverse().find(m => isTaskUserMessage(m))?.content ?? ''
  return /repository evidence comes from github tools|\b(repo|repository|codebase|forgeclaw|source|file|branch|commit|github)\b/i.test(text)
}
/** Questions that need gathered sources, not model memory. */
const RESEARCH_INTENT_RE = /\b(?:deep research|research|investigate|look into|find (?:me )?sources|literature review|what (?:do|does) (?:the )?(?:studies|evidence|research) say|compare (?:the )?(?:best|top|leading))\b/i

/** The picture a redraw follow-up refers to, read from the turns before this message (imageRedraw.ts); undefined otherwise. */
function redrawAskFor(request: AIRequest, lastUser: AIMessage): ImageAsk | undefined {
  const before = request.messages.slice(0, request.messages.lastIndexOf(lastUser))
  return redrawImageAsk(before.filter(m => m.role === 'user' ? isTaskUserMessage(m) : m.role === 'assistant'), lastUser.content) ?? undefined
}

/** "Generate image of it": the subject is resolved from the conversation (followUpResolver.ts), as a redraw is. */
function referenceAskFor(request: AIRequest, lastUser: AIMessage): ImageAsk | undefined {
  const before = request.messages.slice(0, request.messages.lastIndexOf(lastUser))
  return referenceImageAsk(before.filter(m => m.role === 'user' ? isTaskUserMessage(m) : m.role === 'assistant'), lastUser.content) ?? undefined
}

function latestUserTask(request: AIRequest): string {
  return extractOriginalQwenTask([...request.messages].reverse().find(m => isTaskUserMessage(m))?.content ?? '').trim()
}

/** Qwen has no tool loop of its own, so the router gathers research evidence before it reasons. */
export function isResearchRequest(text: string): boolean {
  return RESEARCH_INTENT_RE.test(text)
}

function shouldBootstrapResearch(request: AIRequest, providerId: ProviderId): boolean {
  if (!isQwenProvider(providerId) || !request.tools?.some(t => t.name === 'deep_research') || hasToolResult(request, 'deep_research')) return false
  const text = latestUserTask(request)
  // "What's the latest in X" needs sources too: the model's own knowledge stops at its training cutoff.
  return isResearchRequest(text) || needsCurrentInfo(text)
}

/** The research step's result for this turn, if it ran. */
function researchToolResult(request: AIRequest): { content: string } | undefined {
  const turn = currentTurnMessages(request); const names = new Map<string, string>()
  for (const message of turn) if (message.role === 'assistant') for (const call of message.tool_calls ?? []) names.set(call.id, call.name)
  const result = turn.find(m => m.role === 'tool' && m.tool_call_id && names.get(m.tool_call_id) === 'deep_research')
  return result ? { content: result.content } : undefined
}

/** Latest result of a named tool in this turn. */
function toolResultFor(request: AIRequest, toolName: string): string | undefined {
  const turn = currentTurnMessages(request); const names = new Map<string, string>()
  for (const message of turn) if (message.role === 'assistant') for (const call of message.tool_calls ?? []) names.set(call.id, call.name)
  return [...turn].reverse().find(m => m.role === 'tool' && m.tool_call_id && names.get(m.tool_call_id) === toolName)?.content
}

const isFailure = (content: string) => /^\s*\[(?:TOOL ERROR|GUARDIAN)/i.test(content)

/** A string argument holding a subword loop of 3+ characters repeated 4+ times back-to-back ("vationvationvationvation"). */
function hasDegenerateArguments(input: Record<string, unknown>): boolean {
  return Object.values(input).some(value => typeof value === 'string' && /(\S{3,}?)\1{3,}/.test(value))
}

/**
 * Picture chain: analyze_image (Qwen2-VL on Actions) -> its answer. The text model never sees
 * the picture. In particular, Nexus is a text-only tool-call checkpoint: asking it to interpret
 * an attachment produces unrelated token-like prose, so photo turns bypass its reasoning loop.
 */
function nextImageStep(request: AIRequest, model: string, selected: ProviderId): { success: true; response: AIResponse } | { success: false; error: AIError } | undefined {
  if (!request.tools?.some(t => t.name === 'analyze_image')) return undefined
  if (!currentTurnMessages(request).find(m => m.role === 'user')?.image_url) return undefined
  const analysis = toolResultFor(request, 'analyze_image')
  if (!analysis) return success({ text: '', provider: selected, model, toolCalls: [{ id: `image-analyze-${Date.now()}`, name: 'analyze_image', input: { image_url: ATTACHED_IMAGE, prompt: latestUserTask(request).slice(0, 2000) } }], stopReason: 'deterministic-image-analysis' })
  if (isFailure(analysis)) return { success: false, error: classifyError(new Error(`The picture could not be analyzed. ${analysis.replace(/^\s*\[TOOL ERROR\]\s*/i, '').slice(0, 400)}`), selected) }
  const [header, ...body] = analysis.split('\n')
  const source = header.replace(/^✓ Image analysis by /, '')
  const providerNote = isNexusIntelligenceProvider(selected)
    ? `Photo analyzed by ForgeClaw's vision workflow (${source}); the text-only Nexus checkpoint was not asked to interpret the image.`
    : `(Looked at by ${source})`
  return success({ text: `${body.join('\n').trim()}\n\n${providerNote}`, provider: selected, model: VISION_MODEL_LABEL, stopReason: isNexusIntelligenceProvider(selected) ? 'nexus-image-analysis-complete' : 'qwen-image-complete' })
}

/**
 * "Search the web, then make me an image": an image request that also tells ForgeClaw to look something up
 * first. Without this the creation verb alone fired the image intercept below and the whole sentence, search
 * instruction included, became the diffusion prompt — the search never ran. Each step is chosen from this
 * turn's real tool results: web_search first, then generate_image with the findings folded into its prompt.
 * A failed search ends the turn instead of drawing from memory, because the owner asked for the search and a
 * picture presented as researched when it was not would misstate what happened. The calls are router-issued
 * (stopReason 'deterministic-*'), so they run through executeTool and Guardian like any other call; the image
 * call keeps the 'direct-image-' id prefix the chat keys on to attach the picture and end the turn.
 *
 * Owner order 2026-12-06: every image request now searches for its subject first (imageResearch.autoImageResearchQuery),
 * because the generator renders only the words it gets and cannot know what an unfamiliar subject looks like. That
 * automatic search was not asked for, so when it fails or finds nothing the picture is still drawn, from the description
 * alone, and the chat says the search found nothing usable (App.tsx).
 */
function nextImageResearchStep(request: AIRequest, model: string, selected: ProviderId, redraw?: ImageAsk): { success: true; response: AIResponse } | { success: false; error: AIError } | undefined {
  if (!request.tools?.some(t => t.name === 'web_search')) return undefined
  // A redraw follow-up (imageRedraw.ts) searches for the subject of the request it refers to, and that search is automatic.
  const task = redraw ? redraw.subject : latestUserTask(request)
  const drawFrom = redraw ? redraw.draw : task
  const explicit = redraw ? null : imageResearchQuery(task)
  const query = explicit ?? autoImageResearchQuery(task)
  if (!query || hasToolResult(request, 'generate_image')) return undefined
  const found = toolResultFor(request, 'web_search')
  if (found === undefined) return success({ text: '', provider: selected, model, toolCalls: [{ id: `deterministic-image-research-${Date.now()}`, name: 'web_search', input: { query, count: 5 } }], stopReason: 'deterministic-image-research' })
  const failed = isFailure(found)
  const empty = !failed && /^\s*No results for\b/i.test(found)
  if (explicit && failed) return { success: false, error: classifyError(new Error(`The web search for this image failed, so no picture was generated from guesses. ${found.replace(/^\s*\[TOOL ERROR\]\s*/i, '').trim().slice(0, 400)} Retry, or ask for the picture without the search.`), selected) }
  if (explicit && empty) return { success: false, error: classifyError(new Error(`The web search for "${query}" returned no results, so no picture was generated from guesses. Rephrase the search, or ask for the picture without it.`), selected) }
  const prompt = failed || empty ? extractImagePrompt(drawFrom) : imagePromptFromResearch(drawFrom, found)
  const nexus = isNexusIntelligenceProvider(selected)
  const dimensions = inferImageDimensions(task)
  return success({
    text: '', provider: selected, model: nexus ? NEXUS_MODEL_ID : model,
    toolCalls: [{ id: `${nexus ? NEXUS_IMAGE_GUARANTEE_ID : 'direct-image-'}${Date.now()}`, name: 'generate_image', input: { prompt, style: inferImageStyle(prompt), ...dimensions } }],
    stopReason: nexus ? 'deterministic-nexus-image-generator' : 'direct-image-intent',
  })
}

/**
 * Qwen website chain: generate -> create repo -> publish -> wait for Pages -> report. Each step is
 * chosen from this turn's real tool results, so a reload or retry resumes at the first missing step.
 */
function nextSiteStep(request: AIRequest, model: string, selected: ProviderId): { success: true; response: AIResponse } | { success: false; error: AIError } | undefined {
  const text = latestUserTask(request)
  if (!request.tools?.some(t => t.name === 'qwen_reason') || !isSiteDeployRequest(text)) return undefined
  const call = (name: string, input: Record<string, unknown>, step: string) => success({ text: '', provider: selected, model, toolCalls: [{ id: `site-${step}-${Date.now()}`, name, input }], stopReason: `deterministic-site-${step}` })
  const fail = (message: string) => ({ success: false as const, error: classifyError(new Error(message), selected) })

  const generated = toolResultFor(request, 'qwen_reason')
  if (!generated) return call('qwen_reason', { task: siteGenerationTask(text), profile: 'site', nexus_learn: true, ...chainGuidance(text) }, 'generate')
  if (isFailure(generated) || !isSuccessfulQwenToolResult(generated)) return fail(`Qwen/Qwen3-8B could not generate the site, so nothing was published. ${generated.slice(0, 300)}`)
  const html = extractSiteHtml(generated.split('\n\n').slice(1).join('\n\n'))
  if (!html) return fail('Qwen/Qwen3-8B returned an incomplete or repetitive page (no complete <html>...</html> document), so nothing was published. Try a shorter request, or use Kimi or Claude for larger sites.')

  const created = toolResultFor(request, 'github_create_repo')
  if (!created) return call('github_create_repo', { name: siteRepoName(text), description: `Website generated by ForgeClaw (Qwen/Qwen3-8B): ${text.slice(0, 120)}` }, 'repo')
  const target = isFailure(created) ? null : parseCreatedRepo(created)
  if (!target) return fail(`The site was generated but its repository could not be created, so nothing was published. ${created.slice(0, 300)}`)

  const published = toolResultFor(request, 'github_publish_site')
  if (!published) return call('github_publish_site', { owner: target.owner, repo: target.repo, files: [{ path: 'index.html', content: html }], message: `Publish ${target.repo} (generated by Qwen/Qwen3-8B)` }, 'publish')
  const commit = isFailure(published) ? null : parsePublishedCommit(published)
  if (!commit) return fail(`Publishing to ${target.owner}/${target.repo} failed. ${published.slice(0, 300)}`)

  const status = toolResultFor(request, 'github_pages_status')
  if (!status) return call('github_pages_status', { owner: target.owner, repo: target.repo, commit, wait_seconds: 240 }, 'verify')
  const url = /site: (https:\/\/\S+)/.exec(status)?.[1] ?? /site: (https:\/\/\S+)/.exec(published)?.[1] ?? `https://${target.owner.toLowerCase()}.github.io/${target.repo}/`
  const built = /: built\b/.test(status) && !isFailure(status)
  const answer = built
    ? `Your site is live: ${url}\n\nRepository: https://github.com/${target.owner}/${target.repo} (commit ${commit.slice(0, 7)}, built by GitHub Pages). Generated by Qwen/Qwen3-8B as a single index.html.`
    : `Your site was published to https://github.com/${target.owner}/${target.repo} (commit ${commit.slice(0, 7)}), but the GitHub Pages build is not confirmed yet:\n${status.split('\n')[0]}\nIt should appear at ${url} once the build finishes.`
  return success({ text: answer, provider: selected, model: 'Qwen/Qwen3-8B site chain', stopReason: built ? 'qwen-site-complete' : 'qwen-site-unverified' })
}

/**
 * Qwen self-sculpt chain: read -> rewrite -> sculpt_self (build-validated PR) -> report. Chosen from
 * this turn's real tool results, so a retry resumes at the first missing step.
 */
function nextSculptStep(request: AIRequest, model: string, selected: ProviderId): { success: true; response: AIResponse } | { success: false; error: AIError } | undefined {
  const text = latestUserTask(request)
  const path = sculptTarget(text)
  if (!path || !request.tools?.some(t => t.name === 'qwen_reason')) return undefined
  const call = (name: string, input: Record<string, unknown>, step: string) => success({ text: '', provider: selected, model, toolCalls: [{ id: `sculpt-${step}-${Date.now()}`, name, input }], stopReason: `deterministic-sculpt-${step}` })
  const fail = (message: string) => ({ success: false as const, error: classifyError(new Error(message), selected) })

  const read = toolResultFor(request, 'github_read_file')
  if (!read) return call('github_read_file', { path }, 'read')
  const file = readFileBody(read)
  if ('error' in file) return fail(`Self-sculpt of ${path} stopped before any change: ${file.error}`)

  const rewritten = toolResultFor(request, 'qwen_reason')
  if (!rewritten) return call('qwen_reason', { task: sculptTask(text, path, file.content), profile: 'code', nexus_learn: true, ...chainGuidance(text) }, 'rewrite')
  if (isFailure(rewritten) || !isSuccessfulQwenToolResult(rewritten)) return fail(`Qwen/Qwen3-8B could not rewrite ${path}, so nothing was proposed. ${rewritten.slice(0, 300)}`)
  const next = extractRewrittenFile(rewritten.split('\n\n').slice(1).join('\n\n'), file.content)
  if ('error' in next) return fail(`${next.error}, so nothing was proposed for ${path}.`)

  const proposed = toolResultFor(request, 'sculpt_self')
  if (!proposed) return call('sculpt_self', { file_path: path, content: next.content, before_content: file.content, reason: `Qwen/Qwen3-8B self-sculpt: ${text.replace(/\s+/g, ' ').slice(0, 200)}` }, 'propose')
  if (isFailure(proposed)) return fail(`The self-sculpt proposal for ${path} did not go through. ${proposed.replace(/^\s*\[TOOL ERROR\]\s*/i, '').slice(0, 400)}`)
  return success({ text: proposed.replace(/^✓\s*/, ''), provider: selected, model: 'Qwen/Qwen3-8B self-sculpt chain', stopReason: 'qwen-sculpt-complete' })
}

/**
 * NEXUS guidance for the fixed chains, which build their own task and so skip buildQwenTaskPayload. The cap is small
 * because the window is 8K tokens and the sculpt task carries a whole source file.
 */
const CHAIN_GUIDANCE_CHARS = 600
function chainGuidance(task: string): { context?: string } {
  const text = nexusGuidanceForQwen(task, { maxChars: CHAIN_GUIDANCE_CHARS }).text
  return text ? { context: text } : {}
}

function shouldBootstrapQwenReasoning(request: AIRequest, providerId: ProviderId): boolean {
  if (!isQwenProvider(providerId) || !request.tools?.some(t => t.name === 'qwen_reason')) return false
  if (failedQwenToolResult(request)) return false
  const latest = latestCurrentToolResult(request)
  return !latest || latest.name !== 'qwen_reason'
}
/** Router-issued: the Qwen dispatch that writes a text answer the Nexus checkpoint routed to (see the Nexus branch). */
export const NEXUS_QWEN_ANSWER_STOP_REASON = 'deterministic-nexus-qwen-answer'
/**
 * The request without its nexus_reason dispatches and their segments. Qwen is asked the owner's question with the real
 * conversation and real tool results; the checkpoint's segment is neither (buildQwenToolInput would carry it as a result).
 */
function withoutNexusSegments(request: AIRequest): AIRequest {
  const ids = new Set<string>()
  for (const m of request.messages) if (m.role === 'assistant') for (const call of m.tool_calls ?? []) if (call.name === 'nexus_reason') ids.add(call.id)
  return { ...request, messages: request.messages.filter(m => {
    if (m.role === 'tool') return !(m.tool_call_id && ids.has(m.tool_call_id))
    if (m.role === 'assistant' && m.tool_calls?.length && m.tool_calls.every(c => ids.has(c.id))) return Boolean(m.content?.trim())
    return true
  }) }
}
function buildQwenToolInput(request: AIRequest): { task: string; context?: string } {
  const turn = currentTurnMessages(request); const task = [...turn].reverse().find(m => isTaskUserMessage(m))?.content || ''; const names = new Map<string, string>()
  for (const message of turn) if (message.role === 'assistant') for (const call of message.tool_calls ?? []) names.set(call.id, call.name)
  const verified = turn.filter(m => m.role === 'tool' && m.tool_call_id && !/^\s*(?:\[TOOL ERROR\]|\[GUARDIAN (?:BLOCKED?|REJECTED)\])/i.test(m.content)).map(m => `${names.get(m.tool_call_id!) || 'tool'} result:\n${m.content}`).join('\n\n')
  // The workflow never sees request.systemPrompt, so the selected UI language rides in the task.
  // Earlier turns (everything before this turn's user message) ride in the context; the workflow never sees request.messages.
  const turnStart = request.messages.length - turn.length
  const payload = buildQwenTaskPayload(task, verified, formatQwenConversation(request.messages.slice(0, turnStart)))
  // The date rides in the task too, so the model knows how old its own knowledge is.
  return { ...payload, task: `${withResponseLanguage(payload.task, request.responseLanguage)}\n\n${currentDateNote()}` }
}

/**
 * The next step of a research request under Nexus Intelligence, the same chain as the Qwen provider's: deep_research, one
 * web_search fallback when it finds nothing, then qwen_reason over the sources. Undefined once Qwen has the turn (its
 * result is handled by the Nexus branch's Qwen-answer rules). Router-issued calls ('deterministic-' stop reasons) run
 * though the Nexus provider offers only nexus_reason.
 */
function nexusResearchStep(request: AIRequest, selected: ProviderId, model: string): { success: true; response: AIResponse } | { success: false; error: AIError } | undefined {
  if (currentTurnMessages(request).some(m => m.role === 'assistant' && m.tool_calls?.some(call => call.name === 'qwen_reason'))) return undefined
  const question = latestUserTask(request)
  const research = toolResultFor(request, 'deep_research')
  if (research === undefined) {
    return success({ text: '', provider: selected, model, toolCalls: [{ id: `bootstrap-research-${Date.now()}`, name: 'deep_research', input: { question: question.slice(0, 1000), max_sources: 6 } }], stopReason: 'deterministic-deep-research' })
  }
  if (isFailure(research)) {
    // A Guardian block is a verdict, not a retrieval miss: it stands (the Qwen provider's rule).
    if (/^\s*\[GUARDIAN/i.test(research)) return { success: false, error: classifyError(new Error(`Deep research gathered no usable sources, so Qwen/Qwen3-8B was not asked to answer from memory. ${research.replace(/^\s*\[TOOL ERROR\]\s*/i, '').slice(0, 400)}`), selected) }
    const found = toolResultFor(request, 'web_search')
    if (found === undefined) {
      return success({ text: '', provider: selected, model, toolCalls: [{ id: `research-web-fallback-${Date.now()}`, name: 'web_search', input: { query: question.slice(0, 500), count: 6 } }], stopReason: 'deterministic-research-web-fallback' })
    }
    if (isFailure(found) || /^\s*No results for\b/i.test(found)) {
      return success({ text: `Deep research and a web search both found no readable sources for "${question.slice(0, 300)}", so this question cannot be answered from sources right now — and it has not been answered from the model's memory instead. Try rephrasing the question, or ask about a narrower part of it.`, provider: selected, model, stopReason: 'deterministic-research-no-sources' })
    }
  }
  return qwenAnswerCall(request, selected, model, 'research')
}

/** The qwen_reason call that hands a Nexus turn to Qwen. The reason rides in the call id, so the answer step can name it. */
const NEXUS_QWEN_CALL_PREFIX = 'nexus-qwen-answer-'
function qwenAnswerCall(request: AIRequest, selected: ProviderId, model: string, reason: NexusFallbackReason): { success: true; response: AIResponse } {
  return success({ text: '', provider: selected, model, toolCalls: [{ id: `${NEXUS_QWEN_CALL_PREFIX}${reason}--${Date.now()}`, name: 'qwen_reason', input: buildQwenToolInput(withoutNexusSegments(request)) }], stopReason: NEXUS_QWEN_ANSWER_STOP_REASON })
}
const FALLBACK_REASONS: readonly NexusFallbackReason[] = ['text-answer', 'cut-off-call', 'failed-segment', 'garbled-call', 'nexus-run-failed', 'not-dispatched', 'research']
/** Why Qwen has this turn, read from its handoff call ('text-answer' for a call from before reasons were recorded). */
function nexusFallbackReason(request: AIRequest): NexusFallbackReason {
  const call = currentTurnMessages(request).flatMap(m => m.tool_calls ?? []).reverse().find(c => c.name === 'qwen_reason' && c.id.startsWith(NEXUS_QWEN_CALL_PREFIX))
  const reason = call?.id.slice(NEXUS_QWEN_CALL_PREFIX.length).split('--')[0] as NexusFallbackReason | undefined
  return reason && FALLBACK_REASONS.includes(reason) ? reason : 'text-answer'
}

/** A successful look-up in this turn: a deep_research or web_search result that is not a failure or an empty search. */
function hasResearchEvidence(request: AIRequest): boolean {
  return ['deep_research', 'web_search'].some(name => {
    const found = toolResultFor(request, name)
    return found !== undefined && !isFailure(found) && !/^\s*No results for\b/i.test(found)
  })
}

/**
 * Qwen takes the answer under Nexus Intelligence. A research request with no sources yet in this turn first runs the
 * research chain (nexusResearchStep), so Qwen never answers a research question from memory; Nexus's own successful
 * search counts as the sources.
 */
function nexusQwenHandoff(request: AIRequest, selected: ProviderId, model: string, reason: NexusFallbackReason): { success: true; response: AIResponse } | { success: false; error: AIError } {
  if (isResearchRequest(latestUserTask(request)) && !hasResearchEvidence(request)) {
    const step = nexusResearchStep(request, selected, model)
    if (step) return step
  }
  return qwenAnswerCall(request, selected, model, reason)
}

export async function sendViaRouter(request: AIRequest, apiKey: string, providerId: ProviderId = DEFAULT_PROVIDER): Promise<{ success: true; response: AIResponse } | { success: false; error: AIError }> {
  const choice = await getBestProvider(apiKey, providerId, request.model || ''); const selected = choice.providerId; const provider = providers[selected]
  const lastUser = [...request.messages].reverse().find(m => isTaskUserMessage(m))
  // Image requests go straight to the Nexus image generator under every provider (owner order 2026-12-06: "it should go
  // straight to the Nexus image generator, which is Flux Klein"). The generate-image workflow is Nexus Intelligence's image
  // generator (FLUX.2 klein 4B at up to 512x512). Before this order the Nexus language model decided first, under the
  // 2026-11-11 correction ("Nexus has an image generator"): the Run 38 checkpoint answered image requests with garbled tool
  // calls (2026-12-06: "make me an image of smart dust" came back as a broken github_read_file call), and the picture only
  // came from the image guarantee a whole Nexus run later. Attribution stays truthful: under Nexus the call carries the
  // guaranteed prefix and stopReason 'deterministic-nexus-image-generator', so the turn says ForgeClaw's router called the
  // generator and the language model did not (NEXUS_IMAGE_GENERATOR_NOTE). The guarantee after a Nexus segment below stays
  // as a safety net. Every image request searches for its subject first (nextImageResearchStep).
  // A redraw follow-up ("Re render your version of it", owner report 2026-12-06) names no subject of its own; it is resolved
  // from the conversation (imageRedraw.ts) and then goes the same way as an image request. Before this it reached the
  // Nexus language model, which answered with a garbled spawn_agent call.
  const imageRequested = Boolean(lastUser && isImageGenerationRequest(lastUser.content))
  // A picture of "it" (owner, 2026-12-14) goes the redraw's way: drawn from what the conversation says "it" is.
  const redraw = lastUser && !imageRequested ? redrawAskFor(request, lastUser) : lastUser ? referenceAskFor(request, lastUser) : undefined
  const researchStep = imageRequested || redraw ? nextImageResearchStep(request, choice.model, selected, redraw) : undefined
  if (researchStep) return researchStep
  // A turn where Nexus was already asked (a session from before this order) keeps the guarantee path below, so a call the
  // model issued itself is still attributed to the model.
  if (lastUser && (imageRequested || redraw) && !hasToolResult(request, 'generate_image')
    && !(isNexusIntelligenceProvider(selected) && hasToolResult(request, 'nexus_reason'))) {
    const prompt = redraw ? redraw.draw : extractImagePrompt(lastUser.content)
    const nexus = isNexusIntelligenceProvider(selected)
    return success({
      text: '', provider: selected, model: nexus ? NEXUS_MODEL_ID : choice.model,
      toolCalls: [{ id: `${nexus ? NEXUS_IMAGE_GUARANTEE_ID : 'direct-image-'}${Date.now()}`, name: 'generate_image', input: { prompt, style: inferImageStyle(prompt), ...inferImageDimensions(redraw ? redraw.subject : prompt) } }],
      stopReason: nexus ? 'deterministic-nexus-image-generator' : 'direct-image-intent',
    })
  }
  // Coding requests go to the coding model by themselves (owner directive 2026-12-07: "anytime
  // there's a coding call, I want it to reach the coding model by itself"), under the default
  // Qwen route and Nexus. Only a fresh user turn (no tool loop in progress) is routed. The relay
  // records every coding call for NEXUS. Unreachable/refused → fall through to the selected
  // provider, so a coding ask is always answered.
  // Execution loop (2026-12-11): when the turn offers repository/shell tools, the coder gets the allowlisted subset
  // (codingModel.ts) and its tool calls run through App.tsx's loop like any provider's — executeTool, Guardian, offer
  // check, loop detection. A tool result answering a coder call comes back here, to the coder, until it reports or
  // CODER_MAX_STEPS is spent (then one last call without tools forces the report).
  const sinceUser = lastUser ? request.messages.slice(request.messages.lastIndexOf(lastUser) + 1) : []
  const coderLoop = !!lastUser && isCoderLoopInProgress(sinceUser)
  const freshCodingTurn = !!lastUser && request.messages[request.messages.length - 1] === lastUser && isCodingRequest(lastUser.content)
  if ((isQwenProvider(selected) || isNexusIntelligenceProvider(selected)) && (freshCodingTurn || coderLoop)) {
    const steps = coderStepsTaken(sinceUser)
    const budgetSpent = steps >= CODER_MAX_STEPS
    // The coder gets the current turn only — the task plus this turn's own tool rounds. The whole
    // chat history is noise for a repo task (observed live 2026-12-11: 26 unrelated messages,
    // ~6.8k prompt tokens of chat, ahead of the directive); the system prompt carries the standing
    // context the coder needs.
    const coderMessages = lastUser ? [lastUser, ...sinceUser] : request.messages
    const coded = await callCodingModel({ systemPrompt: request.systemPrompt, messages: coderMessages, tools: coderTools(request.tools), budgetSpent, signal: request.signal, retryTransient: coderLoop })
    const codingFailure = coded && 'failure' in coded ? coded.failure : undefined
    if (coded && !('failure' in coded)) {
      if (coded.toolCalls?.length) return success({ text: coded.text, provider: 'coding-model', model: coded.model, toolCalls: coded.toolCalls, stopReason: 'coding-tool-call' })
      return success({ text: coded.text, provider: 'coding-model', model: coded.model, stopReason: 'coding-intent' })
    }
    // Mid-loop, the conversation is the coder's own tool rounds; handing it to another model would be a silent switch.
    // The reason rides in the message: "stopped answering" alone left the 2026-12-13 failure undiagnosable.
    if (coderLoop) return { success: false, error: classifyError(new Error(`The coding model stopped answering after ${steps} tool round${steps === 1 ? '' : 's'}${codingFailure ? ` (${codingFailure})` : ''}; nothing further ran. The tool results above are real; ask again to resume.`), 'coding-model') }
  }
  const prior = latestCurrentToolResult(request)
  // A picture comes first: greetings, repository evidence and research would all answer without it.
  const imageStep = isQwenProvider(selected) || isNexusIntelligenceProvider(selected)
    ? nextImageStep(request, choice.model, selected)
    : undefined
  if (imageStep) return imageStep
  // Every message reaches the model: there is no canned reply for greetings, thanks or one-word answers (owner's rule, 2026-11-04).
  if (isQwenProvider(selected) && prior?.name === 'qwen_reason' && isGuardianBlockedResult(prior.content)) return { success: false, error: classifyError(new Error(`Guardian blocked the Qwen/Qwen3-8B reasoning step. ${prior.content.slice(0, 300)}`), selected) }
  // Repository facts must be established before Qwen receives a coding or
  // repository-oriented task. Previously this check ran first, so a request
  // exposing both tools could dispatch Qwen without a verified HEAD result;
  // the model then produced plausible-looking but unsupported commit answers.
  // A website request on Qwen runs the fixed generate -> repo -> publish -> verify chain.
  const siteStep = isQwenProvider(selected) ? nextSiteStep(request, choice.model, selected) : undefined
  if (siteStep) return siteStep
  // "Improve <file>" on Qwen runs the fixed read -> rewrite -> sculpt_self chain. Nexus has only a
  // 640-token window, so self-sculpt requests explicitly hand off to that same Qwen chain instead of
  // asking Nexus to emit a whole-file rewrite. The returned provider is Qwen, so the UI and learning
  // lineage name the engine that actually performed the work.
  const nexusSculptHandoff = isNexusIntelligenceProvider(selected) && !!sculptTarget(latestUserTask(request))
  const sculptStep = isQwenProvider(selected) || nexusSculptHandoff
    ? nextSculptStep(request, nexusSculptHandoff ? 'qwen3-8b' : choice.model, nexusSculptHandoff ? 'qwen' : selected)
    : undefined
  if (sculptStep) return sculptStep
  // Research before repository evidence: a research question that mentions GitHub needs sources, not HEAD.
  if (shouldBootstrapResearch(request, selected)) {
    const question = latestUserTask(request).slice(0, 1000)
    return success({ text: '', provider: selected, model: choice.model, toolCalls: [{ id: `bootstrap-research-${Date.now()}`, name: 'deep_research', input: { question, max_sources: 6 } }], stopReason: 'deterministic-deep-research' })
  }
  const research = isQwenProvider(selected) ? researchToolResult(request) : undefined
  if (research && isFailure(research.content)) {
    // A Guardian block is a verdict, not a retrieval miss: it stands, and no fallback routes around it.
    if (/^\s*\[GUARDIAN/i.test(research.content)) {
      return { success: false, error: classifyError(new Error(`Deep research gathered no usable sources, so Qwen/Qwen3-8B was not asked to answer from memory. ${research.content.replace(/^\s*\[TOOL ERROR\]\s*/i, '').slice(0, 400)}`), selected) }
    }
    // A retrieval miss is a finding, not a crash (owner hit this live, 2026-11-29: a research request
    // died as "internal tool failed" when deep research found no readable sources). Degrade instead:
    // one web_search fallback — its results are readable sources too and ride into Qwen's context as
    // verified tool evidence like any other result. If the search also comes up empty, the turn ends
    // with the miss reported as the result. What never happens on this path: Qwen answering a research
    // question from memory and looking sourced.
    const found = toolResultFor(request, 'web_search')
    if (found === undefined && request.tools?.some(t => t.name === 'web_search')) {
      return success({ text: '', provider: selected, model: choice.model, toolCalls: [{ id: `research-web-fallback-${Date.now()}`, name: 'web_search', input: { query: latestUserTask(request).slice(0, 500), count: 6 } }], stopReason: 'deterministic-research-web-fallback' })
    }
    if (found === undefined || isFailure(found) || /^\s*No results for\b/i.test(found)) {
      const question = latestUserTask(request).slice(0, 300)
      const searched = found === undefined ? 'Deep research found no readable sources' : 'Deep research and a web search both found no readable sources'
      return success({ text: `${searched} for "${question}", so this question cannot be answered from sources right now — and it has not been answered from the model's memory instead. Try rephrasing the question, or ask about a narrower part of it.`, provider: selected, model: choice.model, stopReason: 'deterministic-research-no-sources' })
    }
    // The web search found sources: fall through and let Qwen reason over them.
  }
  if (!research && shouldBootstrapRepositoryEvidence(request, selected)) return success({ text: '', provider: selected, model: choice.model, toolCalls: [{ id: `bootstrap-repo-state-${Date.now()}`, name: 'github_repo_state', input: {} }], stopReason: 'deterministic-repository-evidence' })
  // Nexus Intelligence runs its own deterministic loop, mirroring nexus-llm/train/loop.py:
  // dispatch a segment -> a segment ending in a call becomes a normal app tool call -> the
  // tool result is injected into the next dispatch's transcript -> the segment that answers
  // ends the turn. Nothing here touches the Qwen path (or vice versa).
  if (isNexusIntelligenceProvider(selected)) {
    // 2026-12-14 (owner): "Under Nexus Intelligence, Qwen is still rendering and doing everything. Just Nexus is listening."
    // A research request was refused here ("switch to Qwen"). It is now answered by Qwen from sources: see nexusQwenHandoff.
    // Nexus is dispatched first and keeps any tool decision it makes. Once a research chain has started (the handoff
    // below started it because Nexus answered without a search), the chain runs to Qwen's answer.
    if (isResearchRequest(latestUserTask(request)) && toolResultFor(request, 'deep_research') !== undefined) {
      const step = nexusResearchStep(request, selected, choice.model)
      if (step) return step
    }
    const failed = failedNexusToolResult(request)
    if (failed) {
      // 2026-12-07 (run 47923672817: trimmed prompt, completion_tokens=0, nexus-result-extract threw): an empty or
      // failed FIRST segment is a defer under "Qwen answers, Nexus learns" — Qwen gets the turn with the same input a
      // text segment would have used. Once Qwen has the turn, its result below decides it (no second handoff). A failure
      // after Nexus's own tool calls still ends the turn as an error.
      const turnMessages = currentTurnMessages(request)
      const qwenHasTurn = turnMessages.some(m => m.role === 'assistant' && m.tool_calls?.some(call => call.name === 'qwen_reason'))
      if (!qwenHasTurn) {
        // A failed segment after Nexus's own tool calls goes to Qwen too (2026-12-14: Qwen renders every answer).
        if (NEXUS_DIRECT_ANSWERS === 'qwen') {
          return nexusQwenHandoff(request, selected, choice.model, 'nexus-run-failed')
        }
        return { success: false, error: classifyError(new Error(failed.content.replace(/^\s*\[TOOL ERROR\]\s*/i, '').trim().slice(0, 500)), selected) }
      }
    }
    const latest = latestCurrentToolResult(request)
    // The other half of the text-answer handoff below: Qwen's answer ends the turn, labelled as Qwen's. A failed Qwen run
    // ends it as an error; the checkpoint's own unreliable text is not shown in its place.
    const qwenFailed = failedQwenToolResult(request)
    if (qwenFailed) return { success: false, error: classifyError(new Error(qwenFailed.content.replace(/^\s*\[TOOL ERROR\]\s*/i, '').trim().slice(0, 500)), selected) }
    if (latest?.name === 'qwen_reason' && isSuccessfulQwenToolResult(latest.content)) {
      const answer = stripReasoningArtifacts(latest.content.split('\n\n').slice(1).join('\n\n').trim())
      if (!answer) return { success: false, error: classifyError(new Error('Qwen/Qwen3-8B generated an empty or garbled response. Please try rephrasing your question.'), selected) }
      // Answer only (owner 2026-12-07): attribution stays in provider/model, never appended to the text.
      return success({ text: answer, provider: selected, model: qwenRunLabel(qwenCheckpointLabel(latest.content)), stopReason: 'nexus-qwen-answer-complete', fallback: { carrier: 'qwen', reason: nexusFallbackReason(request) } })
    }
    if (latest?.name === 'nexus_reason' && isSuccessfulNexusToolResult(latest.content)) {
      const segment = latest.content.split('\n\n').slice(1).join('\n\n').trim()
      const parsed = parseNexusSegment(segment)
      // The image guarantee (see the note above the direct-image intercept): the request is for an
      // image, no generate_image call has completed in this turn, and this segment is not one.
      if (lastUser && (imageRequested || redraw) && !hasToolResult(request, 'generate_image') && !(parsed.kind === 'call' && parsed.name === 'generate_image')) {
        const imagePrompt = redraw ? redraw.draw : extractImagePrompt(lastUser.content)
        return success({ text: '', provider: selected, model: NEXUS_MODEL_ID, toolCalls: [{ id: `${NEXUS_IMAGE_GUARANTEE_ID}${Date.now()}`, name: 'generate_image', input: { prompt: imagePrompt, style: inferImageStyle(imagePrompt), width: 512, height: 512 } }], stopReason: 'deterministic-nexus-image-generator' })
      }
      if (parsed.kind === 'failed') {
        // Truncated tool-call segment (Pad Crew repair spec): the partial call is
        // discarded — a 'failed' parse yields no tool call, so it can never execute —
        // and the segment is re-requested for the same step, bounded at
        // NEXUS_MAX_SEGMENT_RETRIES. The re-dispatch rebuilds the same dispatch input
        // (the transcript holds only completed calls, so nothing about the step
        // changes), and its stopReason makes the send loop record the step as a
        // `retry-segment` ledger step.
        // 2026-12-14 (owner): under "Qwen answers, Nexus learns" there is no re-request. The 07:46Z specimen (Query Runner
        // 49238027918) re-dispatched the same 233-token prompt twice and got the same 256-token cut-off each time: the
        // retries cost two minutes and changed nothing. The cut-off segment is kept in the turn as training material.
        if (NEXUS_DIRECT_ANSWERS !== 'qwen' && parsed.truncatedCall && request.tools?.some(t => t.name === 'nexus_reason')
          && trailingTruncatedNexusSegments(request) <= NEXUS_MAX_SEGMENT_RETRIES) {
          return success({ text: '', provider: selected, model: choice.model, toolCalls: [{ id: `retry-nexus-${Date.now()}`, name: 'nexus_reason', input: buildNexusToolInput(request) }], stopReason: NEXUS_SEGMENT_RETRY_STOP_REASON })
        }
        // 2026-12-14 (owner's live turn "… about parallel realities": three cut-off segments ended as STATUS: BLOCKED,
        // "Fix that please"): Qwen writes every answer under Nexus Intelligence, so a segment Nexus could not finish, or any
        // other failed segment, hands the answer to Qwen on the first failure instead of ending the turn.
        if (NEXUS_DIRECT_ANSWERS === 'qwen') return nexusQwenHandoff(request, selected, choice.model, parsed.truncatedCall ? 'cut-off-call' : 'failed-segment')
        return { success: false, error: classifyError(new Error(parsed.message), selected) }
      }
      if (parsed.kind === 'call') {
        const { calls } = buildNexusTranscript(currentTurnMessages(request))
        // 2026-12-13 (owner's live turn, "Good morning tell me the interesting fact of the day", nexus-1797187174001-p5imfo):
        // the first segment called web_search with a subword-loop query ("tay likevancing factvationvationvation…"), the
        // search found nothing, and the next segment's garbage was shown under a BLOCKED notice. A first call whose
        // arguments are a decoder loop is not a tool decision: it is handed to Qwen like a first-segment text answer, and
        // the call is never run.
        if (NEXUS_DIRECT_ANSWERS === 'qwen' && calls === 0 && hasDegenerateArguments(parsed.input)) {
          return nexusQwenHandoff(request, selected, choice.model, 'garbled-call')
        }
        if (calls < NEXUS_MAX_CALLS) {
          return success({ text: '', provider: selected, model: NEXUS_MODEL_ID, toolCalls: [{ id: parsed.name === 'generate_image' ? `${NEXUS_IMAGE_CALL_ID}${Date.now()}` : `nexus-call-${Date.now()}`, name: parsed.name, input: parsed.input }], stopReason: 'nexus-tool-call' })
        }
        // The graded loop's call cap: the model still wants a tool, but the loop is over.
        // Name the un-run call instead of showing its raw segment — call JSON is not prose.
        return success({ text: `Nexus Intelligence reached its ${NEXUS_MAX_CALLS}-call loop limit still mid-task. Its last segment was a call to \`${parsed.name}\` that was not run.`, provider: selected, model: NEXUS_MODEL_ID, stopReason: 'nexus-call-cap' })
      }
      // Owner ruling 2026-12-06, "Qwen answers, Nexus learns" (seat.json direct_answers 'qwen'). Measured on the seated
      // checkpoint the same day: no prompt or decoding change makes it answer an open question ("What's your theory on life"
      // came back as a subword loop; asked alone, as a gmail_send call; "Who are you?" as trading text). So when the first
      // segment of a turn is a text answer (route:direct, or route:defer, the model's own "not mine"), Qwen3-8B writes the
      // answer instead and the turn says so. Nexus keeps every tool decision, and an answer after its own tool calls stays
      // its own (graded: closed loop 13/18): a Qwen answer written from Nexus's tool results would train Nexus to answer
      // without the tool. The Qwen run is mirrored with its question, so it becomes Nexus training data
      // (nexus-llm/intake/qwen_harvest.py). It ends when a seat sets direct_answers to 'nexus' (seat_publish.py).
      // 2026-12-07: any first-segment text goes to Qwen, marker or not — an unmarked segment showed raw checkpoint garbage.
      // 2026-12-13: the same holds when every tool call Nexus made this turn failed — its text then rests on no evidence
      // (the closed-loop grade is for answers written from real tool results), so the answer is Qwen's. The failed call
      // stays in the turn, so the app's tool-failure notice still reports it.
      // 2026-12-14 (owner, after "Give me a declassified CIA document … elaborate" came back as Nexus's 6-token "Age",
      // written from a context-trimmed segment after its own web_search): "even under the Nexus Intelligence provider,
      // Qwen is supposed to lead and render that response either way … Nexus is listening." So every text answer is
      // Qwen's, after Nexus's own tool calls too. Qwen reads the same verified tool results (buildQwenToolInput); Nexus
      // keeps its tool decisions, which run and are recorded as before.
      if (NEXUS_DIRECT_ANSWERS === 'qwen') {
        return nexusQwenHandoff(request, selected, choice.model, 'text-answer')
      }
      // Shown verbatim (the owner's order: Nexus alone), with a standing note so an incoherent answer to a
      // general question reads as the model's limit, not as a broken app (owner report 2026-11-12).
      // The one filter applied is the repetition-loop cut the Qwen path already gets: a verbatim
      // loop is a decoder failure, not the model's answer.
      return success({ text: truncateRepetitionLoop(parsed.text), provider: selected, model: NEXUS_MODEL_ID, stopReason: 'nexus-synthesis-complete' })
    }
    // A guaranteed image ends the turn here, truthfully attributed: re-dispatching the checkpoint
    // that just declined the call would only append its off-task text under the picture.
    const guaranteed = guaranteedImageResult(request)
    if (guaranteed) {
      if (/^\s*\[(?:TOOL ERROR|GUARDIAN (?:BLOCKED?|REJECTED))\]/i.test(guaranteed.content)) return { success: false, error: classifyError(new Error(guaranteed.content.replace(/^\s*\[TOOL ERROR\]\s*/i, '').trim().slice(0, 500)), selected) }
      return success({ text: NEXUS_IMAGE_GENERATOR_NOTE, provider: selected, model: NEXUS_MODEL_ID, stopReason: 'nexus-image-generator-complete' })
    }
    // A request to run a simulation is answered here, at the start of a turn (simulationRequest.ts): no tool can run one since
    // MiroFish was removed, the checkpoint cannot run the in-house swarm yet, and dispatching it would spend a GitHub Actions run
    // to print word salad (owner report 2026-11-14). Nexus is not asked, so the text is ForgeClaw's, and says so.
    if (lastUser && latestCurrentToolResult(request) === undefined && isSimulationRequest(lastUser.content)) {
      return success({ text: SIMULATION_UNAVAILABLE_NOTICE, provider: selected, model: NEXUS_MODEL_ID, stopReason: 'deterministic-nexus-simulation-notice' })
    }
    if (request.tools?.some(t => t.name === 'nexus_reason')) {
      return success({ text: '', provider: selected, model: choice.model, toolCalls: [{ id: `bootstrap-nexus-${Date.now()}`, name: 'nexus_reason', input: buildNexusToolInput(request) }], stopReason: 'deterministic-nexus-reasoning' })
    }
    // 2026-12-07 23:52 CST (owner's live turn, "Make one how they're described in the Bible"): the send loop
    // withholds every tool for a synthesis step (App.tsx noMoreTools), so a Nexus turn can arrive here with
    // nexus_reason never offered — that is not a dead end. Mid-turn (the turn already has completed tool
    // calls, buildNexusTranscript's count — including app-choreographed steps like the search-then-render
    // look-up), the next segment IS the synthesis: nexus_reason is this provider's voice, not a budgeted
    // tool, so dispatch it anyway. At turn start (no completed calls) Nexus was never engaged, and under
    // "Qwen answers, Nexus learns" the turn is Qwen's, with the same input the empty-segment handoff above
    // uses. The hard error remains only for the configuration where Nexus itself is the designated
    // answerer (direct_answers 'nexus').
    const nexusCalls = buildNexusTranscript(currentTurnMessages(request)).calls
    if (nexusCalls > 0) {
      return success({ text: '', provider: selected, model: choice.model, toolCalls: [{ id: `bootstrap-nexus-${Date.now()}`, name: 'nexus_reason', input: buildNexusToolInput(request) }], stopReason: 'deterministic-nexus-reasoning' })
    }
    if (NEXUS_DIRECT_ANSWERS === 'qwen') {
      return nexusQwenHandoff(request, selected, choice.model, 'not-dispatched')
    }
    return { success: false, error: classifyError(new Error('nexus-not-dispatched: the request reached the Nexus Intelligence provider without the nexus_reason tool, so no workflow was dispatched and GitHub Actions was never contacted.'), selected) }
  }
  if (shouldBootstrapQwenReasoning(request, selected)) return success({ text: '', provider: selected, model: choice.model, toolCalls: [{ id: `bootstrap-qwen-${Date.now()}`, name: 'qwen_reason', input: buildQwenToolInput(request) }], stopReason: 'deterministic-qwen-reasoning' })
  if (!(await provider.isConfigured(apiKey))) return { success: false, error: { class: 'AUTH_FAILURE', message: `${provider.label} API key or endpoint required.`, provider: selected, retryable: false } }
  try {
    const failed = failedQwenToolResult(request)
    if (isQwenProvider(selected) && failed) return { success: false, error: classifyError(new Error(failed.content.replace(/^\s*\[TOOL ERROR\]\s*/i, '').trim().slice(0, 500)), selected) }
    const latest = latestCurrentToolResult(request)
    if (isQwenProvider(selected) && latest?.name === 'qwen_reason' && isSuccessfulQwenToolResult(latest.content)) {
      const raw = latest.content.split('\n\n').slice(1).join('\n\n').trim()
      const answer = stripReasoningArtifacts(raw)
      // If filtering removed everything, the model echoed prompt fragments instead of answering
      if (!answer) {
        return { success: false, error: classifyError(new Error('Qwen/Qwen3-8B generated an empty or garbled response. Please try rephrasing your question.'), selected) }
      }
      const trimNote = promptTrimNote(latest.content)
      // D-016: attribute the SELECTED provider id, as every dispatch step above does — hardcoding 'qwen' here
      // made one session's answers flip between 'corpus' and 'qwen' attributions for the same Qwen workflow.
      if (answer) return success({ text: trimNote ? `${answer}\n\n${trimNote}` : answer, provider: selected, model: qwenRunLabel(qwenCheckpointLabel(latest.content)), stopReason: 'qwen-synthesis-complete' })
    }
    if (isQwenProvider(selected)) return { success: false, error: classifyError(new Error('qwen-not-dispatched: the request reached the Qwen/Qwen3-8B provider (provider id \'qwen\') without the qwen_reason tool, so no workflow was dispatched and GitHub Actions was never contacted.'), selected) }
    return success(selected === 'local' ? await sendLocalWithTimeout(request, apiKey) : await provider.send(request, apiKey))
  } catch (error) { return { success: false, error: classifyError(error, selected) } }
}
export async function isProviderConfigured(apiKey = '', providerId: ProviderId = DEFAULT_PROVIDER): Promise<boolean> { return await providers[providerId].isConfigured(apiKey) }
export function providerSupportsTools(modelId: string, providerId: ProviderId = DEFAULT_PROVIDER): boolean { return providers[providerId]?.supportsTools(modelId) ?? false }
export async function testProviderKey(apiKey = '', providerId: ProviderId = DEFAULT_PROVIDER, workspaceId?: string): Promise<void> { await providers[providerId].test(apiKey, workspaceId) }
export { moonshotProvider, corpusProvider, anthropicProvider, metaProvider, openrouterProvider, localInferenceProvider }
