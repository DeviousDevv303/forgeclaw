// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.

/** What the tab-rider overlay reads from its surroundings: the scene's light and the perches in the DOM. Kept out of the component
 * file so it exports only a component (fast refresh). */
import type { NeuralState } from '../hooks/useNeuralState'
import { solveProgress } from './cubeMotion'
import type { Perch } from './spiderUI'

/** The eyeshine colour, the same tone the throne's cube and cables are lit with (ThroneRig). */
export function sceneGlint(state: NeuralState, now: number): string {
  const tone = state.errorLevel === 2 ? [255, 60, 70] : state.phase === 'blocked' ? [255, 190, 70] : solveProgress(state.completedAt, now) !== null ? [60, 255, 150] : [90, 175, 255]
  return `rgba(${Math.round(200 + tone[0] * 0.2)},${Math.round(200 + tone[1] * 0.2)},${Math.round(200 + tone[2] * 0.2)},0.95)`
}

/** Read the perches from the DOM: visible elements marked data-spider-perch, in document order. */
export function readPerches(root: ParentNode = document): Perch[] {
  const out: Perch[] = []
  root.querySelectorAll<HTMLElement>('[data-spider-perch]').forEach(el => {
    const r = el.getBoundingClientRect()
    if (r.width > 8 && r.height > 8 && r.bottom > 0 && r.top < window.innerHeight) out.push({ id: el.dataset.spiderPerch || '', x: r.left, y: r.top, w: r.width, h: r.height })
  })
  return out
}

