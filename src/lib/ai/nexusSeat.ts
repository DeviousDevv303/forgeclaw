// ForgeClaw — the seated Nexus checkpoint, read from .github/nexus-runtime/seat.json.
//
// seat_publish.py (nexus-llm/curriculum) writes that file, with the checkpoint parts beside it, when seat_check.py seats a run.
// The workflows (nexus_intelligence.py, nexus_model.py) verify the parts against its sha256, and every name, hash and grade
// the app shows comes from here, so a seat changes no source file and the loop from training to the served model closes
// without a hand-edited pull request. nexusModelState.test.ts recomputes the hash from the parts and fails the build if the
// manifest and the parts disagree.
//
// Per-subject seats (owner ruling 2026-12-09, #235 comment 7574132339): the best run per subject holds that subject's seat.
// `subjects` names each subject's holder; `checkpoints` lists every holder other than the default, stored as parts under
// .github/nexus-runtime/<dir>/. The top-level model is the DEFAULT: the best whole-set holder (amendment 2026-12-10), which
// answers any request with no subject or a subject nobody holds and moves only when a run beats it on the whole seat set.
// nexusCheckpointFor() is the router; it mirrors seat_publish.route().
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
  /** Per-subject seat holders (absent before the first per-subject seat). */
  subjects?: Record<string, SubjectSeat>
  /** Stored checkpoints of the holders other than the default, keyed by model. */
  checkpoints?: Record<string, StoredCheckpoint>
  /** The newest run published, whether or not it took the default. */
  latest_run?: number
  /** The newest per-subject seat decision (seat_check describes the default's own seat). */
  last_decision?: {
    model: string
    run: number
    sha256: string
    bytes: number
    on: string
    takes_default: boolean
    subjects_won: string[]
    decision: NonNullable<NexusSeat['seat_check']>
    graded: NexusSeat['graded']
  }
  /** seat_check.py's decision when the seat was automatic (seat-set counts on the scored items); null for a seat made by hand. */
  seat_check: null | {
    verdict: 'SEAT'
    /** 'per_subject' (owner ruling 2026-12-09) or 'whole_set' (absent on decisions made before the ruling). */
    mode?: 'per_subject' | 'whole_set'
    subjects_won?: string[]
    takes_default?: boolean
    default?: null | { scored_items: number; baseline_pass: number; candidate_pass: number; gain: number; takes_default: boolean }
    subjects?: Record<string, { scored_items: number; baseline_pass: number; candidate_pass: number; gain: number; won: boolean; holder: string | string[] }>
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

export interface SubjectSeat { model: string; run: number; sha256: string; pass: number; n: number; seated: string }
export interface StoredCheckpoint { run: number; sha256: string; bytes: number; dir: string }

export interface CheckpointRoute {
  model: string
  run: number
  sha256: string
  /** Parts directory under .github/nexus-runtime/; '' = the root parts (the default checkpoint). */
  dir: string
  route: 'subject' | 'default'
  why: string
}

/** Which checkpoint answers a request on `subject`. Unknown or missing subject: the default answers, and `why` says so. */
export function nexusCheckpointFor(manifest: NexusSeat, subject?: string): CheckpointRoute {
  const fallback = { model: manifest.model, run: manifest.run, sha256: manifest.sha256, dir: '' }
  const holder = subject ? manifest.subjects?.[subject] : undefined
  if (!holder) return { ...fallback, route: 'default', why: subject ? `no seat holder for '${subject}'` : 'no subject given' }
  if (holder.model === manifest.model) return { ...fallback, route: 'subject', why: `${subject}: held by the default` }
  const stored = manifest.checkpoints?.[holder.model]
  if (!stored) throw new Error(`seat.json: ${subject} is held by ${holder.model} but no stored checkpoint is listed for it`)
  return { model: holder.model, run: stored.run, sha256: stored.sha256, dir: stored.dir, route: 'subject', why: `${subject}: seat holder` }
}

export const NEXUS_SEAT: NexusSeat = seat as NexusSeat
/** "Run 38": how the seated run is named to the owner. */
export const NEXUS_RUN_LABEL = `Run ${NEXUS_SEAT.run}`
export const NEXUS_MODEL_ID = NEXUS_SEAT.model
export const NEXUS_MODEL_LABEL = `Nexus Intelligence · ${NEXUS_RUN_LABEL} checkpoint`
export const NEXUS_CHECKPOINT_SHA256 = NEXUS_SEAT.sha256
export const NEXUS_DIRECT_ANSWERS: 'qwen' | 'nexus' = NEXUS_SEAT.direct_answers === 'nexus' ? 'nexus' : 'qwen'
