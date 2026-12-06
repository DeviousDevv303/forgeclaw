// ForgeClaw — the seated Nexus checkpoint, read from .github/nexus-runtime/seat.json.
//
// seat_publish.py (nexus-llm/curriculum) writes that file, with the checkpoint parts beside it, when seat_check.py seats a run.
// The workflows (nexus_intelligence.py, nexus_model.py) verify the parts against its sha256, and every name, hash and grade
// the app shows comes from here, so a seat changes no source file and the loop from training to the served model closes
// without a hand-edited pull request. nexusModelState.test.ts recomputes the hash from the parts and fails the build if the
// manifest and the parts disagree.
import seat from '../../../.github/nexus-runtime/seat.json'

export interface Counted { hits: number; n: number }

export interface NexusSeat {
  model: string
  run: number
  sha256: string
  bytes: number
  parameters: string
  context_tokens: number
  /**
   * Who writes a text answer under the Nexus Intelligence provider (owner ruling 2026-12-06, "Qwen answers, Nexus learns").
   * 'qwen': Nexus still routes every turn and makes every tool call, but when its first segment is a text answer
   * (route:direct or route:defer) the router hands the question to Qwen3-8B and labels the answer as Qwen's; that Qwen run
   * then trains Nexus (nexus-llm/intake/qwen_harvest.py). 'nexus': the checkpoint's own answer is shown. seat_publish.py
   * carries the value forward from seat to seat; a seat whose run answers open questions sets 'nexus'.
   */
  direct_answers: 'qwen' | 'nexus'
  seated: string
  seated_by: string
  graded: {
    on: string
    verdict: string
    gate: string
    v1: Counted
    domains: Counted
    closed_loop: Counted
    fabrication: string
    source: string
  }
  /** seat_check.py's decision when the seat was automatic (seat-set counts on the scored items); null for a seat made by hand. */
  seat_check: null | {
    verdict: 'SEAT'
    suite: string
    incumbent_model: string
    scored_items: number
    baseline_pass: number
    candidate_pass: number
    gain: number
    fabrication: number
    leaked: number
    seat_set_sha256: string | null
    config_sha256: string | null
  }
}

export const NEXUS_SEAT: NexusSeat = seat as NexusSeat
/** "Run 38": how the seated run is named to the owner. */
export const NEXUS_RUN_LABEL = `Run ${NEXUS_SEAT.run}`
export const NEXUS_MODEL_ID = NEXUS_SEAT.model
export const NEXUS_MODEL_LABEL = `Nexus Intelligence · ${NEXUS_RUN_LABEL} checkpoint`
export const NEXUS_CHECKPOINT_SHA256 = NEXUS_SEAT.sha256
export const NEXUS_DIRECT_ANSWERS: 'qwen' | 'nexus' = NEXUS_SEAT.direct_answers === 'nexus' ? 'nexus' : 'qwen'
