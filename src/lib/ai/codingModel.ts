// The coding model behind the relay (owner directive 2026-12-07). The relay's family coding route
// (POST /v1/family/chat/completions, relay/worker.js) runs the model on Cloudflare Workers AI and
// records every completed call as a signed kind:"code" learning record, so NEXUS learns from each
// coding run. Credentials: a family device sends its family code; the owner's device sends the
// relay owner key. When the route is unreachable or refuses, this returns undefined and the router
// falls back to the selected provider — never a fabricated answer.
//
// Execution loop (2026-12-11): the coder was one-shot — it wrote code it never ran and answered
// repository tasks without reading the repository. When the turn offers repository/shell tools,
// the coder now gets a bounded subset of them (CODER_TOOL_ALLOWLIST) and runs inside ForgeClaw's
// own tool loop: it calls a tool, App.tsx executes it through executeTool (Guardian, loop
// detection, offer check), the real output comes back, and the coder is asked again. It reads
// before it writes, runs tests, reads the failure, fixes, reruns. It can propose a change only as
// a pull request (shell_patch / sculpt_self, both PR-only); merging is never in its reach.

import type { AIMessage, AIToolCall, AIToolDef } from './types'
import { getFamilyCode, PUBLIC_RELAY_URL } from '../publicRelay'

export interface CodingModelReply { text: string; model: string; toolCalls?: AIToolCall[] }
/** Why a coder step produced no reply: the HTTP status and relay error, the network error, or repeated empty answers. */
export interface CodingModelFailure { failure: string }

/**
 * The only tools the coder may be handed, intersected with what the turn actually offered.
 * Reads, the sandboxed shell (GitHub Actions runner, Guardian-gated), run/log inspection, and
 * the two PR-only change paths. Deliberately absent: github_merge_pr (it never merges its own
 * work), github_write_file (writes a branch directly, no PR), money (funds_*, kalshi_*),
 * messaging (gmail_send, send_whatsapp, calendar_create), repo/site creation, spawn_agent.
 */
export const CODER_TOOL_ALLOWLIST: ReadonlySet<string> = new Set([
  'github_repo_state',
  'github_read_file',
  'github_list_files',
  'github_search_code',
  'github_get_run_status',
  'github_get_run_logs',
  'github_pr_info',
  'shell_exec',
  'shell_patch',
  'sculpt_self',
  'coding_task_update',
])

/** Coder tool rounds per user turn. Past this the coder is asked once more WITHOUT tools, so it must report. */
export const CODER_MAX_STEPS = 14

/** Every coder-issued tool call id starts with this, so a later step can tell the loop is the coder's. */
export const CODER_CALL_PREFIX = 'coder-'

/** Per tool result sent back to the coder. Head + tail: a test runner's verdict and stack trace sit at the end. */
export const CODER_TOOL_RESULT_MAX_CHARS = 12_000

export const CODER_LOOP_GUIDANCE = [
  '[CODER EXECUTION LOOP]',
  'You are ForgeClaw\'s coding specialist, working against the real repository through tools. Every fact comes from a tool result in this conversation; nothing from memory.',
  '1. Read first: github_read_file / github_search_code / github_list_files on the exact files involved. Never edit code you have not read in this turn.',
  '2. Reproduce: run the narrowest relevant check with shell_exec (e.g. `npx vitest run <file>`, `npx tsc --noEmit -p tsconfig.app.json`, `npm run build`) and read its real output.',
  '3. Change in the sandbox: write a unified diff, apply it with git apply inside ONE shell_exec command, then rerun the same check in that same command, e.g.',
  '   cat > /tmp/fix.diff <<\'EOF\'\n   <diff>\n   EOF\n   git apply /tmp/fix.diff && npx vitest run <file>',
  '   Each shell_exec starts from a fresh checkout, so apply and test in one command.',
  '4. Iterate: on failure, read the error, fix the diff, rerun. Do not repeat an identical command.',
  '5. Propose: only once the check passes in the sandbox, submit the SAME diff with shell_patch (it opens a pull request for human review). You never merge; the owner does.',
  '6. Report: what changed (files), the exact commands run and their pass/fail result, the pull request URL if one was opened, and anything NOT verified. If you stopped before passing, say so plainly.',
  `Budget: at most ${CODER_MAX_STEPS} tool rounds. Prefer one well-chosen call over several speculative ones.`,
  '[/CODER EXECUTION LOOP]',
].join('\n')

const CODER_BUDGET_SPENT_NOTE =
  `[CODER BUDGET SPENT] You have used all ${CODER_MAX_STEPS} tool rounds for this request. No more tools. ` +
  'Report now from the tool results above: what was verified, what was not, and the next step the owner should take.'

function codingCredential(): string {
  const family = getFamilyCode()
  if (family) return family
  try { return (localStorage.getItem('fc_relay_owner_key') || '').trim() } catch { return '' }
}

/** The offered tools the coder may use this step (allowlist ∩ offered). */
export function coderTools(offered: AIToolDef[] | undefined): AIToolDef[] {
  return (offered ?? []).filter(tool => CODER_TOOL_ALLOWLIST.has(tool.name))
}

