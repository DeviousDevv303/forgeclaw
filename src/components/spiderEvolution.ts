// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.

/**
 * Spiderling evolution — the ambient spiders adapt, body and behaviour, to the environment they live in.
 *
 * Owner's order (2026-12-10): the spiderlings evolve by adaptation to their environment — or by its lack.
 * A spider that lives on a busy tab grows bold and saturated; one on a neglected tab goes shy, pale and
 * still. Evolution is earned by exposure over days, never granted at random and never reset by a render.
 *
 * LAW (same family as spiderAmbient.ts): evolution is decoration only. Nothing in this file reads the
 * spider ledger, a tool event, or any counter the app reports as state. Its only inputs are AMBIENT
 * exposure signals — time the app spent on each tab, time the agent was busy — distilled by the caller
 * (spiderOverlayEnv's boundary), accumulated in ExposureState, and stored by the caller. The boundary is
 * asserted by a test that scans this file's imports.
 *
 * DETERMINISM: traits are a PURE FUNCTION of the exposure state. Same state in, same traits out, in any
 * order, at any frame rate — so a screenshot stays reproducible given (seed, time, trait snapshot), which
 * is the ambient scene's founding property. Traits move on the scale of hours and days, never per frame.
 */

export type HabitatId = 'forge' | 'agents' | 'nexus' | 'activity' | 'settings'

export const HABITATS: readonly HabitatId[] = ['forge', 'agents', 'nexus', 'activity', 'settings']

export interface HabitatExposure {
  /** Seconds the app spent with this habitat in front of the user. */
  presentSec: number
  /** Of that time, seconds the agent was executing or streaming (a busy environment). */
  busySec: number
}

export interface ExposureState {
  v: 1
  /** Epoch ms of the first recorded exposure; 0 = wild-type, never exposed. */
  firstSeenAt: number
  /** Distinct local days on which any exposure was recorded. */
  daysSeen: number
  habitats: Record<HabitatId, HabitatExposure>
}

export function emptyExposure(): ExposureState {
  const habitats = {} as Record<HabitatId, HabitatExposure>
  for (const h of HABITATS) habitats[h] = { presentSec: 0, busySec: 0 }
  return { v: 1, firstSeenAt: 0, daysSeen: 0, habitats }
}

/** Fold one ambient observation into the state. Pure: returns a new state, never mutates. */
export function recordExposure(
  state: ExposureState,
  habitat: HabitatId,
  presentSec: number,
  busySec: number,
  now: number,
  isNewDay: boolean,
): ExposureState {
  const cur = state.habitats[habitat]
  const next: ExposureState = {
    v: 1,
    firstSeenAt: state.firstSeenAt === 0 ? now : state.firstSeenAt,
    daysSeen: state.daysSeen + (isNewDay ? 1 : 0),
    habitats: { ...state.habitats, [habitat]: { presentSec: cur.presentSec + presentSec, busySec: cur.busySec + busySec } },
  }
  return next
}

export interface SpiderTraits {
  /** Body size multiplier, 0.85 (starved, neglected) .. 1.20 (thriving). */
  sizeScale: number
  /** Leg banding contrast, 0 (washed out) .. 1 (crisp bands). */
  banding: number
  /** Abdomen marking saturation, 0 (pale) .. 1 (full colour). */
  marking: number
  /** Eye-glint hue shift in degrees from the scene base, -20 .. +35 (warmer with a busier home). */
  glintShift: number
  /** Behaviour: hop/web appetite, 0 (statue-still) .. 1 (bold). Scales the ambient tree's weights. */
  boldness: number
  /** Behaviour: silk appetite (drops, webs), 0 .. 1. Grows with calm, unhurried presence. */
  silkiness: number
  /** 0..1 — how specialised this spider is to its home habitat vs the whole app (drives divergence). */
  specialisation: number
}

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x)
/** Diminishing-returns adaptation curve: fast early change, slow approach to the asymptote. */
const adapt = (hours: number, scaleHours: number) => 1 - Math.exp(-hours / scaleHours)

/**
 * The traits of the spider whose home is `habitat`, as a pure function of everything it has lived through.
 * - Presence feeds growth (size, banding) on a ~20-hour curve.
 * - A busy home (agent working while the user watches) feeds boldness and warms the glint.
 * - Calm presence (present but not busy) feeds silkiness.
 * - Share of total presence feeds specialisation: a spider whose home dominates its world diverges most.
 * - Neglect is the absence of all of it: a habitat near zero stays wild-type-small, pale and still.
 */
export function evolveTraits(state: ExposureState, habitat: HabitatId): SpiderTraits {
  const home = state.habitats[habitat]
  const totalPresent = HABITATS.reduce((s, h) => s + state.habitats[h].presentSec, 0)
  const presentH = home.presentSec / 3600
  const busyH = home.busySec / 3600
  const calmH = Math.max(0, presentH - busyH)
  const share = totalPresent > 0 ? home.presentSec / totalPresent : 0
  const maturity = clamp01(state.daysSeen / 7) // a week of days to full maturity weight

  const growth = adapt(presentH, 20)
  const bold = adapt(busyH, 6)
  const silk = adapt(calmH, 10)

  return {
    sizeScale: 0.85 + 0.35 * growth * (0.4 + 0.6 * maturity),
    banding: clamp01(0.25 + 0.75 * growth),
    marking: clamp01(0.2 + 0.8 * adapt(presentH, 30) * (0.5 + 0.5 * maturity)),
    glintShift: -20 + 55 * bold,
    boldness: clamp01(0.15 + 0.85 * bold),
    silkiness: clamp01(0.1 + 0.9 * silk),
    specialisation: clamp01(share * 1.6 - 0.2),
  }
}

/** Wild-type traits: a fresh install, or a habitat never lived in. */
export const WILD_TYPE: SpiderTraits = evolveTraits(emptyExposure(), 'forge')
