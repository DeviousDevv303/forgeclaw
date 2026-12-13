// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
//
// Tool-call experts (owner order 2026-12-13: "an ecosystem of tool call experts … that work in harmony with the framework to
// make the correct tool calls, so we can start positively affecting those weights"). Shared types.

export interface ExpertParam { type: string; description?: string; enum?: string[] }
export interface ExpertToolDef {
  name: string
  parameters?: { properties?: Record<string, ExpertParam>; required?: string[] }
}
export interface ExpertCall { id: string; name: string; input: Record<string, unknown> }

export interface ExpertEnv {
  /** Every tool ForgeClaw has (schemas), so a call can be checked against its definition. */
  tools: readonly ExpertToolDef[]
  /** The tools offered on this turn, when known: a renamed call is only ever renamed to one of these. */
  offered?: ReadonlySet<string>
  owner?: string
  repo?: string
}

/** One correction an expert made, kept for the step log, the ledger and the prompt lessons. */
export interface Correction {
  expert: 'name' | 'arguments' | 'github' | 'shell' | 'search'
  /** Stable rule id, e.g. "alias:file->path" or "coerce:start_line:number". */
  rule: string
  /** Plain sentence for a person and for the model. */
  note: string
}

export interface ExpertVerdict {
  /** The call to run: the original when nothing needed fixing, otherwise the corrected call (same id). */
  call: ExpertCall
  corrections: Correction[]
  /** Set when the call cannot run as given and nothing could be inferred: a [TOOL ERROR] that says what to send. */
  refusal?: string
}
