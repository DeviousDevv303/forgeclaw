import { describe, expect, it } from 'vitest'
import { withFamilyUnlockHint } from './forgeTools'

const visitor = { ghToken: '', familyCode: undefined, publicRelayUrl: 'https://relay.example' }

describe('withFamilyUnlockHint', () => {
  it('tells a code-less family browser how to unlock image generation', () => {
    const out = withFamilyUnlockHint('No GitHub token configured.', visitor)
    expect(out).toContain('No GitHub token configured.')
    expect(out).toContain('Enter the family code')
  })
  it('leaves owner-only token errors unchanged', () => {
    const msg = 'No GitHub token configured. Add gh_token in memory or settings.'
    expect(withFamilyUnlockHint(msg, visitor)).toBe(msg)
  })
  it('adds nothing when a token or family code is present', () => {
    expect(withFamilyUnlockHint('No GitHub token configured.', { ...visitor, familyCode: 'x' })).toBe('No GitHub token configured.')
    expect(withFamilyUnlockHint('No GitHub token configured.', { ...visitor, ghToken: 't' })).toBe('No GitHub token configured.')
  })
  it('ignores unrelated errors', () => {
    expect(withFamilyUnlockHint('Image prompt must contain 1-4000 characters.', visitor)).toBe('Image prompt must contain 1-4000 characters.')
  })
})
