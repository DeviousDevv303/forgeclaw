// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
// Built with love for Cristian Jr., Layla, and Jozae.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { __resetPayloadKeyForTests, importPayloadKey, isSealed, openWithKey, sealWithKey, SEALED_PREFIX } from './payloadSeal'

// Shared with .github/scripts/test_payload_seal.py: key bytes 0..31, iv all zero.
export const VECTOR_KEY = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8='
export const VECTOR_TEXT = 'Make an image for my Nena — ñ ✓ "quoted"\n\nsecond paragraph'
/** Sealed by payload_seal.py (Python zlib + cryptography): the app must open what the workflow writes. */
export const PYTHON_SEALED = 'fcenc:v1:AAAAAAAAAAAAAAAA/fF5kOBkT+7AZOR5V3nZUv0Rnv58cSviy8rLV/W6vKYI2qHPDNmQE6Ul5lFn5hg/vKBnAZ7UbrF0oBqAXUVYgOlv54xihx9jf1PB32nroWu+DA=='

afterEach(() => { __resetPayloadKeyForTests(); vi.unstubAllGlobals() })

describe('payload sealing (owner directive 2026-12-09)', () => {
  it('opens what the Python workflow side sealed', async () => {
    expect(await openWithKey(PYTHON_SEALED, await importPayloadKey(VECTOR_KEY))).toBe(VECTOR_TEXT)
  })

  it('round-trips, and the sealed form shows none of the text', async () => {
    const key = await importPayloadKey(VECTOR_KEY)
    const sealed = await sealWithKey(VECTOR_TEXT, key)
    expect(sealed.startsWith(SEALED_PREFIX)).toBe(true)
    expect(isSealed(sealed)).toBe(true)
    expect(sealed).not.toContain('Nena')
    expect(await openWithKey(sealed, key)).toBe(VECTOR_TEXT)
  })

  it('uses a fresh iv each time, so the same question never seals the same way twice', async () => {
    const key = await importPayloadKey(VECTOR_KEY)
    expect(await sealWithKey('hi', key)).not.toBe(await sealWithKey('hi', key))
  })

  it('refuses a tampered or wrong-key payload instead of returning garbage', async () => {
    const key = await importPayloadKey(VECTOR_KEY)
    const other = await importPayloadKey(btoa(String.fromCharCode(...new Uint8Array(32).fill(7))))
    await expect(openWithKey(PYTHON_SEALED, other)).rejects.toThrow()
    const tampered = PYTHON_SEALED.slice(0, -6) + 'AAAA=='
    await expect(openWithKey(tampered, key)).rejects.toThrow()
  })

  it('keeps a long conversation no bigger than the plain text (compressed before sealing)', async () => {
    const key = await importPayloadKey(VECTOR_KEY)
    const long = 'The owner asked about the Kalshi desk and the training run again. '.repeat(200)
    expect((await sealWithKey(long, key)).length).toBeLessThan(long.length)
  })

  it('passes plain results through and asks the relay for the key only once', async () => {
    const { openPayload, sealPayload, getPayloadKey } = await import('./payloadSeal')
    expect(await openPayload('plain old answer')).toBe('plain old answer')
    // No relay credential on this test device: sealing falls back to the text unchanged, never blocks.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await sealPayload('hello')).toBe('hello')
    expect(warn).toHaveBeenCalled()
    expect(await getPayloadKey()).toBeNull()
    await expect(openPayload(PYTHON_SEALED)).rejects.toThrow(/could not get the payload key/)
  })
})

describe('payload sealing with a key already on the device', () => {
  it('seals a dispatch input and opens the matching result', async () => {
    const store = new Map<string, string>([['fc_payload_key_v1', VECTOR_KEY]])
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) }, removeItem: (k: string) => { store.delete(k) } })
    const { sealPayload, openPayload } = await import('./payloadSeal')
    {
      const sealed = await sealPayload('what is my Kalshi balance')
      expect(isSealed(sealed)).toBe(true)
      expect(sealed).not.toContain('Kalshi')
      expect(await openPayload(sealed)).toBe('what is my Kalshi balance')
      expect(await openPayload(PYTHON_SEALED)).toBe(VECTOR_TEXT)
      expect(await sealPayload('')).toBe('')
    }
  })
})
