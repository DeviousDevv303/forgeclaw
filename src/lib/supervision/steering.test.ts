// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest'
import {
  beginStepTurn,
  clearStepLedger,
  getStepTurn,
  recordLedgerSteering,
  recordLedgerStep,
  resetStepLedgerForTests,
  type LedgerStep,
} from './stepLedger'
import {
  clearSteeringDirectives,
  exportSteeringDirectives,
  importSteeringDirectives,
  listSteeringDirectives,
  peekSteeringDirective,
  postSteeringDirective,
  takeSteeringDirective,
} from './steering'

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

const T0 = Date.parse('2026-12-01T10:00:00.000Z')

beforeEach(() => {
  storage.clear()
  resetStepLedgerForTests()
  clearStepLedger()
  clearSteeringDirectives()
})

describe('steering channel — between-steps semantics', () => {
  it('no directive: the check is a no-op and the turn is untouched', () => {
    beginStepTurn({ id: 'run-calm', provider: 'nexus' })
    expect(takeSteeringDirective('run-calm', T0)).toBeNull()
    expect(peekSteeringDirective('run-calm', T0)).toBeNull()
    expect(getStepTurn('run-calm')?.steering).toEqual([])
  })

  it('a halt directive is taken once and its application is recorded as a steering event', () => {
    beginStepTurn({ id: 'run-halt', provider: 'nexus' })
    recordLedgerStep('run-halt', {
      kind: 'primary', startedAt: '2026-12-01T10:00:00.000Z', endedAt: '2026-12-01T10:00:01.000Z',
      durationMs: 1000, status: 'success', stopReason: 'nexus-tool-call', toolNames: ['web_search'],
    } satisfies Omit<LedgerStep, 'index'>)
    const posted = postSteeringDirective({ turnId: 'run-halt', kind: 'halt', source: 'owner' })
    expect(posted).not.toBeNull()

    // The send loop's between-steps check, composed exactly as App.tsx runs it.
    const taken = takeSteeringDirective('run-halt', T0)
    expect(taken?.id).toBe(posted?.id)
    if (taken) {
      recordLedgerSteering('run-halt', {
        directiveId: taken.id, kind: taken.kind, source: taken.source, appliedAtStep: 1,
      })
    }
    expect(getStepTurn('run-halt')?.steering).toHaveLength(1)
    expect(getStepTurn('run-halt')?.steering[0]).toMatchObject({ kind: 'halt', source: 'owner', appliedAtStep: 1 })
    // Taken once: a second check finds nothing.
    expect(takeSteeringDirective('run-halt', T0)).toBeNull()
  })

  it('a note directive carries its text and attribution, FIFO', () => {
    postSteeringDirective({ turnId: 'run-note', kind: 'note', note: 'Search the web first.', source: 'regulator' })
    postSteeringDirective({ turnId: 'run-note', kind: 'note', note: 'Then answer in text.', source: 'bot', office: 'monitor' })
    const first = takeSteeringDirective('run-note', T0)
    expect(first).toMatchObject({ kind: 'note', note: 'Search the web first.', source: 'regulator' })
    const second = takeSteeringDirective('run-note', T0)
    expect(second).toMatchObject({ kind: 'note', note: 'Then answer in text.', source: 'bot', office: 'monitor' })
    expect(takeSteeringDirective('run-note', T0)).toBeNull()
  })

  it('a directive for a different turn is ignored, and a wildcard reaches the active turn', () => {
    postSteeringDirective({ turnId: 'run-other', kind: 'halt', source: 'owner' })
    expect(takeSteeringDirective('run-mine', T0)).toBeNull()
    expect(listSteeringDirectives(T0)).toHaveLength(1)
    postSteeringDirective({ turnId: '*', kind: 'halt', source: 'owner' })
    expect(takeSteeringDirective('run-mine', T0)?.turnId).toBe('*')
    // The foreign directive is still pending for its own turn.
    expect(takeSteeringDirective('run-other', T0)?.turnId).toBe('run-other')
  })

  it('an expired directive is ignored and pruned', () => {
    const posted = postSteeringDirective({ turnId: 'run-late', kind: 'halt', source: 'owner', ttlMs: 1000 })
    expect(posted).not.toBeNull()
    const afterExpiry = Date.parse(posted!.expiresAt) + 5000
    expect(takeSteeringDirective('run-late', afterExpiry)).toBeNull()
    expect(listSteeringDirectives(afterExpiry)).toEqual([])
  })

  it('a note directive without a note is refused at posting', () => {
    expect(postSteeringDirective({ turnId: 'run-x', kind: 'note', source: 'owner' })).toBeNull()
    expect(postSteeringDirective({ turnId: 'run-x', kind: 'note', note: '  ', source: 'owner' })).toBeNull()
    expect(listSteeringDirectives(T0)).toEqual([])
  })

  it('clearing a turn drops only its directives; leftovers expire with the turn', () => {
    postSteeringDirective({ turnId: 'run-a', kind: 'halt', source: 'owner' })
    postSteeringDirective({ turnId: 'run-b', kind: 'halt', source: 'owner' })
    expect(clearSteeringDirectives('run-a')).toBe(1)
    expect(listSteeringDirectives(T0).map(d => d.turnId)).toEqual(['run-b'])
  })
})

describe('steering channel — mesh surface', () => {
  it('exports and re-imports the documented envelope without duplicating ids', () => {
    postSteeringDirective({ turnId: 'run-z', kind: 'note', note: 'Extend the search.', source: 'bot', office: 'monitor' })
    const out = exportSteeringDirectives(T0)
    expect(out.format).toBe('forgeclaw-steering-directives')
    expect(out.directives).toHaveLength(1)

    clearSteeringDirectives()
    expect(importSteeringDirectives(JSON.stringify(out), T0)).toBe(1)
    expect(importSteeringDirectives(JSON.stringify(out), T0)).toBe(0)
    expect(takeSteeringDirective('run-z', T0)?.note).toBe('Extend the search.')
  })

  it('import refuses malformed documents and expired directives', () => {
    expect(importSteeringDirectives('{not json', T0)).toBe(0)
    expect(importSteeringDirectives(JSON.stringify({ directives: [{ id: 'x' }] }), T0)).toBe(0)
    const expired = {
      format: 'forgeclaw-steering-directives', version: 1, exportedAt: new Date(T0).toISOString(),
      directives: [{
        id: 'steer-old', turnId: 'run-z', kind: 'halt', source: 'owner',
        createdAt: new Date(T0 - 60_000).toISOString(), expiresAt: new Date(T0 - 1000).toISOString(),
      }],
    }
    expect(importSteeringDirectives(JSON.stringify(expired), T0)).toBe(0)
    expect(listSteeringDirectives(T0)).toEqual([])
  })
})
