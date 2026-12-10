// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { FACE_LAYLA, FACE_OWNER, IMG_H, IMG_W, PHONE_CHROME_PX, fitBackdrop } from './backdropFit'

const onScreen = (p: { x: number; y: number }, w: number, h: number, margin: number) => {
  const f = fitBackdrop(w, h), x = f.ox + p.x * f.k, y = f.oy + p.y * f.k
  return x >= margin && x <= w - margin && y >= margin && y <= h - margin
}

describe('the duo painting keeps both faces on screen', () => {
  it('the owner\'s two devices: iPhone SE (375x667, and 375x548 with Safari\'s bars) and the Moto (~412 wide): both faces below the header and tab bar', () => {
    for (const [w, h] of [[375, 667], [375, 548], [412, 915], [412, 780]]) {
      const f = fitBackdrop(w, h), face = 70 * f.k
      for (const p of [FACE_OWNER, FACE_LAYLA]) {
        const x = f.ox + p.x * f.k, y = f.oy + p.y * f.k
        expect(x - face, `${w}x${h}`).toBeGreaterThanOrEqual(0); expect(x + face, `${w}x${h}`).toBeLessThanOrEqual(w)
        expect(y - face, `${w}x${h} face top below the tabs`).toBeGreaterThanOrEqual(PHONE_CHROME_PX); expect(y + face, `${w}x${h}`).toBeLessThanOrEqual(h)
      }
    }
  })
  it('on phones (portrait), both the owner\'s and Layla\'s faces are fully in view, not cropped', () => {
    for (const [w, h] of [[375, 667], [375, 548], [412, 915], [412, 780], [390, 844], [360, 740], [414, 896], [443, 853], [320, 568]]) {
      // a face is ~140 painting px wide: its centre must sit at least half a face (scaled) inside each edge
      const half = 70 * fitBackdrop(w, h).k
      expect(onScreen(FACE_OWNER, w, h, half), `owner ${w}x${h}`).toBe(true)
      expect(onScreen(FACE_LAYLA, w, h, half), `layla ${w}x${h}`).toBe(true)
    }
  })
  it('on wide screens it covers the screen (no empty edge) and both faces are in view', () => {
    for (const [w, h] of [[1100, 900], [1920, 1080], [1366, 768], [2560, 1440], [1024, 768]]) {
      const f = fitBackdrop(w, h)
      expect(f.ox, `${w}`).toBeLessThanOrEqual(0.5); expect(f.oy, `${w}`).toBeLessThanOrEqual(0.5)
      expect(f.ox + IMG_W * f.k, `${w}`).toBeGreaterThanOrEqual(w - 0.5); expect(f.oy + IMG_H * f.k, `${w}`).toBeGreaterThanOrEqual(h - 0.5)
      expect(onScreen(FACE_OWNER, w, h, 20) && onScreen(FACE_LAYLA, w, h, 20), `${w}x${h}`).toBe(true)
    }
  })
  it('on a phone the painting is centred on the two faces, not on the image centre', () => {
    const f = fitBackdrop(390, 844), mid = f.ox + ((FACE_OWNER.x + FACE_LAYLA.x) / 2) * f.k
    expect(Math.abs(mid - 195)).toBeLessThan(25)
  })
})

import { projectCube } from './cube3d'
import { FACE_ZONES, faceZonesOnScreen, keepOutOfZones } from './backdropFit'

