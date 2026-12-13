// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
//
// The tool-call experts, run as one panel on every tool call a model makes (App.tsx send loop, the Query Runner's headless
// loop, sub-agents) and as a backstop inside executeTool for every other caller:
//
//   name expert       → the tool the model meant ("read_file" → github_read_file)
//   argument expert   → the arguments the tool's schema defines (file → path, "12" → 12, missing → refused with the fix)
//   github expert     → repository paths, not URLs; owner and repo split
//   shell expert      → one bare command line
//   search expert     → a search, not a paragraph
//   failure doctor    → after a failure, the one next call that usually fixes it (doctor.ts)
//
// Why it matters for the weights: the call that RUNS is the corrected one, and that is the call the learning record and the
// conversation history keep. NEXUS training rows (nexus-llm/exporter) are built from those records, so the model is trained
// on calls that were right and ran, not on the mistakes. The ledger (ledger.ts) also tells every model, in its prompt, the
// corrections it keeps needing. Every expert is deterministic: no model call, nothing run twice, no guess when two readings exist.

import { reviewArguments } from './argumentExpert'
import { reviewGithub, reviewSearch, reviewShell } from './familyExperts'
import { reviewToolName } from './nameExpert'
import type { Correction, ExpertCall, ExpertEnv, ExpertVerdict } from './types'

export type { Correction, ExpertCall, ExpertEnv, ExpertToolDef, ExpertVerdict } from './types'
export { withNextStep, nextStepHint } from './doctor'
export { recordCorrections, toolExpertLessons, loadExpertLedger, TOOL_EXPERT_LEDGER_KEY } from './ledger'

export function reviewToolCall<C extends ExpertCall>(call: C, env: ExpertEnv): ExpertVerdict & { call: C } {
  const corrections: Correction[] = []
  const named = reviewToolName(call.name, env)
  if (named.correction) corrections.push(named.correction)
  const tool = env.tools.find(t => t.name === named.name)
  // A tool ForgeClaw does not know (an MCP tool, or a name no expert could place) is left exactly as sent.
  if (!tool) return { call, corrections: [] }
  let input: Record<string, unknown> = call.input && typeof call.input === 'object' && !Array.isArray(call.input) ? call.input : {}
  for (const expert of [
    (i: Record<string, unknown>) => reviewGithub(tool, i, env),
    (i: Record<string, unknown>) => reviewShell(tool, i),
  ]) {
    const r = expert(input); input = r.input; corrections.push(...r.corrections)
  }
  const args = reviewArguments(tool, input, env)
  input = args.input; corrections.push(...args.corrections)
  // The GitHub expert runs again after the argument expert, which may just have renamed "file" to "path".
  const github = reviewGithub(tool, input, env); input = github.input; corrections.push(...github.corrections)
  const search = reviewSearch(tool, input); input = search.input; corrections.push(...search.corrections)
  const changed = named.name !== call.name || JSON.stringify(input) !== JSON.stringify(call.input)
  const fixed = changed ? { ...call, name: named.name, input } : call
  return { call: fixed, corrections: dedupe(corrections), ...(args.refusal ? { refusal: args.refusal } : {}) }
}

function dedupe(corrections: Correction[]): Correction[] {
  const seen = new Set<string>()
  return corrections.filter(c => (seen.has(c.rule) ? false : (seen.add(c.rule), true)))
}

/** One line for the activity log and the step log: what the experts changed. */
export function describeCorrections(corrections: readonly Correction[]): string {
  return corrections.map(c => c.note).join(' ')
}
