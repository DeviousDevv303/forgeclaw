// @vitest-environment node
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { CLIMB_MS, REEL_HOLD_MS, REEL_MS, RIDE_EPOCH_MS, historyAt, perchFor, reelFactor, rideScene, rideSignature, type Perch, type RideHistory } from './spiderUI'

// The real tab bar's shape: four buttons in a row, ~40px tall, under the header.
const TABS: Perch[] = [
  { id: 'forgemind', x: 8, y: 60, w: 96, h: 40 }, { id: 'agents', x: 104, y: 60, w: 96, h: 40 },
  { id: 'activity', x: 200, y: 60, w: 110, h: 40 }, { id: 'settings', x: 310, y: 60, w: 110, h: 40 },
]
const IDLE: RideHistory = { active: [{ at: 0, id: 'forgemind' }], busy: [{ at: 0, on: false }] }
const BUSY: RideHistory = { active: [{ at: 0, id: 'forgemind' }], busy: [{ at: 0, on: true }] }
const sampled = (seed: number, hist: RideHistory, epochs = 200) => Array.from({ length: epochs * 14 }, (_, i) => rideScene(seed, i * (RIDE_EPOCH_MS / 14), TABS, hist))

describe('pure and reproducible', () => {
  it('the same inputs give the same scene in any call order', () => {
    const ts = [0, 900, 2500, 7100, 15_000, 60_000, 301_000]
    const f = ts.map(t => rideSignature(rideScene(11, t, TABS, IDLE)))
    const b = [...ts].reverse().map(t => rideSignature(rideScene(11, t, TABS, IDLE))).reverse()
    expect(b).toEqual(f)
  })
  it('different seeds ride differently', () => {
    const sig = (seed: number) => Array.from({ length: 60 }, (_, i) => rideSignature(rideScene(seed, i * 1300, TABS, IDLE))).join('/')
    expect(sig(11)).not.toBe(sig(12))
  })
  it('no perches (the tab bar off screen) means nothing is drawn', () => {
    expect(rideScene(11, 5000, [], IDLE)).toEqual({ riders: [], silk: [] })
  })
})

describe('it lives on the tabs', () => {
  it('exactly one rider, always on or hanging below a real tab, never above the bar or beside it', () => {
    for (const s of sampled(11, IDLE, 80)) {
      expect(s.riders).toHaveLength(1)
      const r = s.riders[0]
      expect(r.x).toBeGreaterThanOrEqual(TABS[0].x - 8); expect(r.x).toBeLessThanOrEqual(TABS[3].x + TABS[3].w + 8)
      expect(r.y - r.lift).toBeGreaterThanOrEqual(TABS[0].y + TABS[0].h - 40) // a hop lifts it, nothing else puts it above the underline
      expect(TABS.map(t => t.id)).toContain(r.perch)
    }
  })
  it('visits every tab over time, and the active tab most', () => {
    const counts = new Map<string, number>()
    for (let e = 0; e < 600; e++) { const id = TABS[perchFor(11, e, TABS, IDLE)].id; counts.set(id, (counts.get(id) ?? 0) + 1) }
    for (const t of TABS) expect(counts.get(t.id) ?? 0, t.id).toBeGreaterThan(20)
    expect(counts.get('forgemind')!).toBeGreaterThan(Math.max(counts.get('agents')!, counts.get('activity')!, counts.get('settings')!))
  })
  it('follows the owner: switching to Settings makes Settings its favourite from the next epoch on', () => {
    const hist: RideHistory = { active: [{ at: 0, id: 'forgemind' }, { at: 100 * RIDE_EPOCH_MS, id: 'settings' }], busy: [] }
    const share = (from: number, to: number) => { let n = 0; for (let e = from; e < to; e++) if (TABS[perchFor(11, e, TABS, hist)].id === 'settings') n++; return n / (to - from) }
    expect(share(101, 400)).toBeGreaterThan(share(0, 100) + 0.2)
  })
  it('walks between near tabs and jumps between far ones, with a dragline on the jump', () => {
    const actions = new Set(sampled(11, IDLE, 120).map(s => s.riders[0].action))
    expect(actions).toContain('walk'); expect(actions).toContain('hop')
    const hop = sampled(11, IDLE, 120).find(s => s.riders[0].action === 'hop' && s.riders[0].lift > 3)!
    expect(hop.silk.length).toBeGreaterThan(0)
  })
})

