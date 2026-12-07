// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FAMILY_CODE_KEY, getFamilyCode, isFamilyCodeRejection, isVisitor, setFamilyCode, validateFamilyCode } from './publicRelay'

class MemoryStorage implements Storage {
  private values = new Map<string, string>()
  get length() { return this.values.size }
  clear() { this.values.clear() }
  getItem(key: string) { return this.values.get(key) ?? null }
  key(index: number) { return Array.from(this.values.keys())[index] ?? null }
  removeItem(key: string) { this.values.delete(key) }
  setItem(key: string, value: string) { this.values.set(key, value) }
}

beforeEach(() => { vi.stubGlobal('localStorage', new MemoryStorage()) })

describe('family code', () => {
  it('round-trips through localStorage and clears on empty', () => {
    expect(getFamilyCode()).toBe('')
    setFamilyCode(' lighthouse7 ')
    expect(getFamilyCode()).toBe('lighthouse7')
    expect(localStorage.getItem(FAMILY_CODE_KEY)).toBe('lighthouse7')
    setFamilyCode('')
    expect(getFamilyCode()).toBe('')
  })

  it('lifts visitor mode only when a code is entered', () => {
    expect(isVisitor('', 'https://relay.example')).toBe(true)
    setFamilyCode('lighthouse7')
    expect(isVisitor('', 'https://relay.example')).toBe(false)
    // A token holder was never a visitor, code or not.
    expect(isVisitor('ghp_x', 'https://relay.example')).toBe(false)
    // No relay configured: not a public visitor in the first place.
    expect(isVisitor('', '')).toBe(false)
  })

  it('validates through the existing read-only allowlisted runs endpoint', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }))
    await expect(validateFamilyCode(' lighthouse7 ', { relayUrl: 'https://relay.example/', fetchImpl })).resolves.toBeUndefined()
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://relay.example/v1/family/repos/DeviousDevv303/forgeclaw/actions/workflows/qwen3-8b.yml/runs?per_page=1',
      { method: 'GET', headers: { Authorization: 'Bearer lighthouse7' } },
    )
  })

  it('rejects invalid codes and reports relay/config/network failures without echoing credentials', async () => {
    await expect(validateFamilyCode('secret-code', { relayUrl: 'https://relay.example', fetchImpl: vi.fn(async () => new Response('{}', { status: 401 })) }))
      .rejects.toThrow('That family code was not accepted.')
    await expect(validateFamilyCode('secret-code', { relayUrl: '', fetchImpl: vi.fn() }))
      .rejects.toThrow('Family access is not configured')
    await expect(validateFamilyCode('secret-code', { relayUrl: 'https://relay.example', fetchImpl: vi.fn(async () => { throw new Error('secret-code') }) }))
      .rejects.toThrow('Could not reach family access validation')
    await expect(validateFamilyCode('secret-code', { relayUrl: 'https://relay.example', fetchImpl: vi.fn(async () => new Response('{}', { status: 503 })) }))
      .rejects.toThrow('Family access is not configured on the relay.')
  })

  it('classifies only 401/403 as a rejection of the code itself', async () => {
    const run = (status: number) => validateFamilyCode('c', { relayUrl: 'https://relay.example', fetchImpl: vi.fn(async () => new Response('{}', { status })) }).catch(e => e)
    for (const status of [401, 403]) expect(isFamilyCodeRejection(await run(status))).toBe(true)
    for (const status of [404, 500, 503]) expect(isFamilyCodeRejection(await run(status))).toBe(false)
  })
})
