// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
// ─── Credential backup: set once, never again ────────────────────────────────
// Owner directive 2026-12-11: "I don't want to have to keep configuring that token all the time." The unlock
// credentials live in localStorage, one copy each. Every write of them now also lands in this browser's IndexedDB,
// and at startup, before the app reads anything, a credential missing from localStorage but present here is put
// back silently. No prompt, no Settings trip.
//
// Rules:
// - A deliberate clear (an empty SAVE of the token, a family code removed) deletes the backup too, so nothing the
//   owner removed comes back on its own (F-030).
// - The startup backfill only ADDS values that localStorage holds; it never deletes a backup. A failed restore can
//   therefore never wipe the copy that would have restored it.
// - Limit, stated plainly: this is the same browser's storage. "Clear site data" wipes both copies, and a private
//   or in-app tab has storage of its own that nothing on the page can reach.

export const VAULT_KEYS = ['gh_token', 'fc_relay_owner_key', 'forgeclaw_family_code', 'forgeclaw_family_code_verified'] as const
export type VaultKey = typeof VAULT_KEYS[number]

const DB_NAME = 'forgeclaw-credentials-v1'
const STORE = 'kv'
/** Startup waits at most this long for the backup before rendering anyway. */
export const RESTORE_TIMEOUT_MS = 800

let dbPromise: Promise<IDBDatabase | null> | null = null

function openVault(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise
  dbPromise = new Promise(resolve => {
    try {
      if (typeof indexedDB === 'undefined') { resolve(null); return }
      const req = indexedDB.open(DB_NAME, 1)
      req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE) }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
      req.onblocked = () => resolve(null)
    } catch { resolve(null) }
  })
  return dbPromise
}

function run(db: IDBDatabase, mode: IDBTransactionMode, body: (store: IDBObjectStore) => IDBRequest<unknown> | void): Promise<unknown> {
  return new Promise(resolve => {
    try {
      const tx = db.transaction(STORE, mode)
      const req = body(tx.objectStore(STORE))
      tx.oncomplete = () => resolve(req ? req.result : undefined)
      tx.onerror = () => resolve(undefined)
      tx.onabort = () => resolve(undefined)
    } catch { resolve(undefined) }
  })
}

const isVaultKey = (key: string): key is VaultKey => (VAULT_KEYS as readonly string[]).includes(key)

/** Mirror one credential write (value) or deliberate clear (null). Best-effort; never throws. */
export async function mirrorCredential(key: string, value: string | null): Promise<void> {
  if (!isVaultKey(key)) return
  const db = await openVault()
  if (!db) return
  await run(db, 'readwrite', store => { if (value) store.put(value, key); else store.delete(key) })
}

function readLocal(key: string): string | null {
  try { return localStorage.getItem(key) } catch { return null }
}

/**
 * Startup: put back every credential localStorage lost, then back up every one it holds (add-only).
 * Returns the keys restored. Never throws; resolves within RESTORE_TIMEOUT_MS whatever IndexedDB does.
 */
export async function restoreCredentials(timeoutMs = RESTORE_TIMEOUT_MS): Promise<VaultKey[]> {
  const work = (async () => {
    const db = await openVault()
    if (!db) return []
    const restored: VaultKey[] = []
    for (const key of VAULT_KEYS) {
      const local = readLocal(key)
      if (local) { await run(db, 'readwrite', store => { store.put(local, key) }); continue }
      const backup = await run(db, 'readonly', store => store.get(key))
      if (typeof backup === 'string' && backup) {
        try { localStorage.setItem(key, backup); restored.push(key) } catch { /* storage unwritable: nothing to restore into */ }
      }
    }
    return restored
  })()
  const timeout = new Promise<VaultKey[]>(resolve => setTimeout(() => resolve([]), timeoutMs))
  return Promise.race([work.catch(() => []), timeout])
}

/** Tests only. */
export function __resetCredentialVaultForTests(): void {
  dbPromise = null
}
