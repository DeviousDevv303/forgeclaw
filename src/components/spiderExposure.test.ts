// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.

import { describe, expect, it } from 'vitest'
import { EXPOSURE_KEY, habitatForTab, isBusyPhase, isNewLocalDay, loadExposure, saveExposure, tickExposure } from './spiderExposure'
import { emptyExposure } from './spiderEvolution'

function fakeStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial))
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v) }, map }
}

describe('spider exposure recording', () => {
  it('maps app tabs to habitats, forgemind is forge, unknown tabs record nothing', () => {
    expect(habitatForTab('forgemind')).toBe('forge')
    expect(habitatForTab('nexus')).toBe('nexus')
    expect(habitatForTab('settings')).toBe('settings')
    expect(habitatForTab('bogus')).toBeNull()
  })

  it('busy means actively working: planning/executing/verifying/streaming, not idle or blocked', () => {
    for (const p of ['planning', 'executing', 'verifying', 'streaming']) expect(isBusyPhase(p)).toBe(true)
    for (const p of ['idle', 'blocked']) expect(isBusyPhase(p)).toBe(false)
  })

  it('day boundary is the local calendar, not 24 elapsed hours', () => {
    const lateEvening = new Date(2026, 11, 9, 23, 59).getTime()
    const justAfterMidnight = new Date(2026, 11, 10, 0, 1).getTime()
    const nextMorning = new Date(2026, 11, 10, 8, 0).getTime()
    expect(isNewLocalDay(lateEvening, justAfterMidnight)).toBe(true) // 2 minutes apart, new day
    expect(isNewLocalDay(justAfterMidnight, nextMorning)).toBe(false) // 8 hours apart, same day
    expect(isNewLocalDay(0, nextMorning)).toBe(true) // first ever tick
  })

  it('ticks accumulate presence and busy share on the right habitat only', () => {
    let s = emptyExposure()
    s = tickExposure(s, 'nexus', true, 5, 0, new Date(2026, 11, 10, 9, 0).getTime())
    s = tickExposure(s, 'nexus', false, 5, new Date(2026, 11, 10, 9, 0).getTime(), new Date(2026, 11, 10, 9, 0, 5).getTime())
    expect(s.habitats.nexus).toEqual({ presentSec: 10, busySec: 5 })
    expect(s.habitats.forge.presentSec).toBe(0)
    expect(s.daysSeen).toBe(1)
    const same = tickExposure(s, 'bogus', true, 5, 0, Date.now())
    expect(same).toBe(s) // unknown tab: state untouched, same reference
  })

  it('persistence round-trips, and any corrupt record falls back to wild-type', () => {
    const store = fakeStorage()
    const s = tickExposure(emptyExposure(), 'forgemind', true, 42, 0, Date.now())
    saveExposure(s, store)
    expect(store.map.has(EXPOSURE_KEY)).toBe(true)
    expect(loadExposure(store)).toEqual(s)

    for (const bad of ['{oops', '"text"', '{"v":2}', '{"v":1,"firstSeenAt":0,"daysSeen":0,"habitats":{}}']) {
      expect(loadExposure(fakeStorage({ [EXPOSURE_KEY]: bad }))).toEqual(emptyExposure())
    }
    expect(loadExposure(null)).toEqual(emptyExposure())
  })
})
