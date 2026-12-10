// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.

/**
 * useSpiderExposure — the evolution recorder, mounted inside SpiderRiderOverlay (the ambient surface).
 *
 * Every 5 seconds of VISIBLE time it folds the current tab's presence (and the busy share of it) into
 * the persisted ExposureState. Gaps are capped at one tick + slack, so a sleeping phone or a hidden tab
 * can never inflate a habitat's life overnight. It renders nothing and returns the state only so a later
 * stage (canary-gated trait rendering) can consume it from the same mount point.
 */
import { useEffect, useRef, useState } from 'react'
import type { ExposureState } from '../components/spiderEvolution'
import { loadExposure, saveExposure, tickExposure } from '../components/spiderExposure'

const TICK_MS = 5000
const MAX_DT_SEC = 10 // one tick (5s) + slack; anything longer was sleep/hidden time, not presence

export function useSpiderExposure(activeTab: string, busy: boolean, enabled: boolean): ExposureState {
  const [state, setState] = useState<ExposureState>(() => loadExposure())
  const stateRef = useRef(state)
  const tabRef = useRef(activeTab)
  const busyRef = useRef(busy)
  const enabledRef = useRef(enabled)
  tabRef.current = activeTab
  busyRef.current = busy
  enabledRef.current = enabled

  useEffect(() => {
    let last = Date.now()
    let prevTickAt = 0
    const fold = () => {
      const now = Date.now()
      const dt = Math.min(MAX_DT_SEC, Math.max(0, (now - last) / 1000))
      last = now
      if (!enabledRef.current || document.visibilityState !== 'visible' || dt === 0) return
      const next = tickExposure(stateRef.current, tabRef.current, busyRef.current, dt, prevTickAt, now)
      prevTickAt = now
      if (next !== stateRef.current) {
        stateRef.current = next
        saveExposure(next)
        setState(next)
      }
    }
    const id = setInterval(fold, TICK_MS)
    const onVis = () => { if (document.visibilityState === 'hidden') fold() }
    document.addEventListener('visibilitychange', onVis)
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', onVis); fold() }
  }, [])

  return state
}
