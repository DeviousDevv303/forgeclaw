// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.

import sourceMap from './osintSources.json'

export const OSINT_MAX_CHARS = 1_200
export const OSINT_MIN_AGENTS = 2
export const OSINT_MAX_AGENTS = 4
export const OSINT_CHILD_TOOLS: readonly string[] = ['web_search', 'http_fetch']
const TASK_MAX_CHARS = 1_200
const ROLE_MAX_CHARS = 120
const RESULT_REPORT_CHARS = 1_500

export type OsintTargetType = 'username' | 'email' | 'phone' | 'domain-ip' | 'person-name' | 'topic' | 'image'
export type OsintCommand = { kind: 'run'; target: string; targetType: OsintTargetType } | { kind: 'usage'; message: string }

/** Target label for a pass whose only target is the attached image itself. */
export const OSINT_IMAGE_TARGET = 'attached image'

export const OSINT_USAGE =
  'Usage: /osint <target>. Example: /osint @example or /osint example.org. ' +
  `The target is classified as username, email, phone, domain/IP, person name, or topic, then researched with ${OSINT_MIN_AGENTS} to ${OSINT_MAX_AGENTS} read-only agents. ` +
  'You can also attach an image: with a target it is analyzed as evidence for the pass, and a bare /osint with an image runs a pass on the image itself.'

export const OSINT_VISITOR_NOTICE = 'No OSINT pass was run. /osint is the owner\'s command.'
export const OSINT_NEEDS_KEY_NOTICE =
  'No OSINT pass was run. The OSINT command needs a hosted model to plan the work and run its read-only agents, and none is set up: add a Kimi or OpenRouter key in Settings.'

export interface OsintSource { name: string; url: string; notes: string }
export const OSINT_SOURCES: Record<OsintTargetType, readonly OsintSource[]> = {
  username: sourceMap.username,
  email: sourceMap.email,
  phone: sourceMap.phone,
  'domain-ip': sourceMap['domain-ip'],
  'person-name': sourceMap['person-name'],
  topic: sourceMap.topic,
  image: sourceMap.image,
}

export function classifyOsintTarget(target: string): OsintTargetType {
  const value = target.trim()
  if (/^@?[a-z0-9][a-z0-9._-]{1,38}$/i.test(value) && !value.includes('.') && !value.includes(' ')) return 'username'
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return 'email'
  if (/^(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:\/[^\s]*)?$/i.test(value) || /^(?:\d{1,3}\.){3}\d{1,3}$/.test(value) || /^[0-9a-f:]{7,39}$/i.test(value)) return 'domain-ip'
  if (/^(?:\+?[0-9][0-9().\s-]{6,}[0-9])$/.test(value)) return 'phone'
  if (/^[\p{Lu}][\p{L}'-]*(?:\s+[\p{Lu}][\p{L}'-]*){1,2}$/u.test(value)) return 'person-name'
  return 'topic'
}

export function parseOsintCommand(text: string, options: { hasImage?: boolean } = {}): OsintCommand | null {
  const match = /^\/osint(?:\s+([\s\S]*))?$/i.exec(text.trim())
  if (!match) return null
  const target = (match[1] ?? '').trim()
  if (target.length < 2) {
    // An attached image is a target on its own: a bare /osint with a picture runs an image pass
    // instead of answering with usage. Without an image there is nothing to research.
    if (options.hasImage) return { kind: 'run', target: OSINT_IMAGE_TARGET, targetType: 'image' }
    return { kind: 'usage', message: OSINT_USAGE }
  }
  return { kind: 'run', target: target.slice(0, OSINT_MAX_CHARS), targetType: classifyOsintTarget(target) }
}

export const OSINT_IMAGE_SYSTEM =
  'You analyze one user-supplied image for an OSINT report. Transcribe every visible word exactly: usernames, display names, URLs, email addresses, phone numbers, license plates, signs, captions and watermarks. ' +
  'Then describe what the image shows: people (appearance and clothing only — never identify a person by face and never guess a real name), objects, logos and brands, the setting and any location clues, the language used, and the image kind (photo, screenshot, document). ' +
  'End with a short list of the searchable identifiers the image contains. Report only what is actually visible and say plainly what is not visible or not readable. Reply in at most 1,500 characters.'

export function osintImageTask(target: string, targetType: OsintTargetType): string {
  return targetType === 'image'
    ? 'Analyze the attached image. It is the target of this OSINT pass.'
    : `Analyze the attached image. It was supplied as evidence for an OSINT pass on this ${targetType}: ${target}`
}

