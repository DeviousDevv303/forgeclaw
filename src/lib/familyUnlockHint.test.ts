import { describe, expect, it } from 'vitest'
import { withFamilyUnlockHint } from './forgeTools'

const visitor = { ghToken: '', familyCode: undefined, publicRelayUrl: 'https://relay.example' }

describe('withFamilyUnlockHint', () => {
  it('tells a browser with nothing saved that it is not unlocked as owner, owner step first, family step second', () => {
    const out = withFamilyUnlockHint('No GitHub token configured.', visitor)
    expect(out).toContain('No GitHub token configured.')
    expect(out).toContain('not unlocked as owner')
    expect(out.indexOf('Owner:')).toBeLessThan(out.indexOf('Enter the family code'))
    expect(out).not.toMatch(/This device is not unlocked for family access/)
  })
  it('owner report 2026-12-11: the owner\'s browser (relay owner key saved) is never addressed as a family-code visitor', () => {
    const out = withFamilyUnlockHint('No GitHub token configured.', { ...visitor, ownerUnlock: { storageReadable: true, hasGithubToken: false, hasOwnerRelayKey: true } })
    expect(out).toContain("This is the owner's browser")
    expect(out).not.toMatch(/family code/i)
  })
  it('says storage is unreadable instead of "not unlocked" when the browser blocks site data', () => {
    const out = withFamilyUnlockHint('No GitHub token configured.', { ...visitor, ownerUnlock: { storageReadable: false, hasGithubToken: false, hasOwnerRelayKey: false } })
    expect(out).toContain('not letting ForgeClaw read its saved data')
    expect(out).not.toMatch(/family code/i)
  })
  it('adds nothing when the relay owner key can serve the call', () => {
    expect(withFamilyUnlockHint('No GitHub token configured.', { ...visitor, ownerRelayKey: 'k' })).toBe('No GitHub token configured.')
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
