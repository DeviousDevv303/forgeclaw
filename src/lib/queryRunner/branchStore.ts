// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
//
// Reads and writes the Query Runner's files on the query-runs branch through the GitHub contents API.
// Used by both sides: the app (owner token) and the runner (the workflow's GITHUB_TOKEN). The contents API,
// not raw.githubusercontent.com, so a just-written step is readable at once (raw is CDN-cached for minutes).

import { QUERY_RUNS_BRANCH } from './protocol'

export interface BranchStore {
  token: string
  owner: string
  repo: string
  fetchImpl?: typeof fetch
}

const API = 'https://api.github.com'

function headers(store: BranchStore): Record<string, string> {
  return {
    Authorization: `Bearer ${store.token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'Content-Type': 'application/json',
  }
}

const toBase64 = (text: string) => {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}
const fromBase64 = (b64: string) => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g, '')), c => c.charCodeAt(0)))

async function call(store: BranchStore, path: string, init: RequestInit = {}): Promise<Response> {
  return (store.fetchImpl ?? fetch)(`${API}/repos/${store.owner}/${store.repo}${path}`, { cache: 'no-store', ...init, headers: { ...headers(store), ...(init.headers as Record<string, string> | undefined) } })
}

/** Makes sure the query-runs branch exists: an orphan branch (no repository files), like the other results branches. */
export async function ensureRunsBranch(store: BranchStore): Promise<void> {
  const existing = await call(store, `/git/ref/heads/${QUERY_RUNS_BRANCH}`)
  if (existing.ok) return
  if (existing.status !== 404) throw new Error(`query-runs branch check failed: GitHub HTTP ${existing.status}`)
  const tree = await call(store, '/git/trees', { method: 'POST', body: JSON.stringify({ tree: [{ path: 'README.md', mode: '100644', type: 'blob', content: 'Query Runner results (sealed). Written by .github/workflows/query-runner.yml.\n' }] }) })
  if (!tree.ok) throw new Error(`query-runs branch: creating its first tree failed (GitHub HTTP ${tree.status})`)
  const commit = await call(store, '/git/commits', { method: 'POST', body: JSON.stringify({ message: 'query-runs: start the results branch', tree: (await tree.json() as { sha: string }).sha, parents: [] }) })
  if (!commit.ok) throw new Error(`query-runs branch: creating its first commit failed (GitHub HTTP ${commit.status})`)
  const created = await call(store, '/git/refs', { method: 'POST', body: JSON.stringify({ ref: `refs/heads/${QUERY_RUNS_BRANCH}`, sha: (await commit.json() as { sha: string }).sha }) })
  // 422: another writer created it first, which is what we wanted.
  if (!created.ok && created.status !== 422) throw new Error(`query-runs branch could not be created (GitHub HTTP ${created.status})`)
}

/** The file's text, or null when it does not exist yet. */
export async function readRunFile(store: BranchStore, path: string): Promise<string | null> {
  const res = await call(store, `/contents/${path}?ref=${QUERY_RUNS_BRANCH}`)
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`reading ${path} failed: GitHub HTTP ${res.status}`)
  const body = await res.json() as { content?: string; encoding?: string; download_url?: string; size?: number }
  if (body.encoding === 'base64' && typeof body.content === 'string' && body.content) return fromBase64(body.content)
  // Files over 1 MB come back without inline content; read the blob instead.
  const blob = await call(store, `/contents/${path}?ref=${QUERY_RUNS_BRANCH}`, { headers: { Accept: 'application/vnd.github.raw+json' } })
  if (!blob.ok) throw new Error(`reading ${path} failed: GitHub HTTP ${blob.status}`)
  return blob.text()
}

/** Writes a new file (append-only protocol: each path is written once). Retries the branch-head race (409/422). */
export async function writeRunFile(store: BranchStore, path: string, text: string, message: string): Promise<void> {
  const delays = [0, 400, 1200, 2500, 5000]
  let last = ''
  for (const delay of delays) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay))
    const res = await call(store, `/contents/${path}`, { method: 'PUT', body: JSON.stringify({ message, content: toBase64(text), branch: QUERY_RUNS_BRANCH }) })
    if (res.ok) return
    last = `GitHub HTTP ${res.status}`
    // 422 "sha wasn't supplied": the file already exists — an earlier attempt landed although its answer was lost.
    if (res.status === 422 && (await readRunFile(store, path)) !== null) return
    if (![409, 422, 500, 502, 503, 504].includes(res.status)) break
  }
  throw new Error(`writing ${path} failed: ${last}`)
}
