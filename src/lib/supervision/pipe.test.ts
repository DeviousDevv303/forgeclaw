// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { beginStepTurn, clearStepLedger, finishStepTurn, recordLedgerSteering, recordLedgerStep, resetStepLedgerForTests } from './stepLedger'
import { clearSteeringDirectives, listSteeringDirectives, takeSteeringDirective, type SteeringDirective } from './steering'
import {
  carryDirectiveDocument, PIPE_DIRECTIVES_PATH, PIPE_LEDGER_PATH, PIPE_PULL_INTERVAL_MS, PIPE_RECEIPTS_KEY,
  readPipeReceipts, screenDirectiveDocument, startSupervisionPipe, SupervisionPipe, type PipeLedgerDocument,
} from './pipe'

class MemoryStorage implements Storage {
  private values = new Map<string, string>()
  get length() { return this.values.size }
  clear() { this.values.clear() }
  getItem(key: string) { return this.values.get(key) ?? null }
  key(index: number) { return Array.from(this.values.keys())[index] ?? null }
  removeItem(key: string) { this.values.delete(key) }
  setItem(key: string, value: string) { this.values.set(key, value) }
}
const storage = new MemoryStorage()
Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true })

const T0 = Date.parse('2026-12-02T10:00:00.000Z')
const iso = (ms: number) => new Date(ms).toISOString()

function directive(over: Omit<Partial<SteeringDirective>, 'source'> & { source?: unknown } & Record<string, unknown> = {}): Record<string, unknown> {
  return { id: 'd-1', turnId: 'run-1', kind: 'note', note: 'search the web first', source: 'owner', createdAt: iso(T0), expiresAt: iso(T0 + 600_000), ...over }
}
function envelope(directives: unknown[]): string {
  return JSON.stringify({ format: 'forgeclaw-steering-directives', version: 1, exportedAt: iso(T0), directives })
}

/** A minimal GitHub: /user, /repos/:o/:r, and the Contents API with ETags and blob shas. */
class FakeGitHub {
  files = new Map<string, { text: string; sha: string }>()
  isPrivate = true
  repoExists = true
  calls: Array<{ method: string; url: string }> = []
  puts = 0
  down = false
  private n = 0
  setFile(path: string, text: string) { this.files.set(path, { text, sha: `sha-${++this.n}` }) }
  read(path: string) { const f = this.files.get(path); return f ? f.text : null }
  request = async (url: string, init: RequestInit = {}): Promise<Response> => {
    const method = (init.method || 'GET').toUpperCase()
    this.calls.push({ method, url })
    if (this.down) throw new TypeError('Failed to fetch')
    const path = url.replace('https://api.github.com', '').split('?')[0]
    const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
      new Response(status === 304 ? null : JSON.stringify(body), { status, headers })
    if (path === '/user') return json(200, { login: 'owner' })
    if (path === '/user/repos' && method === 'POST') { this.repoExists = true; return json(201, { full_name: 'owner/forgeclaw-supervision', html_url: '', default_branch: 'main' }) }
    if (path === '/repos/owner/forgeclaw-supervision') {
      return this.repoExists ? json(200, { full_name: 'owner/forgeclaw-supervision', private: this.isPrivate, default_branch: 'main' }) : json(404, { message: 'Not Found' })
    }
    const m = path.match(/^\/repos\/owner\/forgeclaw-supervision\/contents\/(.+)$/)
    if (m) {
      const file = this.files.get(m[1])
      if (method === 'GET') {
        if (!file) return json(404, { message: 'Not Found' })
        const etag = `"${file.sha}"`
        if ((init.headers as Record<string, string> | undefined)?.['If-None-Match'] === etag) return json(304, null)
        return json(200, { sha: file.sha, encoding: 'base64', content: Buffer.from(file.text, 'utf8').toString('base64') }, { etag })
      }
      if (method === 'PUT') {
        this.puts++
        const body = JSON.parse(String(init.body)) as { content: string; sha?: string }
        if (file && body.sha !== file.sha) return json(409, { message: 'sha mismatch' })
        if (!file && body.sha) return json(422, { message: 'sha for missing file' })
        this.setFile(m[1], Buffer.from(body.content, 'base64').toString('utf8'))
        return json(201, { content: { sha: this.files.get(m[1])!.sha }, commit: { sha: 'c' } })
      }
    }
    return json(404, { message: `unhandled ${method} ${path}` })
  }
}

const cfg = { token: 'test-token', repoName: 'forgeclaw-supervision' }
let gh: FakeGitHub
const createRepoStub = vi.fn(async () => ({ owner: 'owner', repo: 'forgeclaw-supervision', url: '', defaultBranch: 'main' }))

