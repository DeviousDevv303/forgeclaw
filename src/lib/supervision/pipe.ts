// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.

/**
 * Live supervision — the pipe: transport between this page and the bot mesh, both directions.
 *
 * CARRIER: one PRIVATE GitHub repository under the operator's own account, read and written through the
 * Contents API with the token the app already holds. This is the same idiom as nexusStoreSend.ts (one-tap
 * SEND of the Nexus store): the static Pages app has no server, the token is already here, the repository is
 * verified private before every write, and the mesh reaches the same files with plain `git` or `gh api`. No
 * workflow file, no relay secret, no new authority path.
 *
 *   in   pipe/directives.json   a steering-directive document, EXACTLY what importSteeringDirectives takes:
 *                               { format: 'forgeclaw-steering-directives', version: 1, exportedAt, directives: [...] }
 *                               (or a bare directive array). Written by the owner / regulator side; polled here.
 *   out  pipe/step-ledger.json  exportStepLedger() as-is ({ format: 'forgeclaw-step-ledger', version: 1, ... })
 *                               plus one additive field, `pipe`, carrying the pipe's receipts:
 *                               { imported: [{id, source, at}], refused: [{id, source, reason, at}], truncatedTurns }
 *
 * HANDS: v1 carries directives only from the two steering hands the doctrine names — 'owner' and 'regulator' —
 * read from each directive's existing `source` attribution. A directive with no source is refused as
 * 'unattributed'; any other source (including 'bot', and any unknown string) is refused as 'foreign-attribution'.
 * The monitor drafts; a hand carries. Every refusal is recorded once and travels out in `pipe.refused`.
 * Attribution is as strong as write access to the private repository: that is the authentication boundary.
 *
 * THE PIPE CARRIES, IT DOES NOT INTERPRET. It hands accepted directives to importSteeringDirectives and nothing
 * else. It cannot reach tools, Guardian, or the send loop: a Guardian-blocked step stays blocked.
 *
 * NEVER RESURRECTED: every directive id the pipe has imported is remembered (capped), so a directive that was
 * taken by a turn, cleared with its turn, or expired is never imported again even though it stays in the file.
 * Expired directives are dropped before import (and importSteeringDirectives drops them again).
 *
 * FAILURE-SILENT, BOTH DIRECTIONS: no token, no repo, a public repo, a network error, a GitHub error, a corrupt
 * file — each one is "pipe down": no steering arrives, no ledger leaves, and nothing throws. Nothing here runs
 * inside the send loop; it runs on its own timer, so a turn is never delayed by it.
 */

import { exportStepLedger, type StepLedgerExport } from './stepLedger'
import { importSteeringDirectives, listSteeringDirectives, type SteeringDirective } from './steering'
import { createRepo, type GithubRequest } from '../githubPublish'
import { safeGetItem, safeJsonParse, safeSetItem } from '../storage'

