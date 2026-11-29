// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { applyPlatform, detectPlatform } from './platform'

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1'
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 Chrome/150.0 Mobile Safari/537.36'
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15'

describe('detectPlatform', () => {
  it('iPhone UA → ios', () => expect(detectPlatform({ userAgent: IPHONE })).toBe('ios'))
  it('Android UA → android', () => expect(detectPlatform({ userAgent: ANDROID })).toBe('android'))
  it('iPadOS desktop-class UA with multi-touch → ios', () =>
    expect(detectPlatform({ userAgent: MAC, platform: 'MacIntel', maxTouchPoints: 5 })).toBe('ios'))
  it('a real Mac (no touch) → other', () =>
    expect(detectPlatform({ userAgent: MAC, platform: 'MacIntel', maxTouchPoints: 0 })).toBe('other'))
  it('empty signals → other', () => expect(detectPlatform({})).toBe('other'))
})

describe('applyPlatform', () => {
  it('stamps data-platform on <html>', () => {
    applyPlatform(document, { userAgent: ANDROID })
    expect(document.documentElement.getAttribute('data-platform')).toBe('android')
    applyPlatform(document, { userAgent: IPHONE })
    expect(document.documentElement.getAttribute('data-platform')).toBe('ios')
  })
})
