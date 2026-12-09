// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
// Built with love for Cristian Jr., Layla, and Jozae.

/**
 * Payload sealing (owner directive 2026-12-09): the repository stays public, but what the owner asks
 * and what comes back must be unreadable there. Before a workflow dispatch the app seals its text
 * inputs; the workflow opens them with the same key (GitHub secret FC_PAYLOAD_KEY), and seals its
 * result before publishing it to a public branch or artifact. The public sees `fcenc:v1:<base64>`.
 *
 * Format v1: `fcenc:v1:` + base64( iv[12] || AES-256-GCM( deflate-raw( utf-8 text ) ) ).
 * Compressing first keeps a sealed input no larger than the plain one for ordinary text, so the
 * workflow_dispatch size limit is not hit sooner. The Python side is .github/scripts/payload_seal.py;
 * both are pinned to the same test vector.
 *
 * The key comes from the relay (GET /v1/payload-key) with the credential this device already
 * captures with, and is cached on the device. With no key, sealPayload returns the text unchanged
 * (the run still works, as before, and says so in the console) — it never blocks a run.
 */

import { getFamilyCode, PUBLIC_RELAY_URL } from './publicRelay'
import { safeGetItem, safeSetItem } from './storage'

export const SEALED_PREFIX = 'fcenc:v1:'
const KEY_STORAGE = 'fc_payload_key_v1'

let cachedKey: CryptoKey | null = null
let pendingKey: Promise<CryptoKey | null> | null = null

function b64encode(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

function b64decode(text: string): Uint8Array {
  const binary = atob(text)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i)
  return out
}

async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const piped = (new Response(bytes as BodyInit).body as ReadableStream).pipeThrough(stream as ReadableWritablePair<Uint8Array, Uint8Array>)
  return new Uint8Array(await new Response(piped).arrayBuffer())
}

export async function importPayloadKey(base64Key: string): Promise<CryptoKey> {
  const raw = b64decode(base64Key.trim())
  if (raw.length !== 32) throw new Error('payload key must be 32 bytes')
  return crypto.subtle.importKey('raw', raw as BufferSource, 'AES-GCM', false, ['encrypt', 'decrypt'])
}

export function isSealed(text: string): boolean {
  return text.trimStart().startsWith(SEALED_PREFIX)
}

export async function sealWithKey(text: string, key: CryptoKey, iv: Uint8Array = crypto.getRandomValues(new Uint8Array(12))): Promise<string> {
  const packed = await pipe(new TextEncoder().encode(text), new CompressionStream('deflate-raw'))
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource }, key, packed as BufferSource))
  const out = new Uint8Array(iv.length + cipher.length)
  out.set(iv, 0)
  out.set(cipher, iv.length)
  return SEALED_PREFIX + b64encode(out)
}

export async function openWithKey(sealed: string, key: CryptoKey): Promise<string> {
  const bytes = b64decode(sealed.trim().slice(SEALED_PREFIX.length))
  if (bytes.length < 12 + 16) throw new Error('sealed payload is truncated')
  const packed = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12) as BufferSource }, key, bytes.subarray(12) as BufferSource))
  return new TextDecoder().decode(await pipe(packed, new DecompressionStream('deflate-raw')))
}

/** The device's payload key: memory, then device storage, then the relay. null when none can be had. */
export async function getPayloadKey(fetchImpl: typeof fetch = fetch): Promise<CryptoKey | null> {
  if (cachedKey) return cachedKey
  if (pendingKey) return pendingKey
  pendingKey = (async () => {
    const stored = (safeGetItem(KEY_STORAGE) || '').trim()
    if (stored) {
      try { cachedKey = await importPayloadKey(stored); return cachedKey } catch { /* corrupt: fetch again */ }
    }
    const relay = (PUBLIC_RELAY_URL || '').trim().replace(/\/+$/, '')
    const credential = getFamilyCode() || (safeGetItem('fc_relay_owner_key') || '').trim()
    if (!relay || !credential) return null
    try {
      const res = await fetchImpl(`${relay}/v1/payload-key`, { headers: { Authorization: `Bearer ${credential}` }, cache: 'no-store' })
      if (!res.ok) return null
      const body = (await res.json()) as { key?: unknown }
      if (typeof body.key !== 'string') return null
      cachedKey = await importPayloadKey(body.key)
      safeSetItem(KEY_STORAGE, body.key)
      return cachedKey
    } catch {
      return null
    }
  })().finally(() => { pendingKey = null })
  return pendingKey
}

/** Seal text for a public workflow input. Empty text stays empty; no key means the text goes as before. */
export async function sealPayload(text: string): Promise<string> {
  if (!text) return text
  const key = await getPayloadKey()
  if (!key) {
    console.warn('[payload-seal] no payload key on this device; this dispatch is NOT encrypted')
    return text
  }
  return sealWithKey(text, key)
}

/** Open a workflow result. Plain (older or visitor) results pass through unchanged. */
export async function openPayload(text: string): Promise<string> {
  if (!isSealed(text)) return text
  const key = await getPayloadKey()
  if (!key) throw new Error('payload-open: this result is encrypted and this device could not get the payload key from the relay.')
  return openWithKey(text, key)
}

/** Tests only. */
export function __resetPayloadKeyForTests(): void {
  cachedKey = null
  pendingKey = null
}