export const DEFAULT_PIPE_REPO = 'forgeclaw-supervision'
export const PIPE_DIRECTIVES_PATH = 'pipe/directives.json'
export const PIPE_LEDGER_PATH = 'pipe/step-ledger.json'
/** The doctrine's two steering hands. Nothing else is carried in v1. */
export const PIPE_HANDS: ReadonlySet<string> = new Set(['owner', 'regulator'])
export const PIPE_RECEIPTS_KEY = 'forgeclaw_supervision_pipe_v1'
export const PIPE_PULL_INTERVAL_MS = 15_000
export const PIPE_PUSH_INTERVAL_MS = 30_000
export const PIPE_MAX_BACKOFF_MS = 5 * 60_000
/** Same Contents-API ceiling nexusStoreSend uses. */
export const PIPE_MAX_BYTES = 900_000
const MAX_SEEN_IDS = 1000
const MAX_RECEIPTS = 100
const GITHUB_API = 'https://api.github.com'
const REPO_NAME_PATTERN = /^[A-Za-z0-9._-]{1,100}$/
const REPO_DESCRIPTION = 'ForgeClaw live supervision pipe — private'
// Same credential family the corpus export refuses: a credential-shaped string never leaves the device.
const SECRET_PATTERN = /(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|sk-ant-[A-Za-z0-9_-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|AKIA[0-9A-Z]{16})/

export type RefusalReason = 'unattributed' | 'foreign-attribution' | 'malformed' | 'not-a-directive-document'
export interface PipeRefusal { id: string; source: string | null; reason: RefusalReason; at: string }
export interface PipeImport { id: string; source: string; at: string }
export interface PipeReceipts { seen: string[]; imported: PipeImport[]; refused: PipeRefusal[] }
export interface PipeLedgerDocument extends StepLedgerExport {
  pipe: { imported: PipeImport[]; refused: PipeRefusal[]; truncatedTurns: number }
}

// ── Receipts (local, durable, capped) ───────────────────────────────────────────────────────────

function emptyReceipts(): PipeReceipts { return { seen: [], imported: [], refused: [] } }

export function readPipeReceipts(): PipeReceipts {
  try {
    const parsed = safeJsonParse<Partial<PipeReceipts> | null>(safeGetItem(PIPE_RECEIPTS_KEY), null)
    if (!parsed || typeof parsed !== 'object') return emptyReceipts()
    return {
      seen: Array.isArray(parsed.seen) ? parsed.seen.filter((x): x is string => typeof x === 'string') : [],
      imported: Array.isArray(parsed.imported) ? parsed.imported : [],
      refused: Array.isArray(parsed.refused) ? parsed.refused : [],
    }
  } catch { return emptyReceipts() }
}

function writePipeReceipts(r: PipeReceipts): void {
  try {
    safeSetItem(PIPE_RECEIPTS_KEY, JSON.stringify({
      seen: r.seen.slice(-MAX_SEEN_IDS), imported: r.imported.slice(-MAX_RECEIPTS), refused: r.refused.slice(-MAX_RECEIPTS),
    }))
  } catch { /* failure-silent */ }
}

// ── Screening: the hands rule, the resurrection rule ────────────────────────────────────────────

/** Directive entries from a document importSteeringDirectives would accept: the envelope or a bare array. */
function directiveEntries(parsed: unknown): unknown[] | null {
  if (Array.isArray(parsed)) return parsed
  if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { directives?: unknown }).directives)) {
    const doc = parsed as { format?: unknown; version?: unknown; directives: unknown[] }
    if (doc.format !== undefined && doc.format !== 'forgeclaw-steering-directives') return null
    if (doc.version !== undefined && doc.version !== 1) return null
    return doc.directives
  }
  return null
}

function expiryMs(d: { expiresAt?: unknown }): number {
  const t = typeof d.expiresAt === 'string' ? Date.parse(d.expiresAt) : NaN
  return Number.isFinite(t) ? t : NaN
}

export interface ScreenResult {
  accepted: SteeringDirective[]
  refused: Array<Omit<PipeRefusal, 'at'>>
  /** Entries passed over without a refusal: already imported once, or already expired. */
  skipped: number
}

/**
 * Pure. Decide which directives in a pulled document the pipe will carry. Only 'owner' / 'regulator' sources pass;
 * ids already imported once and directives already expired are skipped and never come back.
 */
export function screenDirectiveDocument(json: string, seen: ReadonlySet<string>, nowMs: number): ScreenResult {
  const result: ScreenResult = { accepted: [], refused: [], skipped: 0 }
  let parsed: unknown
  try { parsed = JSON.parse(json) } catch { result.refused.push({ id: '(document)', source: null, reason: 'not-a-directive-document' }); return result }
  const entries = directiveEntries(parsed)
  if (!entries) { result.refused.push({ id: '(document)', source: null, reason: 'not-a-directive-document' }); return result }
  for (const raw of entries) {
    if (!raw || typeof raw !== 'object') { result.refused.push({ id: '(entry)', source: null, reason: 'malformed' }); continue }
    const d = raw as Record<string, unknown> & { id?: unknown; source?: unknown; turnId?: unknown; kind?: unknown; note?: unknown; createdAt?: unknown; expiresAt?: unknown }
    const id = typeof d.id === 'string' && d.id ? d.id : '(no id)'
    if (seen.has(id)) { result.skipped++; continue }
    const exp = expiryMs(d)
    if (Number.isFinite(exp) && exp <= nowMs) { result.skipped++; continue }
    if (d.source === undefined || d.source === null || d.source === '') { result.refused.push({ id, source: null, reason: 'unattributed' }); continue }
    if (typeof d.source !== 'string' || !PIPE_HANDS.has(d.source)) {
      result.refused.push({ id, source: String(d.source).slice(0, 40), reason: 'foreign-attribution' }); continue
    }
    const wellFormed = id !== '(no id)' && typeof d.turnId === 'string' && d.turnId !== ''
      && (d.kind === 'halt' || (d.kind === 'note' && typeof d.note === 'string' && d.note.trim() !== ''))
      && typeof d.createdAt === 'string' && typeof d.expiresAt === 'string' && Number.isFinite(exp)
    if (!wellFormed) { result.refused.push({ id, source: d.source, reason: 'malformed' }); continue }
    result.accepted.push(d as unknown as SteeringDirective)
  }
  return result
}