export interface OsintAgentPlan { role: string; task: string; tools: string[]; droppedTools: string[] }
export type OsintPlan = { ok: true; agents: OsintAgentPlan[] } | { ok: false; reason: string }

export const OSINT_PLANNER_SYSTEM =
  `You split one OSINT target into ${OSINT_MIN_AGENTS} to ${OSINT_MAX_AGENTS} non-overlapping research lanes. ` +
  'Reply with JSON only, no prose and no code fence: {"agents":[{"role":"...","task":"...","tools":["..."]}]}. ' +
  'Each task must name the exact target and be self-contained. Use only the supplied public source map and public web research. ' +
  `Allowed child tools are read-only: ${OSINT_CHILD_TOOLS.join(', ')}. http_fetch may use GET only. ` +
  'Never log in, submit forms, mutate a remote service, scrape in bulk, infer a profile, or present a search snippet as a visited page. ' +
  'Every report item must begin with exactly one label: CONFIRMED FINDING (page fetched), CLAIM (search snippet only), or UNCHECKED SOURCE (link named but not checked). ' +
  'When the brief includes an attached image analysis, build lanes around the searchable identifiers it contains.'

export function osintPlannerTask(target: string, targetType: OsintTargetType, imageAnalysis?: string | null): string {
  const sources = OSINT_SOURCES[targetType].map(source => `${source.name}: ${source.url} — ${source.notes}`).join('\n')
  const base = `Today is ${new Date().toISOString().slice(0, 10)}. Target type: ${targetType}\nTarget: ${target}\n\nPruned source map (derived from the OSINT Framework):\n${sources}`
  return imageAnalysis
    ? `${base}\n\nAttached image analysis (the hosted model analyzed the user-supplied image directly; its identifiers are first-party evidence for planning):\n${imageAnalysis}`
    : base
}

export function parseOsintPlan(reply: string): OsintPlan {
  const start = reply.indexOf('{'), end = reply.lastIndexOf('}')
  if (start < 0 || end <= start) return { ok: false, reason: 'the planner did not return JSON' }
  let parsed: unknown
  try { parsed = JSON.parse(reply.slice(start, end + 1)) } catch { return { ok: false, reason: 'the planner returned JSON that does not parse' } }
  const list = (parsed as { agents?: unknown }).agents
  if (!Array.isArray(list)) return { ok: false, reason: 'the plan has no "agents" list' }
  const agents: OsintAgentPlan[] = []
  const seen = new Set<string>()
  for (const raw of list) {
    const value = raw as { role?: unknown; task?: unknown; tools?: unknown }
    if (typeof value.task !== 'string' || value.task.trim().length < 8) return { ok: false, reason: 'an agent in the plan has no usable task' }
    const task = value.task.trim().slice(0, TASK_MAX_CHARS)
    const key = task.toLowerCase().replace(/\s+/g, ' ')
    if (seen.has(key)) return { ok: false, reason: 'the plan gives two agents the same task' }
    seen.add(key)
    const named = Array.isArray(value.tools) ? value.tools.filter((tool): tool is string => typeof tool === 'string').map(tool => tool.trim()).filter(Boolean) : []
    const tools = [...new Set(named.filter(tool => OSINT_CHILD_TOOLS.includes(tool)))]
    const droppedTools = [...new Set(named.filter(tool => !OSINT_CHILD_TOOLS.includes(tool)))]
    const role = (typeof value.role === 'string' && value.role.trim() ? value.role.trim() : `Agent ${agents.length + 1}`).slice(0, ROLE_MAX_CHARS)
    agents.push({ role, task, tools, droppedTools })
  }
  if (agents.length < OSINT_MIN_AGENTS) return { ok: false, reason: `the plan has ${agents.length} agent(s); an OSINT pass needs at least ${OSINT_MIN_AGENTS}` }
  if (agents.length > OSINT_MAX_AGENTS) return { ok: false, reason: `the plan has ${agents.length} agents; the limit is ${OSINT_MAX_AGENTS}` }
  return { ok: true, agents }
}

export function osintChildSystemPrompt(agent: OsintAgentPlan): string {
  return `You are one read-only OSINT agent: ${agent.role}. ` +
    (agent.tools.length ? `Use only these tools: ${agent.tools.join(', ')}. ` : 'You have no tools. ') +
    'For every item, start with exactly one of CONFIRMED FINDING, CLAIM, or UNCHECKED SOURCE. A confirmed finding requires the page to have been fetched successfully; a search result snippet is only a claim. Name the URL for every item, never fabricate a profile or identity, and say what you could not check. Do not log in or make non-GET requests. Reply in at most 1,200 characters.'
}

