// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.

/**
 * Spiderling evolution — stage 2: exposure recording and persistence.
 *
 * The recorder observes ONLY ambient signals: which tab is in front of the user, and whether the agent
 * is busy while it is. It never reads the spider ledger, a tool event, or any reported counter (the
 * boundary law lives in spiderEvolution.ts and is asserted there). Recording runs whenever the ambient
 * scene is enabled; RENDERING evolved traits is a separate, later stage, gated canary-style (`?evo=1`)
 * so the population can be watched before it widens.
 *
 * Persistence follows the app's localStorage pattern (familyProfile/errorLog): try/catch everywhere,
 * shape-validated on load, and any doubt at all falls back to wild-type (emptyExposure) rather than
 * trusting a corrupt record with a spider's life history.
 */
import {
  HABITATS, emptyExposure, recordExposure, type ExposureState, type HabitatId,
} from './spiderEvolution'

export const EXPOSURE_KEY = 'fc_spider_exposure_v1'

/** The app tab ids (App.tsx) mapped to evolution habitats; 'forgemind' is the Forge tab. */
export function habitatForTab(tab: string): HabitatId | null {
  if (tab === 'forgemind') return 'forge'
  return (HABITATS as readonly string[]).includes(tab) ? (tab as HabitatId) : null
}

/** Busy = the agent is actively working (not idle, not stalled on a block). */
export function isBusyPhase(phase: string): boolean {
  return phase === 'planning' || phase === 'executing' || phase === 'verifying' || phase === 'streaming'
}

/** True when two instants fall on different local calendar days. */
export function isNewLocalDay(earlierMs: number, laterMs: number): boolean {
  if (earlierMs === 0) return true
  const a = new Date(earlierMs), b = new Date(laterMs)
  return a.getFullYear() !== b.getFullYear() || a.getMonth() !== b.getMonth() || a.getDate() !== b.getDate()
}

interface StorageLike { getItem(k: string): string | null; setItem(k: string, v: string): void }

function defaultStorage(): StorageLike | null {
  try { return typeof localStorage !== 'undefined' ? localStorage : null } catch { return null }
}

function isValidExposure(x: unknown): x is ExposureState {
  if (typeof x !== 'object' || x === null) return false
  const s = x as ExposureState
  if (s.v !== 1 || typeof s.firstSeenAt !== 'number' || typeof s.daysSeen !== 'number' || typeof s.habitats !== 'object' || s.habitats === null) return false
  return HABITATS.every(h => {
    const e = s.habitats[h]
    return e !== undefined && typeof e.presentSec === 'number' && typeof e.busySec === 'number'
  })
}

export function loadExposure(storage: StorageLike | null = defaultStorage()): ExposureState {
  if (!storage) return emptyExposure()
  try {
    const raw = storage.getItem(EXPOSURE_KEY)
    if (!raw) return emptyExposure()
    const parsed: unknown = JSON.parse(raw)
    return isValidExposure(parsed) ? parsed : emptyExposure()
  } catch { return emptyExposure() }
}

export function saveExposure(state: ExposureState, storage: StorageLike | null = defaultStorage()): void {
  if (!storage) return
  try { storage.setItem(EXPOSURE_KEY, JSON.stringify(state)) } catch { /* storage unavailable: evolution pauses, nothing breaks */ }
}

/**
 * One recorder tick: fold `dtSec` of presence on `tab` into the state (busy share marked), detecting a
 * day rollover against the previous tick. Pure — persistence is the caller's job.
 */
export function tickExposure(
  state: ExposureState,
  tab: string,
  busy: boolean,
  dtSec: number,
  lastTickAt: number,
  now: number,
): ExposureState {
  const habitat = habitatForTab(tab)
  if (!habitat || dtSec <= 0) return state
  return recordExposure(state, habitat, dtSec, busy ? dtSec : 0, now, isNewLocalDay(lastTickAt, now))
}
