import { describe, expect, it } from 'vitest'
import { imageDownloadName } from './imageDownloadName'

describe('imageDownloadName', () => {
  it('gives two different message ids two different names', () => {
    expect(imageDownloadName('msg-1712345678901')).not.toBe(imageDownloadName('msg-1712345678902'))
  })

  it('is deterministic: the same id yields the same name', () => {
    expect(imageDownloadName('abc-123')).toBe(imageDownloadName('abc-123'))
  })

  it('produces a filename-safe .png name with the forgeclaw- prefix', () => {
    const name = imageDownloadName('1712345678901')
    expect(name).toMatch(/^forgeclaw-[A-Za-z0-9._-]+\.png$/)
    expect(name).toBe('forgeclaw-1712345678901.png')
  })

  it('sanitizes hostile ids into a safe filename', () => {
    const name = imageDownloadName('../evil path/with spaces & ?.png')
    expect(name).toMatch(/^forgeclaw-[A-Za-z0-9._-]+\.png$/)
    expect(name).not.toContain('/')
    expect(name).not.toContain(' ')
    expect(name.startsWith('forgeclaw-..')).toBe(false)
  })

  it('falls back to a safe name for an empty or all-separator id', () => {
    expect(imageDownloadName('')).toBe('forgeclaw-image.png')
    expect(imageDownloadName('...---')).toBe('forgeclaw-image.png')
  })
})