/**
 * Pure-ish (writes only the steering store and the pipe receipts). Carry one pulled document into the page:
 * screen it, hand the accepted directives to importSteeringDirectives in its own format, and remember every id
 * that verifiably landed in the pending store (or was refused) so neither repeats — an id whose import did not
 * land is deliberately NOT remembered, so the next pull retries it. Returns how many directives are pending
 * as a result of this carry. Never throws.
 */
export function carryDirectiveDocument(json: string, nowMs: number = Date.now()): { imported: number; refused: number } {
  try {
    const receipts = readPipeReceipts()
    const seen = new Set(receipts.seen)
    const screened = screenDirectiveDocument(json, seen, nowMs)
    const at = new Date(nowMs).toISOString()
    let imported = 0
    if (screened.accepted.length) {
      importSteeringDirectives(JSON.stringify({
        format: 'forgeclaw-steering-directives', version: 1, exportedAt: at, directives: screened.accepted,
      }), nowMs)
      // A directive counts as imported only once it is actually pending. The steering store
      // rides the corpus storage adapter, and a write that lands in the storage startup
      // window can fail to reach the durable store; an id marked seen here is NEVER carried
      // again, so receipting an unlanded import would lose the directive silently while the
      // ledger claims it arrived. Verify against the pending store: landed ids are marked
      // seen and receipted; unlanded ids stay unseen, and the next pull carries them again.
      const pendingIds = new Set(listSteeringDirectives(nowMs).map(d => d.id))
      for (const d of screened.accepted) {
        if (!pendingIds.has(d.id)) continue
        seen.add(d.id)
        receipts.imported.push({ id: d.id, source: d.source, at })
        imported++
      }
    }
    // A refusal is recorded once per id; a refused document is recorded once per pull that changed the file.
    const refusedIds = new Set(receipts.refused.map(r => r.id))
    let refusedNew = 0
    for (const r of screened.refused) {
      const key = r.id.startsWith('(') ? `${r.id}@${at}` : r.id
      if (refusedIds.has(key)) continue
      receipts.refused.push({ ...r, id: key, at })
      refusedIds.add(key)
      if (!r.id.startsWith('(')) seen.add(r.id)
      refusedNew++
    }
    receipts.seen = [...seen]
    if (imported || refusedNew) writePipeReceipts(receipts)
    return { imported, refused: refusedNew }
  } catch {
    return { imported: 0, refused: 0 }
  }
}

/** The outbound document: the step ledger export unchanged, plus the pipe's receipts. Oldest turns drop to fit. */
export function buildPipeLedgerDocument(): { ok: true; doc: PipeLedgerDocument; json: string } | { ok: false; reason: 'credential' | 'unreadable' } {
  try {
    const ledger = exportStepLedger()
    const receipts = readPipeReceipts()
    let turns = ledger.turns
    let truncatedTurns = 0
    const build = (): PipeLedgerDocument => ({
      ...ledger, turnCount: turns.length, turns,
      pipe: { imported: receipts.imported.slice(-MAX_RECEIPTS), refused: receipts.refused.slice(-MAX_RECEIPTS), truncatedTurns },
    })
    let doc = build()
    let json = JSON.stringify(doc)
    while (new TextEncoder().encode(json).length > PIPE_MAX_BYTES && turns.length > 0) {
      const drop = Math.max(1, Math.ceil(turns.length / 10))
      turns = turns.slice(drop)
      truncatedTurns += drop
      doc = build(); json = JSON.stringify(doc)
    }
    if (SECRET_PATTERN.test(json)) return { ok: false, reason: 'credential' }
    return { ok: true, doc, json }
  } catch {
    return { ok: false, reason: 'unreadable' }
  }
}

// ── GitHub transport ────────────────────────────────────────────────────────────────────────────

function base64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 32_768) binary += String.fromCharCode(...bytes.subarray(i, i + 32_768))
  return btoa(binary)
}

function utf8FromBase64(b64: string): string {
  const binary = atob(b64.replace(/\s+/g, ''))
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return new TextDecoder().decode(bytes)
}