beforeEach(() => {
  storage.clear()
  resetStepLedgerForTests()
  clearStepLedger()
  clearSteeringDirectives()
  gh = new FakeGitHub()
  createRepoStub.mockClear()
})
afterEach(() => { vi.useRealTimers() })

describe('pipe — directives in', () => {
  it('imports an owner/regulator directive in the importSteeringDirectives format, and the turn can take it', async () => {
    gh.setFile(PIPE_DIRECTIVES_PATH, envelope([directive(), directive({ id: 'd-2', kind: 'halt', note: undefined, source: 'regulator' })]))
    const pipe = new SupervisionPipe(gh.request, createRepoStub)
    expect(await pipe.pull(cfg, T0)).toBe(true)
    expect(listSteeringDirectives(T0).map(d => d.id)).toEqual(['d-1', 'd-2'])
    expect(takeSteeringDirective('run-1', T0)).toMatchObject({ id: 'd-1', kind: 'note', source: 'owner', note: 'search the web first' })
    expect(readPipeReceipts().imported.map(r => [r.id, r.source])).toEqual([['d-1', 'owner'], ['d-2', 'regulator']])
    expect(pipe.status).toMatchObject({ state: 'up', repoFullName: 'owner/forgeclaw-supervision', imported: 2, refused: 0 })
  })

  it('an unchanged file costs a conditional request (ETag) and imports nothing', async () => {
    gh.setFile(PIPE_DIRECTIVES_PATH, envelope([directive()]))
    const pipe = new SupervisionPipe(gh.request, createRepoStub)
    await pipe.pull(cfg, T0)
    const before = gh.calls.length
    await pipe.pull(cfg, T0 + 1000)
    expect(gh.calls.length - before).toBe(1)
    expect(listSteeringDirectives(T0)).toHaveLength(1)
  })

  it('a missing directives file is "nothing to carry", not a failure', async () => {
    const pipe = new SupervisionPipe(gh.request, createRepoStub)
    expect(await pipe.pull(cfg, T0)).toBe(true)
    expect(listSteeringDirectives(T0)).toEqual([])
  })

  it('refuses unattributed and foreign-attributed directives, and the refusal travels out in the export', async () => {
    gh.setFile(PIPE_DIRECTIVES_PATH, envelope([
      directive({ id: 'bot-1', source: 'bot', office: 'monitor' }),
      directive({ id: 'anon-1', source: undefined }),
      directive({ id: 'who-1', source: 'muse-impostor' }),
      directive({ id: 'ok-1' }),
    ]))
    const pipe = new SupervisionPipe(gh.request, createRepoStub)
    await pipe.pull(cfg, T0)
    expect(listSteeringDirectives(T0).map(d => d.id)).toEqual(['ok-1'])
    expect(readPipeReceipts().refused.map(r => [r.id, r.reason])).toEqual([
      ['bot-1', 'foreign-attribution'], ['anon-1', 'unattributed'], ['who-1', 'foreign-attribution'],
    ])
    expect(await pipe.push(cfg, T0)).toBe(true)
    const out = JSON.parse(gh.read(PIPE_LEDGER_PATH)!) as PipeLedgerDocument
    expect(out.pipe.refused.map(r => r.id)).toEqual(['bot-1', 'anon-1', 'who-1'])
    expect(out.pipe.imported.map(r => r.id)).toEqual(['ok-1'])
    // Recorded once: pulling the same file again (fresh ETag state) adds no duplicate refusals.
    await new SupervisionPipe(gh.request, createRepoStub).pull(cfg, T0 + 1000)
    expect(readPipeReceipts().refused).toHaveLength(3)
  })

  it('refuses a document that is not a steering-directive document, without importing anything', () => {
    expect(carryDirectiveDocument(JSON.stringify({ format: 'forgeclaw-step-ledger', version: 1, directives: [directive()] }), T0)).toEqual({ imported: 0, refused: 1 })
    expect(carryDirectiveDocument('{not json', T0 + 15_000)).toEqual({ imported: 0, refused: 1 })
    expect(listSteeringDirectives(T0)).toEqual([])
    expect(readPipeReceipts().refused.map(r => r.reason)).toEqual(['not-a-directive-document', 'not-a-directive-document'])
  })

  it('never resurrects a directive: taken, cleared with its turn, or expired', async () => {
    gh.setFile(PIPE_DIRECTIVES_PATH, envelope([directive(), directive({ id: 'old', expiresAt: iso(T0 - 1) })]))
    await new SupervisionPipe(gh.request, createRepoStub).pull(cfg, T0)
    expect(takeSteeringDirective('run-1', T0)?.id).toBe('d-1')
    clearSteeringDirectives('run-1')
    // A fresh pipe (no ETag memory, e.g. after a reload) re-reads the same file: nothing comes back.
    await new SupervisionPipe(gh.request, createRepoStub).pull(cfg, T0 + 1000)
    expect(listSteeringDirectives(T0 + 1000)).toEqual([])
    expect(readPipeReceipts().imported.map(r => r.id)).toEqual(['d-1'])
  })

  it('screening is pure and accepts the bare-array form importSteeringDirectives also takes', () => {
    const r = screenDirectiveDocument(JSON.stringify([directive()]), new Set(), T0)
    expect(r.accepted.map(d => d.id)).toEqual(['d-1'])
    expect(screenDirectiveDocument(JSON.stringify([directive()]), new Set(['d-1']), T0)).toMatchObject({ accepted: [], skipped: 1 })
    expect(screenDirectiveDocument(JSON.stringify([directive({ kind: 'note', note: '  ' })]), new Set(), T0).refused[0].reason).toBe('malformed')
  })
})

