// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetCredentialVaultForTests, restoreCredentials } from './credentialVault'
import { persistGithubToken, resolveGithubToken } from './githubAuth'
import { ensureOwnerKey } from './familyProfile'

const settle = () => new Promise(r => setTimeout(r, 30))

beforeEach(() => {
  localStorage.clear()
  vi.stubEnv('VITE_GITHUB_TOKEN', '')
  vi.stubEnv('VITE_GH_TOKEN', '')
  globalThis.indexedDB = new IDBFactory()
  __resetCredentialVaultForTests()
})

describe('credential backup (owner directive 2026-12-11: set the token once)', () => {
  it('a token saved once comes back by itself after localStorage loses it', async () => {
    expect(persistGithubToken('ghp_owner_token')).toBe(true)
    await settle()
    localStorage.removeItem('gh_token')
    expect(await restoreCredentials()).toEqual(['gh_token'])
    expect(resolveGithubToken()).toBe('ghp_owner_token')
  })

  it('a token saved by an older build (never backed up) is backed up at the first startup and survives later', async () => {
    localStorage.setItem('gh_token', 'ghp_already_saved')
    expect(await restoreCredentials()).toEqual([])
    localStorage.removeItem('gh_token')
    expect(await restoreCredentials()).toEqual(['gh_token'])
    expect(localStorage.getItem('gh_token')).toBe('ghp_already_saved')
  })

  it('a deliberate clear (empty SAVE) is never undone by the backup', async () => {
    persistGithubToken('ghp_owner_token')
    await settle()
    persistGithubToken('')
    await settle()
    expect(await restoreCredentials()).toEqual([])
    expect(localStorage.getItem('gh_token')).toBeNull()
  })

  it('the relay owner key is backed up when provisioned and restored with the token', async () => {
    const fetchImpl = vi.fn(async () => Response.json({ ownerKey: 'owner-relay-key' }))
    expect(await ensureOwnerKey('ghp_owner_token', { relayUrl: 'https://relay.example', fetchImpl })).toBe('owner-relay-key')
    persistGithubToken('ghp_owner_token')
    await settle()
    localStorage.clear()
    expect((await restoreCredentials()).sort()).toEqual(['fc_relay_owner_key', 'gh_token'])
    expect(localStorage.getItem('fc_relay_owner_key')).toBe('owner-relay-key')
  })

  it('startup never waits on a missing or hung IndexedDB', async () => {
    // @ts-expect-error simulate a browser without IndexedDB
    delete globalThis.indexedDB
    __resetCredentialVaultForTests()
    expect(await restoreCredentials(50)).toEqual([])
    globalThis.indexedDB = { open: () => ({}) } as unknown as IDBFactory
    __resetCredentialVaultForTests()
    const started = Date.now()
    expect(await restoreCredentials(50)).toEqual([])
    expect(Date.now() - started).toBeLessThan(1000)
  })
})