export interface PipeConfig { token: string; repoName: string }
export type PipeStatus =
  | { state: 'off' }
  | { state: 'down'; reason: string; at: string }
  | { state: 'up'; repoFullName: string; lastPullAt?: string; lastPushAt?: string; imported: number; refused: number }

interface RepoTarget { fullName: string; branch: string }

/**
 * One pipe instance: holds the resolved repository, the directives file's ETag (so an unchanged file costs a 304
 * that GitHub does not count against the rate limit), and the last pushed ledger. Every method resolves; none throws.
 */
export class SupervisionPipe {
  private target: RepoTarget | null = null
  private targetKey = ''
  private directivesEtag = ''
  private ledgerSha: string | undefined
  private lastPushedJson = ''
  status: PipeStatus = { state: 'off' }
  private counts = { imported: 0, refused: 0 }
  private lastPullAt?: string
  private lastPushAt?: string

  private readonly request: GithubRequest
  private readonly createRepoImpl: typeof createRepo

  constructor(request: GithubRequest, createRepoImpl: typeof createRepo = createRepo) {
    this.request = request
    this.createRepoImpl = createRepoImpl
  }

  private headers(token: string, extra: Record<string, string> = {}): Record<string, string> {
    return { Authorization: `token ${token}`, Accept: 'application/vnd.github+json', ...extra }
  }

  private down(reason: string): false {
    this.status = { state: 'down', reason: reason.slice(0, 200), at: new Date().toISOString() }
    return false
  }

  private up(): void {
    if (!this.target) return
    this.status = { state: 'up', repoFullName: this.target.fullName, lastPullAt: this.lastPullAt, lastPushAt: this.lastPushAt, ...this.counts }
  }

  /** Resolve (and on the write side, create) the private repository. A repository that is not private is refused. */
  private async resolve(cfg: PipeConfig, create: boolean): Promise<RepoTarget | null> {
    const token = (cfg.token || '').trim()
    const repoName = (cfg.repoName || '').trim()
    if (!token) { this.down('no GitHub token'); return null }
    if (!REPO_NAME_PATTERN.test(repoName) || repoName === '.' || repoName === '..') { this.down('invalid repository name'); return null }
    const key = `${token.slice(-6)}:${repoName}`
    if (this.target && this.targetKey === key && !create) return this.target
    const headers = this.headers(token)
    const me = await this.request(`${GITHUB_API}/user`, { headers })
    if (!me.ok) { this.down(`reading the account: GitHub ${me.status}`); return null }
    const login = ((await me.json()) as { login?: string }).login
    if (!login) { this.down('reading the account: no login'); return null }
    const repoUrl = `${GITHUB_API}/repos/${login}/${repoName}`
    let repoRes = await this.request(repoUrl, { headers })
    if (repoRes.status === 404 && create) {
      await this.createRepoImpl(this.request, { token, name: repoName, private: true, description: REPO_DESCRIPTION })
      repoRes = await this.request(repoUrl, { headers })
    }
    if (!repoRes.ok) { this.down(`reading the repository: GitHub ${repoRes.status}`); return null }
    const repo = (await repoRes.json()) as { full_name?: string; private?: boolean; default_branch?: string }
    // Privacy is structural: checked on the repository as it exists now, before any read is trusted or write is made.
    if (repo.private !== true) { this.target = null; this.down(`${repo.full_name || repoName} is not private`); return null }
    if (this.targetKey !== key) { this.directivesEtag = ''; this.ledgerSha = undefined; this.lastPushedJson = '' }
    this.target = { fullName: repo.full_name || `${login}/${repoName}`, branch: repo.default_branch || 'main' }
    this.targetKey = key
    return this.target
  }

