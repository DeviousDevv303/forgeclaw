// @vitest-environment node
/**
 * Failure-silence proof: with the storage layer itself throwing on every
 * call, the supervision modules must degrade to no-ops — a ledger or
 * steering error can never break or delay a turn.
 */
import { describe, expect, it, vi } from 'vitest'

vi.mock('../storage', () => ({
  safeGetItem: () => { throw new Error('store down') },
  safeSetItem: () => { throw new Error('store down') },
  safeRemoveItem: () => { throw new Error('store down') },
  safeJsonParse: () => { throw new Error('store down') },
}))

import {
  beginStepTurn,
  clearStepLedger,
  exportStepLedger,
  finishStepTurn,
  getStepTurn,
  listStepTurns,
  recordLedgerStep,
  recordLedgerSteering,
  recordLedgerToolOutcomes,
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

describe('failure silence — a throwing store', () => {
  it('every ledger call no-ops instead of throwing', () => {
    expect(() => beginStepTurn({ id: 'run-down', provider: 'nexus' })).not.toThrow()
    expect(beginStepTurn({ id: 'run-down-2', provider: 'nexus' })).toBeNull()
    expect(recordLedgerStep('run-down', {
      kind: 'primary', startedAt: '2026-12-01T10:00:00.000Z', endedAt: '2026-12-01T10:00:01.000Z',
      durationMs: 1000, status: 'success', toolNames: [],
    })).toBeNull()
    expect(() => recordLedgerToolOutcomes('run-down', 0, [{ name: 'web_search', outcome: 'success' }])).not.toThrow()
    expect(() => recordLedgerSteering('run-down', { directiveId: 's', kind: 'halt', source: 'owner', appliedAtStep: 0 })).not.toThrow()
    expect(() => finishStepTurn('run-down', 'completed')).not.toThrow()
    expect(() => getStepTurn('run-down')).not.toThrow()
    expect(listStepTurns()).toEqual([])
    expect(exportStepLedger().turnCount).toBe(0)
    expect(() => clearStepLedger()).not.toThrow()
  })

  it('every steering call reads as "no directive" instead of throwing', () => {
    expect(postSteeringDirective({ turnId: 'run-down', kind: 'halt', source: 'owner' })).toBeNull()
    expect(peekSteeringDirective('run-down')).toBeNull()
    expect(takeSteeringDirective('run-down')).toBeNull()
    expect(listSteeringDirectives()).toEqual([])
    expect(clearSteeringDirectives()).toBe(0)
    expect(importSteeringDirectives('{}')).toBe(0)
    expect(exportSteeringDirectives().directives).toEqual([])
  })
})
