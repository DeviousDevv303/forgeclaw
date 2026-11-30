// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.

/**
 * Device-platform detection. The result is written to <html data-platform="…"> once at
 * boot so platform-specific CSS is scoped by attribute (`html[data-platform="ios"] …`)
 * instead of by feature-query guesses. iOS rules can never reach Android and vice versa.
 */
export type Platform = 'ios' | 'android' | 'other'

interface PlatformSignals {
  userAgent?: string
  platform?: string
  maxTouchPoints?: number
}

export function detectPlatform(nav: PlatformSignals): Platform {
  const ua = nav.userAgent ?? ''
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios'
  // iPadOS 13+ Safari reports a desktop-Mac UA; real Macs have no multi-touch screen.
  if (nav.platform === 'MacIntel' && (nav.maxTouchPoints ?? 0) > 1) return 'ios'
  if (/Android/i.test(ua)) return 'android'
  return 'other'
}

export function applyPlatform(doc: Document = document, nav: PlatformSignals = navigator): Platform {
  const p = detectPlatform(nav)
  doc.documentElement.setAttribute('data-platform', p)
  return p
}