export interface OsintChildResult { agent: OsintAgentPlan; status: 'returned' | 'failed'; text: string }

export const OSINT_SYNTHESIS_SYSTEM =
  'You combine read-only OSINT agent reports. Preserve the evidence labels exactly: CONFIRMED FINDING means a page was actually fetched, CLAIM means a search snippet only, and UNCHECKED SOURCE means a named link that was not checked. Never upgrade a label, fabricate a profile, infer identity from a weak match, or omit a source because it needs login. State limitations and disagreements. Reply in at most 1,800 characters.'

export function osintSynthesisTask(target: string, targetType: OsintTargetType, results: OsintChildResult[], imageAnalysis?: string | null): string {
  const imageBlock = imageAnalysis ? `Attached image analysis (direct analysis of the user-supplied image by the hosted model):\n${imageAnalysis}\n\n` : ''
  return `Target (${targetType}): ${target}\n\n${imageBlock}Agent reports:\n` + results.map((result, index) =>
    `--- Agent ${index + 1} (${result.agent.role}) — ${result.status === 'returned' ? 'returned' : 'FAILED'} ---\n${result.text.slice(0, RESULT_REPORT_CHARS)}`).join('\n\n')
}

export interface OsintOutcome { target: string; targetType: OsintTargetType; results: OsintChildResult[]; synthesis: string | null; synthesisError?: string; imageAnalysis?: string | null; imageError?: string }

export function formatOsint(outcome: OsintOutcome, label: string): string {
  const returned = outcome.results.filter(result => result.status === 'returned').length
  const lines = [
    `OSINT report: ${outcome.target}`,
    `Target type: ${outcome.targetType}. ${returned} of ${outcome.results.length} read-only agents returned.`,
    `Run on ${label}. Public web search and GET-only page fetches; no login, bulk scraping, or mutations were used.`,
    'Evidence labels are enforced: CONFIRMED FINDING = fetched page; CLAIM = search snippet; UNCHECKED SOURCE = link not checked.',
    '',
  ]
  if (outcome.imageAnalysis) lines.push('Attached image analysis (user-supplied image, analyzed directly by the hosted model):', outcome.imageAnalysis.slice(0, RESULT_REPORT_CHARS), '')
  else if (outcome.imageError) lines.push(`Attached image analysis FAILED: ${outcome.imageError}`, '')
  outcome.results.forEach((result, index) => {
    lines.push(`Agent ${index + 1} · ${result.agent.role} · ${result.status === 'returned' ? 'returned' : 'FAILED'}`)
    lines.push(`  tools: ${result.agent.tools.length ? result.agent.tools.join(', ') : 'none'}${result.agent.droppedTools.length ? ` (not granted: ${result.agent.droppedTools.join(', ')})` : ''}`)
    lines.push(`  ${result.status === 'returned' ? 'report' : 'error'}: ${result.text.slice(0, RESULT_REPORT_CHARS)}`)
    lines.push('')
  })
  if (outcome.synthesis) lines.push('Synthesized report:', outcome.synthesis)
  else lines.push(`No synthesized report: ${outcome.synthesisError ?? 'no agent returned a report'}.`)
  lines.push('', 'Limitations: sources that require an account or were not successfully fetched remain UNCHECKED SOURCE links; no claim here establishes identity or wrongdoing.')
  return lines.join('\n')
}

/** Where an OSINT pass is, reported while it runs so a long pass never reads as a hang. */
export type OsintStage =
  | { stage: 'image' }
  | { stage: 'plan' }
  | { stage: 'agents'; total: number; done: number }
  | { stage: 'synthesis' }

/**
 * The in-progress text for a running /osint pass. On the Qwen route every step is its own GitHub Actions run (measured 2026-12-12:
 * Qwen/Qwen3-8B runs about 3.3 min each, Analyze Image about 2.5 min), and the steps chain: image, plan, agents in parallel, synthesis.
 * A whole pass therefore takes minutes, not seconds; the message says so, and says which step is running.
 */
export function formatOsintProgress(target: string, progress: OsintStage, workflowRoute: boolean): string {
  const step = progress.stage === 'image' ? 'Analyzing the attached image'
    : progress.stage === 'plan' ? 'Planning the research lanes'
    : progress.stage === 'agents' ? `Research agents running: ${progress.done} of ${progress.total} returned`
    : 'Writing the synthesized report'
  const lines = [`OSINT pass on ${target}`, `Step: ${step}.`]
  if (workflowRoute) lines.push('Each step is a GitHub Actions run of about 3–4 minutes, so a full pass usually takes 10–20 minutes. Leave it running; press STOP to cancel.')
  return lines.join('\n')
}
