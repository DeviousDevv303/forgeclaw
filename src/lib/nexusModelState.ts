// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
// What the NEXUS tab says about the model itself. Every value traces to .github/nexus-runtime/seat.json, which seat_publish.py
// writes with the checkpoint parts when seat_check.py seats a run (nexusSeat.ts), and nexusModelState.test.ts fails the build
// if one drifts: the checkpoint hash is recomputed from the served runtime parts, the size and window are read from the
// provider definition, and an automatic seat must meet the seat rule in nexus-llm/curriculum/bots.json.
import { NEXUS_MAX_CALLS } from './ai/nexusIntelligenceContext'
import { NEXUS_CHECKPOINT_SHA256, NEXUS_MODEL_ID, NEXUS_MODEL_LABEL, NEXUS_SEAT, type Counted } from './ai/nexusSeat'

export type { Counted }

const graded = NEXUS_SEAT.graded

export const NEXUS_MODEL_STATE = {
  id: NEXUS_MODEL_ID,
  label: NEXUS_MODEL_LABEL,
  run: NEXUS_SEAT.run,
  sha256: NEXUS_CHECKPOINT_SHA256,
  parameters: NEXUS_SEAT.parameters,
  contextTokens: NEXUS_SEAT.context_tokens,
  maxCalls: NEXUS_MAX_CALLS,
  /** The grade the seated run was given (seat.json graded; its source names the record it came from). */
  graded: {
    on: graded.on,
    verdict: graded.verdict,
    gate: graded.gate,
    v1: graded.v1,
    domains: graded.domains,
    closedLoop: graded.closed_loop,
    fabrication: graded.fabrication,
    source: graded.source,
  },
  /** seat_check.py's decision for an automatic seat (bench-v2 counts); null for a seat made by hand before it existed. */
  seatCheck: NEXUS_SEAT.seat_check,
} as const

export const pct = (c: Counted): string => `${((c.hits / c.n) * 100).toFixed(1)}%`
