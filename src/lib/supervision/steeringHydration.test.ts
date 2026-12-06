// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { importSteeringDirectives, listSteeringDirectives, takeSteeringDirective, type SteeringDirective } from './steering'
import { resetCorpusStorageForTests, restartCorpusStorageForTests, simulatePageReloadForTests } from '../storage'

/**
 * The resumed-turn failure shape, pinned end to end at the store layer.
 *
 * Live evidence (2026-12-06): a regulator directive appeared in pipe.imported yet the
 * resumed turn's steering record was empty — the directive never reached a take. The
 * steering store rides the corpus adapter (IndexedDB behind an async hydration); the
 * pipe's import in a fresh page session lands in the storage startup window, and
 * hydration used to replace the cache with the stored records, shadowing the window
 * write behind any older stored value for the steering key. These tests replay that
 * exact sequence against a real (fake) IndexedDB: session 1 leaves a stored value,
 * session 2 imports inside the window, and the resumed turn's take must see it.
 */

function directive(id: string, note: string, turnId = '*'): SteeringDirective {
  const now = Date.now()
  return {
    id, turnId, kind: 'note', note, source: 'regulator',
    createdAt: new Date(now).toISOString(), expiresAt: new Date(now + 30 * 60 * 1000).toISOString(),
  }
}

function doc(d: SteeringDirective): string {
  return JSON.stringify({ format: 'forgeclaw-steering-directives', version: 1, exportedAt: new Date().toISOString(), directives: [d] })
}

describe('steering across a page reload (the resumed-turn shape)', () => {
  beforeEach(async () => {
    await resetCorpusStorageForTests()
    localStorage.clear()
    await restartCorpusStorageForTests()
  })

  it('a directive imported in the startup window of a fresh session is visible to that session\'s turns', async () => {
    // Session 1: a directive arrives and is taken; the pending store now durably holds
    // an empty list — the stale stored value that used to shadow the next import.
    expect(importSteeringDirectives(doc(directive('steer-first', 'first note')))).toBe(1)
    expect(takeSteeringDirective('turn-one')?.id).toBe('steer-first')
    expect(listSteeringDirectives()).toEqual([])
    await new Promise(resolve => setTimeout(resolve, 10))
    // Session 2: the page reopens — a resumed turn starts in this session. The pipe
    // pulls at once, so the import lands before IndexedDB hydration completes.
    simulatePageReloadForTests()
    expect(importSteeringDirectives(doc(directive('steer-second', 'answer directly, in your own voice')))).toBe(1)
    // The turn's loop begins once storage is ready (the send path waits for exactly this).
    await restartCorpusStorageForTests()
    const taken = takeSteeringDirective('turn-resumed')
    expect(taken?.id).toBe('steer-second')
    expect(taken?.note).toBe('answer directly, in your own voice')
    // Taken once: a later iteration of the same turn does not apply it twice.
    expect(takeSteeringDirective('turn-resumed')).toBeNull()
  })

  it('a directive addressed to one turn survives another turn\'s iterations unconsumed', async () => {
    expect(importSteeringDirectives(doc(directive('steer-addressed', 'for turn A only', 'turn-a')))).toBe(1)
    expect(takeSteeringDirective('turn-b')).toBeNull()
    expect(takeSteeringDirective('turn-a')?.id).toBe('steer-addressed')
  })
})
