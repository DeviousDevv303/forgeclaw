// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
//
// Failure doctor: after a tool call fails, the next call is where a model most often goes wrong (it repeats the same call,
// guesses another path, or gives up). The doctor reads the failure and names the one concrete next call that usually fixes
// it, in the model's own tool vocabulary. It never re-runs anything and never hides the failure: the note is appended after
// the tool's own output, which still begins with its failure marker.

import type { ExpertCall } from './types'

const parentDir = (path: string) => { const i = path.replace(/\/+$/, '').lastIndexOf('/'); return i > 0 ? path.slice(0, i) : '' }
const baseName = (path: string) => path.replace(/\/+$/, '').split('/').pop() ?? path

export function nextStepHint(call: ExpertCall, output: string, offered?: ReadonlySet<string>): string | null {
  const has = (tool: string) => !offered || offered.has(tool)
  const text = output.slice(0, 2000)
  const path = typeof call.input.path === 'string' ? call.input.path : ''
  if (/^\s*\[GUARDIAN (?:BLOCK|BLOCKED|REJECTED)\]/.test(text)) {
    return 'Do not repeat this call: Guardian stopped it and the same call will be stopped again. Continue with what you have, or end with STATUS: BLOCKED and say what it needs.'
  }
  if (/\b(?:401|403)\b|unauthori[sz]ed|forbidden|bad credentials|GH_TOKEN|not logged in/i.test(text)) {
    return 'This is a missing or refused credential: retrying will fail the same way. Say which credential is needed and continue without this call.'
  }
  if (/rate.?limit|too many requests|\b429\b/i.test(text)) {
    return 'Rate limited: do not call it again at once. Use another tool for the same evidence if one exists, otherwise say the limit was hit.'
  }
  if (call.name === 'github_read_file' && /\b404\b|not found|no such file/i.test(text) && path) {
    if (has('github_list_files')) return `The path "${path}" does not exist on that branch. Call github_list_files with path "${parentDir(path)}" to see the real names, then read the exact path it lists.`
    if (has('github_search_code')) return `The path "${path}" does not exist. Call github_search_code with query "${baseName(path)}" to find where it is.`
  }
  if (call.name === 'github_list_files' && /\b404\b|not found/i.test(text)) {
    return `The directory "${path}" does not exist. Call github_list_files with path "${parentDir(path)}" (or "" for the repository root).`
  }
  if (call.name === 'github_search_code' && /\b0 (?:results|matches)\b|no (?:results|matches)/i.test(text)) {
    return 'Code search found nothing: search for one distinctive identifier (a function or constant name), not a sentence; or list the likely directory with github_list_files.'
  }
  if (call.name === 'web_search' && /no (?:results|hits)|0 results|empty/i.test(text)) {
    return 'The search returned nothing: search again with 3 to 6 key words (names, the year), without quotes or full sentences.'
  }
  if (call.name === 'shell_exec' && /command not found|not allowed|not on the allow-?list/i.test(text)) {
    return 'That command is not available on the shell runner: use a GitHub tool for repository reads, or a simpler command from the allow-list.'
  }
  if (/^\s*\[TOOL ERROR\][^\n]*was not run: missing/.test(text)) return null // the refusal already says what to send
  return null
}

/** The output the model sees: the tool's own output, then the doctor's note when it has one. */
export function withNextStep(call: ExpertCall, output: string, offered?: ReadonlySet<string>): string {
  const hint = nextStepHint(call, output, offered)
  return hint ? `${output}\n\n[NEXT STEP] ${hint}` : output
}
