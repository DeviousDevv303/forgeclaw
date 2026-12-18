// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
//
// Recovery for a tool call the model wrote as text but did not write correctly.
//
// The failure (owner, 2026-12-18, the flipped self-sculpt run): the model planned, reached for a GitHub read, and wrote
// the call as text. The call was malformed and cut off. parseManualToolCalls skips malformed blocks without a word, so
// the step had no calls. The loop took the broken call as the run's final answer, and the evidence gate ended it
// BLOCKED ("Repository evidence was not obtained from an actual GitHub tool result"). One bad call ended a run that
// still had steps left.
//
// What this does, used only when the normal parser found no call:
//   1. Finds each text tool call that names an OFFERED tool but did not parse (a fence never closed, bad JSON, an
//      object cut off at the end of the reply).
//   2. Repairs it only where no content is lost: a missing closing fence, trailing commas, and (for read-only tools
//      only) closing brackets that were never written. A call cut off inside a string value is never repaired,
//      because the value is gone and a guess would run a call the model did not write.
//   3. Anything it cannot repair comes back as a call with parseError, so the loop's existing guard refuses it and
//      tells the model to send it again, instead of the run ending.
// A repaired call is an ordinary call: it still goes through the tool experts, toolCallRefusal, the GitHub argument
// check, executeTool and Guardian. Nothing here runs a tool or decides an outcome.

import type { AIToolCall } from './types'
import { READ_ONLY_BASELINE_TOOLS } from '../toolExposure'

const READ_ONLY: ReadonlySet<string> = new Set(READ_ONLY_BASELINE_TOOLS)

/** How many times one run re-asks after a malformed call before it lets the run end (both loops). */
export const MALFORMED_CALL_REASKS = 2

export interface RecoveredToolCalls {
  /** Calls to hand to the loop: repaired ones run as usual; ones with parseError are refused and reported to the model. */
  calls: AIToolCall[]
  /** One line per call, for the step log: what was repaired, or why it could not be. */
  notes: string[]
  /** The reply with the broken call text removed, for the visible answer. */
  text: string
}

type Closed =
  | { ok: true; json: string; closersAdded: number; edited: boolean }
  | { ok: false; reason: string }

/**
 * Walks a JSON object prefix and makes it complete where nothing is lost: trailing commas are dropped and unclosed
 * brackets are closed. It refuses when the text stops inside a string or right after a key, because then a value is
 * missing.
 */