describe('pipe — ledger out', () => {
  function recordTurn(id: string) {
    beginStepTurn({ id, provider: 'nexus-intelligence', model: 'run38' })
    recordLedgerStep(id, { kind: 'primary', startedAt: iso(T0), endedAt: iso(T0 + 1000), durationMs: 1000, status: 'success', stopReason: 'nexus-tool-call', toolNames: ['web_search'] })
  }

  it('pushes exportStepLedger() unchanged plus pipe receipts, and skips the write when nothing changed', async () => {
    recordTurn('run-1')
    const pipe = new SupervisionPipe(gh.request, createRepoStub)
    expect(await pipe.push(cfg, T0)).toBe(true)
    const out = JSON.parse(gh.read(PIPE_LEDGER_PATH)!) as PipeLedgerDocument
    expect(out).toMatchObject({ format: 'forgeclaw-step-ledger', version: 1, turnCount: 1, pipe: { imported: [], refused: [], truncatedTurns: 0 } })
    expect(out.turns[0]).toMatchObject({ id: 'run-1', provider: 'nexus-intelligence', steps: [{ stopReason: 'nexus-tool-call' }] })
    expect(gh.puts).toBe(1)
    await pipe.push(cfg, T0 + 30_000)
    expect(gh.puts).toBe(1)
    finishStepTurn('run-1', 'completed')
    await pipe.push(cfg, T0 + 60_000)
    expect(gh.puts).toBe(2)
    expect((JSON.parse(gh.read(PIPE_LEDGER_PATH)!) as PipeLedgerDocument).turns[0].outcome).toBe('completed')
  })

  it('recovers from a stale sha (the mesh touched the file) with one read and one retry', async () => {
    recordTurn('run-1')
    gh.setFile(PIPE_LEDGER_PATH, '{}')
    const pipe = new SupervisionPipe(gh.request, createRepoStub)
    expect(await pipe.push(cfg, T0)).toBe(true)
    expect((JSON.parse(gh.read(PIPE_LEDGER_PATH)!) as PipeLedgerDocument).turnCount).toBe(1)
  })

  it('creates the private repository on first push when it does not exist', async () => {
    gh.repoExists = false
    recordTurn('run-1')
    createRepoStub.mockImplementationOnce(async () => { gh.repoExists = true; return { owner: 'owner', repo: 'forgeclaw-supervision', url: '', defaultBranch: 'main' } })
    expect(await new SupervisionPipe(gh.request, createRepoStub).push(cfg, T0)).toBe(true)
    expect(createRepoStub).toHaveBeenCalledWith(gh.request, expect.objectContaining({ name: 'forgeclaw-supervision', private: true }))
  })

  it('end to end: a note posted through the pipe is consumed by a turn and the steering event comes back out', async () => {
    const mesh = gh // the mesh writes and reads the same two files
    beginStepTurn({ id: 'run-live', provider: 'nexus-intelligence' })
    mesh.setFile(PIPE_DIRECTIVES_PATH, envelope([directive({ id: 'note-live', turnId: 'run-live', source: 'regulator', note: 'cite at least two sources' })]))
    const pipe = new SupervisionPipe(gh.request, createRepoStub)
    await pipe.pull(cfg, T0)
    // What the App.tsx send loop does between steps (App.tsx: takeSteeringDirective → recordLedgerSteering).
    const taken = takeSteeringDirective('run-live', T0)!
    recordLedgerSteering('run-live', { directiveId: taken.id, kind: taken.kind, source: taken.source, note: taken.note, appliedAtStep: 1 })
    finishStepTurn('run-live', 'completed')
    await pipe.push(cfg, T0)
    const readBack = JSON.parse(mesh.read(PIPE_LEDGER_PATH)!) as PipeLedgerDocument
    expect(readBack.turns.find(t => t.id === 'run-live')?.steering).toEqual([expect.objectContaining({ directiveId: 'note-live', kind: 'note', source: 'regulator', note: 'cite at least two sources', appliedAtStep: 1 })])
    expect(readBack.pipe.imported.map(r => r.id)).toEqual(['note-live'])
  })
})

