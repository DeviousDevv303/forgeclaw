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