export function closeJsonPrefix(raw: string): Closed {
  const start = raw.indexOf('{')
  if (start < 0) return { ok: false, reason: 'no JSON object found' }
  const src = raw.slice(start)
  const stack: string[] = []
  let out = ''
  let inString = false
  let escaped = false
  let edited = false
  let end = -1
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (inString) {
      out += ch
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') { inString = true; out += ch; continue }
    if (ch === '{' || ch === '[') { stack.push(ch === '{' ? '}' : ']'); out += ch; continue }
    if (ch === '}' || ch === ']') {
      if (stack.pop() !== ch) return { ok: false, reason: 'brackets do not match' }
      const trimmed = out.replace(/,\s*$/, '')
      if (trimmed !== out) edited = true
      out = trimmed + ch
      if (!stack.length) { end = i; break }
      continue
    }
    out += ch
  }
  if (end >= 0) return { ok: true, json: out, closersAdded: 0, edited }
  if (inString) return { ok: false, reason: 'the call was cut off inside an argument value' }
  let body = out.replace(/\s+$/, '')
  if (/,$/.test(body)) { body = body.slice(0, -1); edited = true }
  if (/[:{[,]$/.test(body) && !/[{[]$/.test(body)) return { ok: false, reason: 'the call was cut off before an argument value' }
  if (/"[^"]*"$/.test(body) && /[{,]\s*"[^"]*"$/.test(body) && stack.at(-1) === '}') {
    return { ok: false, reason: 'the call was cut off after an argument name' }
  }
  return { ok: true, json: body + stack.reverse().join(''), closersAdded: stack.length, edited: true }
}

interface Candidate { raw: string; body: string; fenceClosed: boolean }

/** Every place in the reply that looks like a text tool call, closed or not. */
function findCandidates(text: string): Candidate[] {
  const found: Candidate[] = []
  const fenceRe = /```(?:tool_call|json)[^\n]*\n([\s\S]*?)(```|$)/gi
  let m: RegExpExecArray | null
  const covered: Array<[number, number]> = []
  while ((m = fenceRe.exec(text)) !== null) {
    if (!/"name"\s*:/.test(m[1])) continue
    found.push({ raw: m[0], body: m[1], fenceClosed: m[2] === '```' })
    covered.push([m.index, m.index + m[0].length])
    if (m[2] !== '```') break
  }
  // A bare object (no fence) that starts a call and runs to the end of the reply: the usual shape of a cut-off call.
  const bareRe = /\{\s*"name"\s*:\s*"[A-Za-z0-9_]+"/g
  while ((m = bareRe.exec(text)) !== null) {
    const at = m.index
    if (covered.some(([a, b]) => at >= a && at < b)) continue
    found.push({ raw: text.slice(at), body: text.slice(at), fenceClosed: false })
    break
  }
  return found
}

function nameOf(body: string): string | undefined {
  return body.match(/"name"\s*:\s*"([A-Za-z0-9_]+)"/)?.[1]
}

/**
 * Called when parseManualToolCalls returned nothing for an offered tool. Returns the calls to run (repaired) or to
 * refuse (parseError), or none when the reply holds no attempted call to an offered tool.
 */
export function recoverMalformedToolCalls(text: string, offered: ReadonlySet<string>): RecoveredToolCalls {
  const calls: AIToolCall[] = []
  const notes: string[] = []
  let visible = text
  if (!text) return { calls, notes, text }
  findCandidates(text).forEach((candidate, i) => {
    const name = nameOf(candidate.body)
    // Only a call to a tool this turn offered is recovered; a name the model made up stays prose, as before.
    if (!name || !offered.has(name)) return
    const id = `recovered_${i}_${Date.now()}`
    visible = visible.replace(candidate.raw, '').trim()
    const closed = closeJsonPrefix(candidate.body)
    if (!closed.ok) {
      calls.push({ id, name, input: {}, parseError: `the ${name} call was malformed: ${closed.reason}` })
      notes.push(`Malformed ${name} call not run (${closed.reason}); the model is asked to send it again.`)
      return
    }
    // Closing brackets the model never wrote can drop list items or fields; that is acceptable only where the call
    // cannot change anything. A write tool with missing brackets is sent back, never run in a guessed shape.
    if (closed.closersAdded > 0 && !READ_ONLY.has(name)) {
      const reason = 'the call was cut off before it was complete'
      calls.push({ id, name, input: {}, parseError: `the ${name} call was malformed: ${reason}` })
      notes.push(`Cut-off ${name} call not run (${name} is not read-only, so it is not completed by guess); the model is asked to send it again.`)
      return
    }
    let parsed: unknown
    try { parsed = JSON.parse(closed.json) } catch {
      calls.push({ id, name, input: {}, parseError: `the ${name} call was not valid JSON` })
      notes.push(`Malformed ${name} call not run (invalid JSON); the model is asked to send it again.`)
      return
    }
    const value = parsed as { name?: unknown; arguments?: unknown; input?: unknown }
    const args = value.arguments ?? value.input ?? {}
    if (value.name !== name || args === null || typeof args !== 'object' || Array.isArray(args)) {
      calls.push({ id, name, input: {}, parseError: `the ${name} call had no arguments object` })
      notes.push(`Malformed ${name} call not run (no arguments object); the model is asked to send it again.`)
      return
    }
    calls.push({ id, name, input: args as Record<string, unknown> })
    const fixes = [
      !candidate.fenceClosed && candidate.raw.startsWith('```') ? 'closing fence' : '',
      closed.closersAdded ? `${closed.closersAdded} closing bracket${closed.closersAdded === 1 ? '' : 's'}` : '',
      closed.edited && !closed.closersAdded ? 'trailing comma' : '',
    ].filter(Boolean)
    notes.push(`Repaired a malformed ${name} call${fixes.length ? ` (added/fixed: ${fixes.join(', ')})` : ''}.`)
  })
  return { calls, notes, text: calls.length ? visible : text }
}

/** The message that re-asks after a reply that dropped a malformed call instead of sending it again. */
export function malformedCallReask(names: string[]): string {
  const list = [...new Set(names)].join(', ')
  return `Your ${list} tool call was malformed or cut off, so it did not run and no result came back. ` +
    'Send the call again now as one complete block, exactly:\n```tool_call\n{"name":"tool_name","arguments":{"param":"value"}}\n```\n' +
    'Keep the arguments short. Do not answer from memory and do not end the task until the call has run.'
}
