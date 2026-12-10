// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.

/**
 * The tab rider: an ambient jumping spider that lives on the app's own tab bar, not on the painting (owner, 2026-12-10: "if they
 * hop on a tab, on the Nexus tab or on the settings tab, they could climb that down and ride their little web down").
 * It walks or jumps along the tabs' underline, perches facing the viewer, and rappels down on a dragline below the bar, hangs and
 * sways, then climbs back up its line.
 *
 * It reacts to the software, through times and names only:
 *   - the ACTIVE TAB at the start of each epoch is where it most likely goes (it follows the owner around the app);
 *   - while the agent is BUSY (a run executing or streaming) it rappels more often and deeper, down toward the work;
 *   - a STARTLE (a tab switch, a tool failure, a mission ending, a reset) makes a hanging rider reel its line straight up and
 *     freeze on the bar, then carry on.
 *
 * LAW (same as spiderAmbient.ts): it claims nothing. It reads no ledger and no event payload (a test scans this file's imports);
 * it is never counted and carries no halo. The scene is a PURE FUNCTION of (seed, time, perches, history, startles): no running
 * RNG, no state, so a frozen frame (`?spiderFreeze=MS`) is reproducible.
 * Coordinates are screen CSS pixels: the perches are the tab buttons' own rectangles.
 */
import { rnd, sagLine, scanHead, leanAt } from './spiderAmbient'
import type { Pt } from './spiderRoutes'

export const RIDE_EPOCH_MS = 7000
export const RIDE_HOP_MS = 600
/** A rappel: the drop, the hang, the climb back. */
export const DROP_MS = 1500
export const CLIMB_MS = 2200
/** How the reel-up after a startle plays: up in REEL_MS, frozen until REEL_HOLD_MS, then free again. */
export const REEL_MS = 380
export const REEL_HOLD_MS = 2600
/** Rider body length in CSS px (the tab bar is ~40 px tall). */
export const RIDER_SIZE = 17

/** A tab button the rider can stand on (its bounding rect, CSS px). */
export interface Perch { id: string; x: number; y: number; w: number; h: number }
/** What the app was doing, as change points on the rider's clock (ms since mount), oldest first. */
export interface RideHistory {
  active: ReadonlyArray<{ at: number; id: string }>
  busy: ReadonlyArray<{ at: number; on: boolean }>
}

export type RiderView = 'top' | 'front'
export interface Rider {
  id: string
  x: number; y: number
  heading: number
  view: RiderView
  moving: boolean
  lift: number
  action: 'perch' | 'walk' | 'hop' | 'drop' | 'hang' | 'climb' | 'reel'
  /** Where its dragline is fixed (on the tab's underline), when it is on one. */
  anchor: Pt | null
  perch: string
  squash: number; crouch: number; headTurn: number; lean: number
}
export interface RideScene { riders: Rider[]; silk: Array<{ pts: Pt[]; alpha: number }> }

const ease = (t: number) => { const c = Math.min(1, Math.max(0, t)); return c * c * (3 - 2 * c) }

/** The value of a change-point history at time t (the last change at or before t), or the fallback. */
export function historyAt<T>(list: ReadonlyArray<{ at: number } & T>, t: number): (T & { at: number }) | null {
  let found: (T & { at: number }) | null = null
  for (const e of list) { if (e.at <= t) found = e; else break }
  return found
}

/** Which tab the rider is on during epoch e: weighted toward the tab that was active when the epoch began (more so while busy). */
export function perchFor(seed: number, e: number, perches: readonly Perch[], history: RideHistory): number {
  if (perches.length === 0) return -1
  const at = e * RIDE_EPOCH_MS
  const active = historyAt(history.active, at)?.id, busy = historyAt(history.busy, at)?.on ?? false
  const w = perches.map(p => (p.id === active ? (busy ? 7 : 4) : 1))
  const total = w.reduce((a, b) => a + b, 0)
  let r = rnd(seed, 5101, e) * total
  for (let i = 0; i < w.length; i++) { r -= w[i]; if (r < 0) return i }
  return perches.length - 1
}