/** How many coder tool rounds the messages after the turn's user message hold. */
export function coderStepsTaken(sinceUser: AIMessage[]): number {
  return sinceUser.filter(m => m.role === 'assistant' && m.tool_calls?.some(tc => tc.id.startsWith(CODER_CALL_PREFIX))).length
}

/** True when the latest step of this turn was a coder tool round awaiting its continuation. */
export function isCoderLoopInProgress(sinceUser: AIMessage[]): boolean {
  const lastAssistant = [...sinceUser].reverse().find(m => m.role === 'assistant' && m.tool_calls?.length)
  return !!lastAssistant?.tool_calls?.some(tc => tc.id.startsWith(CODER_CALL_PREFIX))
    && sinceUser[sinceUser.length - 1]?.role === 'tool'
}

export function capToolResult(content: string, max = CODER_TOOL_RESULT_MAX_CHARS): string {
  if (content.length <= max) return content
  const head = Math.floor(max / 3)
  const tail = max - head
  return `${content.slice(0, head)}\n…[${content.length - max} characters cut by ForgeClaw; head and tail kept]…\n${content.slice(-tail)}`
}

type OpenAIMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string; tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }> }
  | { role: 'tool'; content: string; tool_call_id: string }

/** The conversation in OpenAI chat shape, tool rounds included (the relay forwards it to Workers AI as-is). */
export function toCoderMessages(systemPrompt: string, messages: AIMessage[]): OpenAIMessage[] {
  const out: OpenAIMessage[] = systemPrompt ? [{ role: 'system', content: systemPrompt }] : []
  for (const m of messages) {
    if (m.steeringNote) continue
    if (m.role === 'tool') {
      out.push({ role: 'tool', content: capToolResult(m.content || ''), tool_call_id: m.tool_call_id || '' })
    } else if (m.role === 'assistant' && m.tool_calls?.length) {
      out.push({
        role: 'assistant',
        content: m.content || '',
        tool_calls: m.tool_calls.map(tc => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: JSON.stringify(tc.input ?? {}) } })),
      })
    } else if ((m.role === 'user' || m.role === 'assistant') && m.content.trim()) {
      out.push({ role: m.role, content: m.content })
    }
  }
  return out
}

const THINK_BLOCK = /<think>[\s\S]*?<\/think>\s*/gi
const TEXT_TOOL_CALL = /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/gi

/**
 * Qwen models sometimes emit their native Hermes-style `<tool_call>{"name":…,"arguments":…}</tool_call>`
 * as plain text when the serving layer does not parse it. Recover those calls (only names the step offered),
 * and strip them and any <think> block from the visible text.
 */
export function parseTextToolCalls(text: string, offered: ReadonlySet<string>): { text: string; calls: Array<{ name: string; arguments: unknown }> } {
  const calls: Array<{ name: string; arguments: unknown }> = []
  let cleaned = text.replace(THINK_BLOCK, '')
  if (offered.size) {
    cleaned = cleaned.replace(TEXT_TOOL_CALL, (whole, body: string) => {
      try {
        const parsed = JSON.parse(body) as { name?: unknown; arguments?: unknown }
        if (typeof parsed?.name === 'string' && offered.has(parsed.name)) {
          calls.push({ name: parsed.name, arguments: parsed.arguments ?? {} })
          return ''
        }
      } catch { /* not a call: leave the text as written */ }
      return whole
    })
  }
  return { text: cleaned.trim(), calls }
}

function toToolCall(raw: { name: string; arguments: unknown }, index: number, stamp: string): AIToolCall {
  const id = `${CODER_CALL_PREFIX}${stamp}-${index}`
  if (typeof raw.arguments === 'string') {
    try {
      const input = raw.arguments.trim() ? JSON.parse(raw.arguments) : {}
      if (input && typeof input === 'object' && !Array.isArray(input)) return { id, name: raw.name, input }
      return { id, name: raw.name, input: {}, parseError: 'arguments were not a JSON object' }
    } catch {
      return { id, name: raw.name, input: {}, parseError: 'arguments were not valid JSON (possibly cut off)' }
    }
  }
  if (raw.arguments && typeof raw.arguments === 'object' && !Array.isArray(raw.arguments)) return { id, name: raw.name, input: raw.arguments as Record<string, unknown> }
  return { id, name: raw.name, input: {} }
}

/** Retries for a step the model answered with neither text nor tool calls (see callCodingModel). */
export const CODER_EMPTY_STEP_RETRIES = 2
const CODER_EMPTY_STEP_NUDGE =
  '[CODER CONTINUATION] Your last response was empty after the tool result above. Continue the repository task now. ' +
  'Use another offered tool if needed, or provide the verified report; do not stop silently.'