describe('pipe down is silent', () => {
  it('a network failure resolves false in both directions, throws nothing, and leaves turns untouched', async () => {
    gh.down = true
    recordTurn()
    const pipe = new SupervisionPipe(gh.request, createRepoStub)
    await expect(pipe.pull(cfg, T0)).resolves.toBe(false)
    await expect(pipe.push(cfg, T0)).resolves.toBe(false)
    expect(pipe.status).toMatchObject({ state: 'down' })
    expect(listSteeringDirectives(T0)).toEqual([])
    expect(recordLedgerStep('run-x', { kind: 'primary', startedAt: iso(T0), endedAt: iso(T0), durationMs: 0, status: 'success', toolNames: [] })).not.toBeNull()
    function recordTurn() { beginStepTurn({ id: 'run-x', provider: 'qwen' }) }
  })

  it('no token: down with zero network calls', async () => {
    const pipe = new SupervisionPipe(gh.request, createRepoStub)
    expect(await pipe.pull({ token: '', repoName: 'forgeclaw-supervision' }, T0)).toBe(false)
    expect(await pipe.push({ token: '  ', repoName: 'forgeclaw-supervision' }, T0)).toBe(false)
    expect(gh.calls).toEqual([])
  })

  it('a repository that is not private carries nothing in and writes nothing out', async () => {
    gh.isPrivate = false
    gh.setFile(PIPE_DIRECTIVES_PATH, envelope([directive()]))
    beginStepTurn({ id: 'run-1', provider: 'qwen' })
    const pipe = new SupervisionPipe(gh.request, createRepoStub)
    expect(await pipe.pull(cfg, T0)).toBe(false)
    expect(await pipe.push(cfg, T0)).toBe(false)
    expect(listSteeringDirectives(T0)).toEqual([])
    expect(gh.puts).toBe(0)
    expect(pipe.status).toMatchObject({ state: 'down', reason: expect.stringContaining('not private') })
  })

  it('a corrupt receipts store does not break carrying', () => {
    storage.setItem(PIPE_RECEIPTS_KEY, '{broken')
    expect(carryDirectiveDocument(envelope([directive()]), T0).imported).toBe(1)
  })

  it('the scheduler backs off while down, recovers, does nothing when off, and stops cleanly', async () => {
    vi.useFakeTimers()
    gh.down = true
    let config: { token: string; repoName: string } | null = cfg
    const statuses: string[] = []
    const stop = startSupervisionPipe({ getConfig: () => config, request: gh.request, onStatus: s => statuses.push(s.state), pipe: new SupervisionPipe(gh.request, createRepoStub) })
    await vi.advanceTimersByTimeAsync(0)
    const afterFirst = gh.calls.length
    expect(afterFirst).toBeGreaterThan(0)
    // Backed off: the next pull is not at the base interval.
    await vi.advanceTimersByTimeAsync(PIPE_PULL_INTERVAL_MS + 1)
    const pullsAt1x = gh.calls.filter(c => c.url.includes('directives')).length
    gh.down = false
    await vi.advanceTimersByTimeAsync(10 * PIPE_PULL_INTERVAL_MS)
    expect(statuses).toContain('down')
    expect(statuses.at(-1)).toBe('up')
    expect(gh.calls.filter(c => c.url.includes('directives')).length).toBeGreaterThan(pullsAt1x)
    config = null
    const beforeOff = gh.calls.length
    await vi.advanceTimersByTimeAsync(10 * PIPE_PULL_INTERVAL_MS)
    expect(gh.calls.length).toBe(beforeOff)
    expect(statuses.at(-1)).toBe('off')
    stop()
    config = cfg
    await vi.advanceTimersByTimeAsync(10 * PIPE_PULL_INTERVAL_MS)
    expect(gh.calls.length).toBe(beforeOff)
  })
})
