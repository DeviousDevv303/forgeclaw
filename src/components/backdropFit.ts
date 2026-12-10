// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.

/**
 * Where the backdrop painting sits on the screen. ONE function, used by both the picture (ThroneBackdrop) and the live layer drawn
 * on top of it (ThroneRig: the cube, the cables, the spiders), so the two can never drift apart.
 *
 * The painting (owner's choice, 2026-12-10) is the owner and Layla on two lattice thrones: landscape, the two faces far apart.
 * A plain "cover" crop on a portrait phone shows ~470 painting px of width and cuts one face off. So:
 *   - wide screens: cover, centred on the two faces (no empty edges);
 *   - narrow screens: scale down only as far as needed to keep the whole FACES window in view, centred on it, and the painting
 *     sits vertically centred; the space above and below is filled by a blurred, dimmed copy (ThroneBackdrop), never empty bars.
 */
export const IMG_W = 1535
export const IMG_H = 1024
/** The owner's face ≈ (495, 300), Layla's ≈ (1060, 420): this window holds both heads with margin. */
export const FACES = { x0: 410, x1: 1150, y0: 200, y1: 500 }
/** The two faces, for tests and anyone placing things relative to them. */
export const FACE_OWNER = { x: 495, y: 300 }
export const FACE_LAYLA = { x: 1060, y: 420 }

/** The header and tab bar on a phone (measured: tab bar bottom at 172 px on a 375 px iPhone SE, 166 px at 412). */
export const PHONE_CHROME_PX = 180

export interface Fit { k: number; ox: number; oy: number }

export function fitBackdrop(w: number, h: number): Fit {
  const cover = Math.max(w / IMG_W, h / IMG_H)
  const k = Math.min(cover, w / (FACES.x1 - FACES.x0))
  const iw = IMG_W * k, ih = IMG_H * k
  const cx = (FACES.x0 + FACES.x1) / 2
  // horizontally: centre the faces, but never pull an edge of the painting inside the screen when it is wider than the screen
  let ox = w / 2 - cx * k
  if (iw >= w) ox = Math.min(0, Math.max(w - iw, ox)); else ox = (w - iw) / 2
  // vertically: centre the faces' band when it overflows (cover), else centre the painting in the screen
  let oy: number
  if (ih >= h) { const cy = (FACES.y0 + FACES.y1) / 2; oy = Math.min(0, Math.max(h - ih, h / 2 - cy * k)) }
  else {
    // centred, but never with the faces under the phone's opaque header and tab bar (an iPhone SE in Safari with its toolbars
    // showing is only ~548 px tall: centring alone put the owner's face behind the tabs)
    oy = Math.max((h - ih) / 2, PHONE_CHROME_PX - FACES.y0 * k)
  }
  return { k, ox, oy }
}

/**
 * The faces are no-fly zones (owner, 2026-12-10: a drifting cube had parked over the owner's eyes and at Layla's forehead).
 * Circles in painting px around each face, hair and cap included; anything that drifts across the screen keeps out of them.
 */
export const FACE_ZONES = [{ ...FACE_OWNER, y: FACE_OWNER.y - 10, r: 125 }, { ...FACE_LAYLA, y: FACE_LAYLA.y - 15, r: 115 }]
export interface Zone { x: number; y: number; r: number }
/** The face zones in screen px for a w×h screen (the same placement as the picture). */
export function faceZonesOnScreen(w: number, h: number): Zone[] {
  const f = fitBackdrop(w, h)
  return FACE_ZONES.map(z => ({ x: f.ox + z.x * f.k, y: f.oy + z.y * f.k, r: z.r * f.k }))
}
/**
 * Push a moving thing of half-size `half` out of every zone: onto the zone's edge, with the inward part of its velocity reflected
 * (a soft bounce, like the screen edges). Returns true when it moved it. Mutates `p`.
 */
export function keepOutOfZones(p: { x: number; y: number; vx: number; vy: number }, zones: readonly Zone[], half: number): boolean {
  let moved = false
  for (const z of zones) {
    const dx = p.x - z.x, dy = p.y - z.y, d = Math.hypot(dx, dy), min = z.r + half
    if (d >= min) continue
    const nx = d > 0.01 ? dx / d : 0, ny = d > 0.01 ? dy / d : 1 // dead centre: out downward
    p.x = z.x + nx * min; p.y = z.y + ny * min
    const vin = p.vx * nx + p.vy * ny
    if (vin < 0) { p.vx -= 1.8 * vin * nx; p.vy -= 1.8 * vin * ny }
    moved = true
  }
  return moved
}