export async function callCodingModel(
  input: { systemPrompt: string; messages: AIMessage[]; tools?: AIToolDef[]; budgetSpent?: boolean; signal?: AbortSignal; retryTransient?: boolean },
  options: { relayUrl?: string; fetchImpl?: typeof fetch; credential?: string; retryDelaysMs?: readonly number[] } = {},
): Promise<CodingModelReply | CodingModelFailure | undefined> {
  const relay = (options.relayUrl ?? PUBLIC_RELAY_URL).trim().replace(/\/+$/, '')
  const credential = (options.credential ?? codingCredential()).trim()
  if (!relay || !credential) return undefined
  const tools = input.budgetSpent ? [] : (input.tools ?? [])
  const agentic = tools.length > 0 || !!input.budgetSpent
  const system = [input.systemPrompt, agentic ? CODER_LOOP_GUIDANCE : '', input.budgetSpent ? CODER_BUDGET_SPENT_NOTE : '']
    .filter(Boolean).join('\n\n')
  const messages = toCoderMessages(system, input.messages)
  // Workers AI occasionally answers a step with a 200 whose message holds neither text nor tool
  // calls (observed live 2026-12-11: the coder read its target file, then returned empty and the
  // run died as "stopped answering"). An empty step is a wobble, not an answer: re-ask the same
  // step a bounded number of times before giving up. A down/refused route still returns undefined
  // at once, so the fresh-turn fallback to the selected provider keeps its meaning.
  // Mid-loop only (retryTransient), a dropped connection or a 5xx is re-sent after a short wait: live 2026-12-13, the
  // relay answered step 2 of a self-sculpt task (two github_search_code calls, recorded as step-d71cb18eed7b) but the
  // phone's browser never received it, and the whole turn died as "stopped answering". A fresh turn does not wait:
  // its fallback to the selected provider is the faster answer.
  const delays = options.retryDelaysMs ?? CODER_TRANSIENT_RETRY_DELAYS_MS
  let empties = 0
  let transients = 0
  for (;;) {
    // A repeated identical request can reproduce a provider-side empty completion. Make retries
    // actual continuations so the model is told why it is being asked again and can finish/report.
    const retryMessages = empties === 0 ? messages : [...messages, { role: 'user' as const, content: CODER_EMPTY_STEP_NUDGE }]
    const reply = await codingStepOnce(input, options, relay, credential, tools, retryMessages)
    if (reply === 'empty') {
      if (++empties > CODER_EMPTY_STEP_RETRIES) return { failure: `the model answered with neither text nor a tool call ${empties} times in a row` }
      continue
    }
    if ('failure' in reply) {
      if (!reply.transient || !input.retryTransient || input.signal?.aborted || transients >= delays.length) {
        return { failure: transients ? `${reply.failure} (after ${transients} retr${transients === 1 ? 'y' : 'ies'})` : reply.failure }
      }
      await waitMs(delays[transients++], input.signal)
      continue
    }
    return reply
  }
}

/** Waits between mid-loop retries of a step that failed in transit (network error or relay 5xx). */
export const CODER_TRANSIENT_RETRY_DELAYS_MS: readonly number[] = [1500, 4000]

function waitMs(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    if (ms <= 0 || signal?.aborted) return resolve()
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
  })
}

type StepFailure = { failure: string; transient: boolean }

async function codingStepOnce(
  input: { signal?: AbortSignal },
  options: { fetchImpl?: typeof fetch },
  relay: string,
  credential: string,
  tools: AIToolDef[],
  messages: OpenAIMessage[],
): Promise<CodingModelReply | StepFailure | 'empty'> {
  try {
    const res = await (options.fetchImpl ?? fetch)(`${relay}/v1/family/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${credential}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages,
        stream: false,
        ...(tools.length ? {
          tools: tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })),
          tool_choice: 'auto',
        } : {}),
      }),
      signal: input.signal,
    })
    if (!res.ok) {
      const detail = await res.text().then(t => { try { return String(JSON.parse(t)?.error || '') } catch { return t } }).catch(() => '')
      return { failure: `relay answered HTTP ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ''}`, transient: res.status >= 500 || res.status === 408 }
    }
    const body = await res.json() as { model?: string; choices?: Array<{ message?: { content?: string; tool_calls?: Array<{ function?: { name?: string; arguments?: unknown } }> } }> }
    const message = body?.choices?.[0]?.message
    const offered = new Set(tools.map(t => t.name))
    const native = (message?.tool_calls ?? [])
      .map(tc => ({ name: String(tc?.function?.name || ''), arguments: tc?.function?.arguments }))
      .filter(tc => tc.name)
    const parsed = parseTextToolCalls(message?.content || '', offered)
    const raw = native.length ? native : parsed.calls
    const stamp = Date.now().toString(36)
    const toolCalls = raw.map((tc, i) => toToolCall(tc, i, stamp))
    const model = body.model || 'coding-model'
    if (toolCalls.length) return { text: parsed.text, model, toolCalls }
    return parsed.text ? { text: parsed.text, model } : 'empty'
  } catch (error) {
    const aborted = input.signal?.aborted
    const reason = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
    return { failure: aborted ? 'the request was stopped' : `the connection to the relay failed (${reason.slice(0, 200)})`, transient: !aborted }
  }
}
