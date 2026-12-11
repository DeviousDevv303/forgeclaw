// Owner setup mirror (owner directive 2026-12-07): "however I have it set up at the time, I want
// it to reflect on their end." The owner's app publishes its NON-SECRET setup to the relay
// (PUT /v1/owner/family-profile, authenticated with the relay owner key); a family device pulls
// it (GET /v1/family/profile, family code) and applies it, so family devices follow the owner's
// current setup. Only the keys below ever leave the owner's device: tokens, API keys and
// credentials are never listed, and the relay additionally refuses anything token-shaped.

import { getFamilyCode, PUBLIC_RELAY_URL } from './publicRelay'
import { mirrorCredential } from './credentialVault'

export const FAMILY_PROFILE_KEYS = [
  'fm_provider',
  'fc_gh_owner',
  'fc_gh_repo',
  'fc_owner_scaffold_v1',
  'fm_anthropic_model',
  'fm_openrouter_model',
  'fm_moonshot_model',
  'fm_meta_model',
] as const

// A family device has no API keys of its own, so it can only run providers backed by the
// owner's GitHub workflows (through the relay). Any other owner provider choice is not applied:
// the device keeps a working provider instead of switching to one that would fail every turn.
const FAMILY_RUNNABLE_PROVIDERS = new Set(['qwen', 'corpus', 'nexus', 'nexus-intelligence'])

const MAX_VALUE_CHARS = 32_000

function read(key: string): string | null {
  try { return localStorage.getItem(key) } catch { return null }
}

/** The owner's current mirrorable setup. */
export function collectOwnerProfile(): Record<string, string> {
  const settings: Record<string, string> = {}
  for (const key of FAMILY_PROFILE_KEYS) {
    const value = read(key)
    if (value !== null && value.length <= MAX_VALUE_CHARS) settings[key] = value
  }
  return settings
}

/** Apply a published profile on a family device. Returns true when anything changed. */
export function applyFamilyProfile(settings: Record<string, unknown>): boolean {
  let changed = false
  for (const key of FAMILY_PROFILE_KEYS) {
    const value = settings[key]
    if (typeof value !== 'string' || value.length > MAX_VALUE_CHARS) continue
    if (key === 'fm_provider' && !FAMILY_RUNNABLE_PROVIDERS.has(value)) continue
    if (read(key) === value) continue
    try { localStorage.setItem(key, value); changed = true } catch { /* storage unavailable */ }
  }
  return changed
}

function relayBase(relayUrl?: string): string {
  return (relayUrl ?? PUBLIC_RELAY_URL).trim().replace(/\/+$/, '')
}

export async function publishOwnerProfile(ownerKey: string, options: { relayUrl?: string; fetchImpl?: typeof fetch } = {}): Promise<boolean> {
  const relay = relayBase(options.relayUrl)
  if (!relay || !ownerKey.trim()) return false
  const res = await (options.fetchImpl ?? fetch)(`${relay}/v1/owner/family-profile`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${ownerKey.trim()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ settings: collectOwnerProfile() }),
  })
  return res.ok
}

export async function pullFamilyProfile(options: { code?: string; relayUrl?: string; fetchImpl?: typeof fetch } = {}): Promise<boolean> {
  const relay = relayBase(options.relayUrl)
  const code = (options.code ?? getFamilyCode()).trim()
  if (!relay || !code) return false
  const res = await (options.fetchImpl ?? fetch)(`${relay}/v1/family/profile`, { headers: { Authorization: `Bearer ${code}` } })
  if (!res.ok) return false
  const body = await res.json() as { settings?: Record<string, unknown> }
  return applyFamilyProfile(body?.settings ?? {})
}

/**
 * Owner device: fetch and save the relay owner key using the GitHub token the device already holds
 * (relay GET /v1/owner/key checks the token belongs to the repository owner). No-op when a key is
 * already saved. Returns the key in use, or '' when the relay refuses or is unreachable.
 */
export async function ensureOwnerKey(ghToken: string, options: { relayUrl?: string; fetchImpl?: typeof fetch } = {}): Promise<string> {
  const saved = (read('fc_relay_owner_key') || '').trim()
  if (saved) return saved
  const relay = relayBase(options.relayUrl)
  if (!relay || !ghToken.trim()) return ''
  try {
    const res = await (options.fetchImpl ?? fetch)(`${relay}/v1/owner/key`, { headers: { Authorization: `Bearer ${ghToken.trim()}` } })
    if (!res.ok) return ''
    const key = String(((await res.json()) as { ownerKey?: string })?.ownerKey || '').trim()
    if (key) { try { localStorage.setItem('fc_relay_owner_key', key); void mirrorCredential('fc_relay_owner_key', key) } catch { /* storage unavailable */ } }
    return key
  } catch { return '' }
}