/** The foot point on a tab: on its underline, at a seeded spot across its width. */
function footOn(seed: number, e: number, p: Perch): Pt {
  return { x: p.x + p.w * (0.28 + rnd(seed, 5102, e) * 0.44), y: p.y + p.h - 1.5 }
}

/** How much of the dragline is paid out after startles: 1 = free, 0 = reeled all the way up. Pure in (t, startles). */
export function reelFactor(t: number, startles: readonly number[]): number {
  let f = 1
  for (const s of startles) {
    if (s > t) continue
    const d = t - s
    const g = d < REEL_MS ? 1 - ease(d / REEL_MS) : d < REEL_HOLD_MS ? 0 : d < REEL_HOLD_MS + 1500 ? ease((d - REEL_HOLD_MS) / 1500) : 1
    f = Math.min(f, g)
  }
  return f
}
const frozenBy = (t: number, startles: readonly number[]) => startles.some(s => s <= t && t - s < REEL_HOLD_MS)

/**
 * The rider at time tMs. Pure. `startles` are times on the same clock; `history` says which tab was active and whether the agent
 * was busy. With no perches (the tab bar is off screen) the scene is empty.
 */
export function rideScene(seed: number, tMs: number, perches: readonly Perch[], history: RideHistory, startles: readonly number[] = []): RideScene {
  const scene: RideScene = { riders: [], silk: [] }
  if (perches.length === 0) return scene
  const t = Math.max(0, tMs)
  const e = Math.floor(t / RIDE_EPOCH_MS), o = t - e * RIDE_EPOCH_MS
  const toI = perchFor(seed, e, perches, history), fromI = e === 0 ? toI : perchFor(seed, e - 1, perches, history)
  const to = perches[toI], from = perches[fromI]
  const start = e === 0 ? footOn(seed, e, to) : footOn(seed, e - 1, from), end = footOn(seed, e, to)
  const busy = historyAt(history.busy, e * RIDE_EPOCH_MS)?.on ?? false
  const frozen = frozenBy(t, startles)
  const base: Rider = {
    id: 'rider-1', x: end.x, y: end.y, heading: 0, view: 'front', moving: false, lift: 0, action: 'perch', anchor: null, perch: to.id,
    squash: 0, crouch: frozen ? 0.6 : 0, headTurn: frozen ? 0 : scanHead(seed, 51, t, 0.6), lean: frozen ? 0 : leanAt(seed, 51, t) * 0.7,
  }

  // 1. Travel to this epoch's tab along the underline: a stalking walk when it is close, a jump with a dragline when it is far.
  const dist = Math.abs(end.x - start.x), TRAVEL_AT = 250
  const hop = dist > 150
  const travelMs = dist < 2 ? 0 : hop ? RIDE_HOP_MS + 450 : 700 + dist * 7
  if (travelMs > 0 && o < TRAVEL_AT + travelMs) {
    const heading = end.x >= start.x ? 0 : Math.PI
    if (o < TRAVEL_AT) { scene.riders.push({ ...base, x: start.x, y: start.y, perch: from.id }); return scene }
    const into = o - TRAVEL_AT
    if (hop) {
      if (into < 450) { // gather: it sinks and turns toward where it will land
        scene.riders.push({ ...base, x: start.x, y: start.y, perch: from.id, view: 'top', heading, crouch: ease(into / 450), squash: into > 300 ? ((into - 300) / 150) * 0.6 : 0, action: 'hop', headTurn: 0, lean: 0 })
        return scene
      }
      const u = Math.min(1, (into - 450) / RIDE_HOP_MS)
      scene.silk.push({ pts: sagLine(start, end, 0.05, 8), alpha: 0.7 * Math.min(1, u * 4) })
      scene.riders.push({ ...base, x: start.x + (end.x - start.x) * ease(u), y: start.y + (end.y - start.y) * ease(u), view: 'top', heading, moving: true, lift: Math.sin(Math.PI * u) * (14 + dist * 0.06), action: 'hop', headTurn: 0, lean: 0, crouch: 0 })
      return scene
    }
    // a stalk in 3 bursts with freezes (the same saccade the event spiders use, inlined to stay in screen space)
    const bursts = 3, c = into / travelMs, k = Math.floor(c * bursts), f = c * bursts - k
    const moving = f >= 0.4
    const u = (k + (moving ? ease((f - 0.4) / 0.6) : 0)) / bursts
    scene.riders.push({ ...base, x: start.x + (end.x - start.x) * u, y: start.y, view: 'top', heading, moving, action: 'walk', crouch: 0.35, headTurn: moving ? 0 : base.headTurn, lean: 0 })
    return scene
  }
  if (hop && travelMs > 0) { // trailing dragline from the jump fades
    const since = o - TRAVEL_AT - travelMs
    if (since < 2500) scene.silk.push({ pts: sagLine(start, end, 0.05, 8), alpha: 0.7 * (1 - ease(since / 2500)) })
    if (since < 300) base.squash = 1 - ease(since / 300)
  }

  // 2. The rappel: does it ride its line down this epoch, how deep, and when.
  const arrived = TRAVEL_AT + travelMs
  const rides = rnd(seed, 5103, e) < (busy ? 0.85 : 0.5)
  const dropAt = arrived + 500 + rnd(seed, 5104, e) * 900
  const climbAt = RIDE_EPOCH_MS - CLIMB_MS - 250
  if (!rides || o < dropAt || climbAt - dropAt < DROP_MS + 300) { scene.riders.push(base); return scene }
  const depth = (60 + rnd(seed, 5105, e) * 80) * (busy ? 1.45 : 1)
  let paid: number, action: Rider['action'], heading: number, moving: boolean
  if (o < dropAt + DROP_MS) { // the drop: fast, then the silk stretches and gives a small bounce
    const u = (o - dropAt) / DROP_MS
    paid = u < 0.7 ? ease(u / 0.7) * 1.08 : 1.08 - 0.08 * ease((u - 0.7) / 0.3)
    action = 'drop'; heading = Math.PI / 2; moving = false
  } else if (o < climbAt) { paid = 1; action = 'hang'; heading = Math.PI / 2; moving = false }
  else { // the climb back: hand over hand in bursts, head up
    const c = (o - climbAt) / CLIMB_MS, k = Math.floor(c * 4), f = c * 4 - k
    paid = 1 - (k + (f >= 0.35 ? ease((f - 0.35) / 0.65) : 0)) / 4
    action = 'climb'; heading = -Math.PI / 2; moving = f >= 0.35
  }
  const reel = reelFactor(t, startles)
  if (reel < 1) { paid = Math.min(paid, paid * reel); if (frozen) { action = 'reel'; heading = -Math.PI / 2; moving = reel > 0.02 && t - Math.max(...startles.filter(s => s <= t)) < REEL_MS } }
  const y = end.y + depth * paid
  if (paid <= 0.04) { scene.riders.push({ ...base, action: frozen ? 'reel' : base.action }); return scene }
  // the pendulum: a gentle sway that grows with the length of line out, and a slow twist of the body on the silk
  const swing = Math.sin(t / 820 + rnd(seed, 5106, e) * 6) * Math.min(6, depth * paid * 0.05)
  const x = end.x + (frozen ? 0 : swing)
  const twist = frozen ? 0 : Math.sin(t / 1300) * 0.18
  scene.silk.push({ pts: [end, { x, y: y - RIDER_SIZE * 0.42 }], alpha: 0.85 })
  scene.riders.push({ ...base, x, y, view: 'top', heading: heading + twist, moving, action, anchor: end, crouch: 0, squash: 0, lean: 0, headTurn: action === 'hang' ? scanHead(seed, 52, t, 0.5) : 0 })
  return scene
}

/** A compact description, equal for equal inputs: used to prove a frozen frame is reproducible. */
export function rideSignature(scene: RideScene): string {
  const r = Math.round
  return scene.riders.map(s => `${s.id}:${s.action}@${s.perch}:${r(s.x)},${r(s.y)}^${r(s.lift)}`).join('|') + `#${scene.silk.length}`
}