describe('cubes stay off the faces (owner, 2026-12-10)', () => {
  it('a drawn cube never reaches further than 1.0 × its size (the renderer pads by 1.0) from its centre (any rotation, the renderer\'s camera)', () => {
    let worst = 0
    for (let i = 0; i < 4000; i++) {
      const rot = { x: -0.55 + Math.sin(i * 0.37) * 0.3, y: i * 0.61, z: Math.sin(i * 1.3) * 0.4 }
      for (const f of projectCube(0, 0, 100, rot)) for (const p of f.outline) worst = Math.max(worst, Math.hypot(p.x, p.y))
    }
    expect(worst / 100).toBeLessThanOrEqual(1.0); expect(worst / 100).toBeGreaterThan(0.9) // the bound is tight, not vacuous
  })
  it('each zone holds its whole face box (±70 painting px around the face)', () => {
    for (const [face, z] of [[FACE_OWNER, FACE_ZONES[0]], [FACE_LAYLA, FACE_ZONES[1]]] as const)
      for (const [dx, dy] of [[-70, -70], [70, -70], [-70, 70], [70, 70]]) expect(Math.hypot(face.x + dx - z.x, face.y + dy - z.y)).toBeLessThanOrEqual(z.r)
  })
  // Cost fix (Muse, 2026-12-10): the drift ran ~960,000 expect() calls in its hot loop and timed out
  // at vitest's 5s default on PR #558's gate (run 48521892782 — a timeout, not an assertion failure;
  // the fence itself held). Every (step, cube, zone) distance is still computed and compared; the loop
  // now tracks the worst clearance and asserts once per size, naming the worst step on failure.
  it('a long simulated drift at 375x667, 375x548 and 412x915: no cube silhouette ever overlaps a face zone', () => {
    let seed = 7
    const rand = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296 }
    for (const [w, h] of [[375, 667], [375, 548], [412, 915]]) {
      const zones = faceZonesOnScreen(w, h)
      const cubes = Array.from({ length: 8 }, () => ({ x: 50 + rand() * (w - 100), y: h * 0.25 + rand() * h * 0.5, vx: (rand() - 0.5) * 2, vy: (rand() - 0.5) * 2, ext: 23 }))
      for (const c of cubes) keepOutOfZones(c, zones, c.ext)
      let worst = Infinity, worstStep = -1
      for (let step = 0; step < 20_000; step++) for (const c of cubes) {
        // the renderer's physics: drift, a random kick (mouse, repulsion), velocity cap, screen and band clamps, then the zones last
        c.vx += (rand() - 0.5) * 0.6; c.vy += (rand() - 0.5) * 0.6
        const v = Math.hypot(c.vx, c.vy); if (v > 2) { c.vx *= 2 / v; c.vy *= 2 / v }
        c.x += c.vx; c.y += c.vy
        if (c.x < 50) { c.x = 50; c.vx *= -0.8 } if (c.x > w - 50) { c.x = w - 50; c.vx *= -0.8 }
        if (c.y < h * 0.25) { c.y = h * 0.25; c.vy = Math.abs(c.vy) } if (c.y > h * 0.75) { c.y = h * 0.75; c.vy = -Math.abs(c.vy) }
        if (step % 500 === 0) c.ext = 23 + rand() * 52 // cubes swell and shrink (tool-lit, pulse): up to a ~75 px reach
        keepOutOfZones(c, zones, c.ext)
        for (const z of zones) {
          const margin = Math.hypot(c.x - z.x, c.y - z.y) - (z.r + c.ext - 1e-6)
          if (margin < worst) { worst = margin; worstStep = step }
        }
      }
      expect(worst, `${w}x${h} worst clearance at step ${worstStep}`).toBeGreaterThanOrEqual(0)
    }
  }, 30_000)
  it('keepOutOfZones bounces: the inward velocity turns outward, a cube outside is left alone', () => {
    const z = [{ x: 0, y: 0, r: 50 }]
    const c = { x: 30, y: 0, vx: -1, vy: 0 }
    expect(keepOutOfZones(c, z, 10)).toBe(true); expect(c.x).toBeCloseTo(60); expect(c.vx).toBeGreaterThan(0)
    const far = { x: 200, y: 0, vx: -1, vy: 0 }
    expect(keepOutOfZones(far, z, 10)).toBe(false); expect(far).toEqual({ x: 200, y: 0, vx: -1, vy: 0 })
  })
})