  /** Directives in. Resolves true when the pipe is up (whether or not anything new arrived). */
  async pull(cfg: PipeConfig, nowMs: number = Date.now()): Promise<boolean> {
    try {
      const target = await this.resolve(cfg, false)
      if (!target) return false
      const url = `${GITHUB_API}/repos/${target.fullName}/contents/${PIPE_DIRECTIVES_PATH}?ref=${encodeURIComponent(target.branch)}`
      const res = await this.request(url, { headers: this.headers(cfg.token.trim(), this.directivesEtag ? { 'If-None-Match': this.directivesEtag } : {}), cache: 'no-store' })
      this.lastPullAt = new Date(nowMs).toISOString()
      if (res.status === 304 || res.status === 404) { this.up(); return true }
      if (!res.ok) return this.down(`reading directives: GitHub ${res.status}`)
      const etag = res.headers.get('etag') || ''
      const body = (await res.json()) as { content?: string; encoding?: string }
      if (body.encoding !== 'base64' || typeof body.content !== 'string') return this.down('reading directives: unexpected encoding')
      const carried = carryDirectiveDocument(utf8FromBase64(body.content), nowMs)
      this.counts.imported += carried.imported
      this.counts.refused += carried.refused
      this.directivesEtag = etag
      this.up()
      return true
    } catch (err) {
      return this.down(`reading directives: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  /** Ledger out. Skips the write when nothing changed since the last push. Resolves true when the pipe is up. */
  async push(cfg: PipeConfig, nowMs: number = Date.now()): Promise<boolean> {
    try {
      const built = buildPipeLedgerDocument()
      if (!built.ok) return this.down(built.reason === 'credential' ? 'ledger export refused: credential-shaped content' : 'ledger export unreadable')
      // exportedAt changes every call; compare the content that matters.
      const fingerprint = JSON.stringify({ ...built.doc, exportedAt: '' })
      if (fingerprint === this.lastPushedJson && this.target) { this.up(); return true }
      const target = await this.resolve(cfg, true)
      if (!target) return false
      const token = cfg.token.trim()
      const url = `${GITHUB_API}/repos/${target.fullName}/contents/${PIPE_LEDGER_PATH}`
      const put = async (sha: string | undefined) => this.request(url, {
        method: 'PUT',
        headers: this.headers(token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          message: `step ledger ${built.doc.exportedAt} — ${built.doc.turnCount} turns`,
          content: base64Utf8(built.json),
          branch: target.branch,
          ...(sha ? { sha } : {}),
        }),
      })
      let res = await put(this.ledgerSha)
      if (res.status === 409 || res.status === 422) {
        // Our cached sha is stale (first push this session, or the mesh touched the file): read it once and retry once.
        const head = await this.request(`${url}?ref=${encodeURIComponent(target.branch)}`, { headers: this.headers(token), cache: 'no-store' })
        this.ledgerSha = head.ok ? ((await head.json()) as { sha?: string }).sha : undefined
        res = await put(this.ledgerSha)
      }
      if (!res.ok) return this.down(`writing the ledger: GitHub ${res.status}`)
      this.ledgerSha = ((await res.json()) as { content?: { sha?: string } }).content?.sha
      this.lastPushedJson = fingerprint
      this.lastPushAt = new Date(nowMs).toISOString()
      this.up()
      return true
    } catch (err) {
      return this.down(`writing the ledger: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
}

/**
 * Run the pipe on its own timers while the app is open. Pull every 15 s, push every 30 s (only when the ledger
 * changed). A failing direction backs off (doubling, capped at 5 min) and recovers by itself. Returns stop().
 * Each direction schedules its next tick only after the current one settles, so a slow GitHub never piles requests up.
 */
export function startSupervisionPipe(input: {
  getConfig: () => PipeConfig | null
  request: GithubRequest
  onStatus?: (status: PipeStatus) => void
  pipe?: SupervisionPipe
}): () => void {
  const pipe = input.pipe ?? new SupervisionPipe(input.request)
  let stopped = false
  const handles: Array<ReturnType<typeof setTimeout> | undefined> = []
  const loop = (slot: number, run: (cfg: PipeConfig) => Promise<boolean>, baseMs: number, initialDelayMs: number) => {
    let delay = baseMs
    const tick = async () => {
      if (stopped) return
      let ok = true
      try {
        const cfg = input.getConfig()
        if (cfg) ok = await run(cfg)
        else pipe.status = { state: 'off' }
      } catch { ok = false }
      try { input.onStatus?.(pipe.status) } catch { /* failure-silent */ }
      delay = ok ? baseMs : Math.min(delay * 2, PIPE_MAX_BACKOFF_MS)
      // The next tick is scheduled only after this one settles, so ticks can never overlap or pile up.
      if (!stopped) handles[slot] = setTimeout(() => { void tick() }, delay)
    }
    handles[slot] = setTimeout(() => { void tick() }, initialDelayMs)
  }
  loop(0, cfg => pipe.pull(cfg), PIPE_PULL_INTERVAL_MS, 0)
  loop(1, cfg => pipe.push(cfg), PIPE_PUSH_INTERVAL_MS, 5_000)
  return () => { stopped = true; for (const h of handles) if (h !== undefined) clearTimeout(h) }
}