describe('it rides its web down', () => {
  it('drops, hangs and climbs back, always on a line fixed to the tab underline', () => {
    const scenes = sampled(11, IDLE, 120)
    const acts = new Set(scenes.map(s => s.riders[0].action))
    for (const a of ['drop', 'hang', 'climb', 'perch']) expect(acts, a).toContain(a)
    for (const s of scenes) {
      const r = s.riders[0]
      if (r.action !== 'drop' && r.action !== 'hang' && r.action !== 'climb') continue
      expect(r.anchor).not.toBeNull()
      const tab = TABS.find(t => t.id === r.perch)!
      expect(r.anchor!.y).toBeCloseTo(tab.y + tab.h - 1.5, 5); expect(r.anchor!.x).toBeGreaterThan(tab.x); expect(r.anchor!.x).toBeLessThan(tab.x + tab.w)
      expect(r.y).toBeGreaterThan(r.anchor!.y) // below the bar
      expect(s.silk.some(l => l.pts[0].x === r.anchor!.x && l.pts[0].y === r.anchor!.y)).toBe(true)
    }
  })
  it('is back up on the bar at every epoch boundary (no teleport between epochs)', () => {
    for (let e = 1; e < 200; e++) {
      const before = rideScene(11, e * RIDE_EPOCH_MS - 1, TABS, IDLE).riders[0], after = rideScene(11, e * RIDE_EPOCH_MS + 1, TABS, IDLE).riders[0]
      expect(before.action === 'perch' || before.action === 'climb' && before.y - before.anchor!.y < 3, `epoch ${e}`).toBe(true)
      expect(Math.hypot(before.x - after.x, before.y - after.y), `epoch ${e}`).toBeLessThan(4)
    }
  })
  it('while the agent works it rides more often and deeper', () => {
    const depth = (h: RideHistory) => { const d = sampled(11, h, 200).map(s => s.riders[0]).filter(r => r.anchor).map(r => r.y - r.anchor!.y); return { n: d.length, max: Math.max(...d) } }
    const idle = depth(IDLE), busy = depth(BUSY)
    expect(busy.n).toBeGreaterThan(idle.n * 1.3); expect(busy.max).toBeGreaterThan(idle.max)
  })
  it('the climb back takes CLIMB_MS and is hand over hand (stops between pulls)', () => {
    const s = Array.from({ length: 120 * 140 }, (_, i) => rideScene(11, i * 50, TABS, IDLE).riders[0]).filter(r => r.action === 'climb')
    expect(s.some(r => r.moving)).toBe(true); expect(s.some(r => !r.moving)).toBe(true); expect(CLIMB_MS).toBeGreaterThan(1000)
  })
})

describe('startles: it reels up and freezes', () => {
  it('reelFactor: 1 when calm, down to 0 within REEL_MS, held, then paid out again', () => {
    expect(reelFactor(5000, [])).toBe(1)
    expect(reelFactor(1000 + REEL_MS, [1000])).toBe(0)
    expect(reelFactor(1000 + REEL_HOLD_MS - 1, [1000])).toBe(0)
    expect(reelFactor(1000 + REEL_HOLD_MS + 5000, [1000])).toBe(1)
    expect(reelFactor(500, [1000])).toBe(1) // a future startle does nothing yet
  })
  it('a hanging rider startled is pulled up to the bar and holds still there', () => {
    const all = sampled(11, IDLE, 120), i = all.findIndex(s => s.riders[0].action === 'hang'), hang = all[i].riders[0]
    expect(i).toBeGreaterThanOrEqual(0)
    const t = i * (RIDE_EPOCH_MS / 14)
    const after = rideScene(11, t + REEL_MS + 50, TABS, IDLE, [t]).riders[0]
    expect(after.y).toBeLessThan(hang.y)
    expect(after.y - TABS.find(x => x.id === after.perch)!.y - 40).toBeLessThan(4)
    expect(after.action).toBe('reel'); expect(after.moving).toBe(false)
  })
})

describe('history and boundaries', () => {
  it('historyAt returns the last change at or before t', () => {
    const h = [{ at: 0, id: 'a' }, { at: 10, id: 'b' }]
    expect(historyAt(h, 5)!.id).toBe('a'); expect(historyAt(h, 10)!.id).toBe('b'); expect(historyAt([], 5)).toBeNull()
  })
  it('imports no ledger, no event type: it claims nothing', () => {
    const src = readFileSync(new URL('./spiderUI.ts', import.meta.url), 'utf8')
    const imports = [...src.matchAll(/from '([^']+)'/g)].map(m => m[1])
    expect(imports.every(i => i === './spiderAmbient' || i === './spiderRoutes')).toBe(true)
    expect(src).not.toMatch(/spiderlings|forgeOps|AgentEvent/)
  })
})
