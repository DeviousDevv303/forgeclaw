// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.

import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  HABITATS, WILD_TYPE, emptyExposure, evolveTraits, recordExposure, type ExposureState,
} from './spiderEvolution'

function lived(days: number, perHabitat: Partial<Record<string, [number, number]>>): ExposureState {
  let s = emptyExposure()
  for (const [h, pair] of Object.entries(perHabitat)) {
    if (!pair) continue
    const [present, busy] = pair
    s = recordExposure(s, h as never, present, busy, 1_700_000_000_000, false)
  }
  return { ...s, daysSeen: days }
}

describe('spider evolution', () => {
  it('is deterministic: same exposure in, same traits out', () => {
    const s = lived(3, { nexus: [40_000, 20_000], forge: [5_000, 1_000] })
    expect(evolveTraits(s, 'nexus')).toEqual(evolveTraits(s, 'nexus'))
  })

  it('neglect stays wild-type: a habitat never lived in does not evolve', () => {
    const s = lived(7, { forge: [200_000, 100_000] })
    const t = evolveTraits(s, 'settings')
    expect(t.sizeScale).toBeCloseTo(WILD_TYPE.sizeScale, 5)
    expect(t.boldness).toBeCloseTo(WILD_TYPE.boldness, 5)
    expect(t.specialisation).toBeLessThanOrEqual(0.01)
  })

  it('presence grows the body: more hours at home, larger and crisper', () => {
    const young = evolveTraits(lived(1, { forge: [3_600, 0] }), 'forge')
    const grown = evolveTraits(lived(7, { forge: [72_000, 0] }), 'forge')
    expect(grown.sizeScale).toBeGreaterThan(young.sizeScale)
    expect(grown.banding).toBeGreaterThan(young.banding)
    expect(grown.marking).toBeGreaterThan(young.marking)
  })

  it('a busy home breeds boldness and warms the glint; a calm home breeds silk', () => {
    const busy = evolveTraits(lived(4, { activity: [36_000, 36_000] }), 'activity')
    const calm = evolveTraits(lived(4, { activity: [36_000, 0] }), 'activity')
    expect(busy.boldness).toBeGreaterThan(calm.boldness)
    expect(busy.glintShift).toBeGreaterThan(calm.glintShift)
    expect(calm.silkiness).toBeGreaterThan(busy.silkiness)
  })

  it('specialisation diverges: the dominant habitat specialises most', () => {
    const s = lived(5, { nexus: [100_000, 10_000], settings: [2_000, 0], forge: [2_000, 0] })
    expect(evolveTraits(s, 'nexus').specialisation).toBeGreaterThan(evolveTraits(s, 'settings').specialisation)
  })

  it('every trait stays inside its documented bounds under extreme exposure', () => {
    const s = lived(365, Object.fromEntries(HABITATS.map(h => [h, [10_000_000, 10_000_000]])))
    for (const h of HABITATS) {
      const t = evolveTraits(s, h)
      expect(t.sizeScale).toBeGreaterThanOrEqual(0.85); expect(t.sizeScale).toBeLessThanOrEqual(1.2)
      for (const k of ['banding', 'marking', 'boldness', 'silkiness', 'specialisation'] as const) {
        expect(t[k]).toBeGreaterThanOrEqual(0); expect(t[k]).toBeLessThanOrEqual(1)
      }
      expect(t.glintShift).toBeGreaterThanOrEqual(-20); expect(t.glintShift).toBeLessThanOrEqual(35)
    }
  })

  it('recordExposure is pure and tracks first-seen and days', () => {
    const a = emptyExposure()
    const b = recordExposure(a, 'forge', 60, 30, 123_000, true)
    expect(a.habitats.forge.presentSec).toBe(0) // untouched
    expect(b.habitats.forge).toEqual({ presentSec: 60, busySec: 30 })
    expect(b.firstSeenAt).toBe(123_000)
    expect(b.daysSeen).toBe(1)
    const c = recordExposure(b, 'forge', 60, 0, 456_000, false)
    expect(c.firstSeenAt).toBe(123_000) // first seen never moves
    expect(c.daysSeen).toBe(1)
  })

  it('LAW: the evolution module imports nothing from the ledger, events, or app state', () => {
    const src = readFileSync(new URL('./spiderEvolution.ts', import.meta.url), 'utf8')
    const imports = [...src.matchAll(/^import .*$/gm)].map(m => m[0]).join('\n')
    expect(imports).not.toMatch(/spiderlings|forgeOps|ledger|App\.tsx|storage/)
  })
})
