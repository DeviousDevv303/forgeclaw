// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest'
import {
  MAX_STEP_TURNS,
  beginStepTurn,
  classifyToolOutput,
  clearStepLedger,
  exportStepLedger,
  finishStepTurn,
  getStepTurn,
  listStepTurns,
  recordLedgerStep,
  recordLedgerSteering,
  recordLedgerToolOutcomes,
  resetStepLedgerForTests,
  type LedgerStep,
} from './stepLedger'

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

function stepInput(overrides: Partial<Omit<LedgerStep, 'index'>> = {}): Omit<LedgerStep, 'index'> {
  return {
    kind: 'primary',
    startedAt: '2026-12-01T10:00:00.000Z',
    endedAt: '2026-12-01T10:00:01.500Z',
    durationMs: 1500,
    status: 'success',
    stopReason: 'nexus-tool-call',
    provider: 'nexus',
    model: 'nexus-run38',
    toolNames: ['web_search'],
    ...overrides,
  }
}

beforeEach(() => {
  storage.clear()
  resetStepLedgerForTests()
  clearStepLedger()
})

describe('step ledger — record shape', () => {
  it('records a turn with ordered steps, tool outcomes, and its final outcome', () => {
    const turn = beginStepTurn({ id: 'run-1', provider: 'nexus', model: 'nexus-run38', startedAt: '2026-12-01T10:00:00.000Z' })
    expect(turn).not.toBeNull()
    expect(turn?.steps).toEqual([])

    const first = recordLedgerStep('run-1', stepInput())
    expect(first?.index).toBe(0)
    const second = recordLedgerStep('run-1', stepInput({
      kind: 'retry-on-screen',
      stopReason: undefined,
      status: 'error',
      toolNames: [],
      error: 'Failed to fetch',
    }))
    expect(second?.index).toBe(1)

    recordLedgerToolOutcomes('run-1', 0, [
      { name: 'web_search', outcome: 'success' },
      { name: 'github_read_file', outcome: 'blocked' },
    ])
    finishStepTurn('run-1', 'completed')

    const stored = getStepTurn('run-1')
    expect(stored?.provider).toBe('nexus')
    expect(stored?.outcome).toBe('completed')
    expect(stored?.endedAt).toBeTruthy()
    expect(stored?.steps).toHaveLength(2)
    expect(stored?.steps[0]).toMatchObject({ kind: 'primary', stopReason: 'nexus-tool-call', toolNames: ['web_search'] })
    expect(stored?.steps[0].tools).toEqual([
      { name: 'web_search', outcome: 'success' },
      { name: 'github_read_file', outcome: 'blocked' },
    ])
    expect(stored?.steps[1]).toMatchObject({ kind: 'retry-on-screen', status: 'error', error: 'Failed to fetch' })
  })

  it('records a retry-segment step (the truncated-call repair) in order', () => {
    beginStepTurn({ id: 'run-retry-segment', provider: 'nexus-intelligence', model: 'nexus-run38' })
    recordLedgerStep('run-retry-segment', stepInput({ stopReason: 'deterministic-nexus-segment-retry', toolNames: ['nexus_reason'] , kind: 'retry-segment' }))
    recordLedgerStep('run-retry-segment', stepInput({ stopReason: 'nexus-tool-call', toolNames: ['write_file'] }))
    finishStepTurn('run-retry-segment', 'completed')
    const stored = getStepTurn('run-retry-segment')
    expect(stored?.steps.map(s => s.kind)).toEqual(['retry-segment', 'primary'])
    expect(stored?.steps[0]).toMatchObject({ stopReason: 'deterministic-nexus-segment-retry', toolNames: ['nexus_reason'] })
  })

  it('persists across the in-memory cache: a fresh read comes from storage', () => {
    beginStepTurn({ id: 'run-persist', provider: 'qwen' })
    recordLedgerStep('run-persist', stepInput())
    finishStepTurn('run-persist', 'error')
    resetStepLedgerForTests()
    const stored = getStepTurn('run-persist')
    expect(stored?.outcome).toBe('error')
    expect(stored?.steps).toHaveLength(1)
  })

  it('keeps the first outcome when finish is called twice', () => {
    beginStepTurn({ id: 'run-once', provider: 'nexus' })
    finishStepTurn('run-once', 'blocked')
    finishStepTurn('run-once', 'completed')
    expect(getStepTurn('run-once')?.outcome).toBe('blocked')
  })

  it('records steering events on the turn with attribution', () => {
    beginStepTurn({ id: 'run-steer', provider: 'nexus' })
    recordLedgerSteering('run-steer', {
      directiveId: 'steer-1', kind: 'note', source: 'bot:monitor', note: 'Search the web before answering.', appliedAtStep: 2, at: '2026-12-01T10:01:00.000Z',
    })
    const turn = getStepTurn('run-steer')
    expect(turn?.steering).toEqual([{
      directiveId: 'steer-1', kind: 'note', source: 'bot:monitor', note: 'Search the web before answering.', appliedAtStep: 2, at: '2026-12-01T10:01:00.000Z',
    }])
  })

  it('carries appliedAtLedgerStep when recorded, and its absence marks a pre-fix record', () => {
    beginStepTurn({ id: 'run-steer-idx', provider: 'nexus' })
    recordLedgerSteering('run-steer-idx', {
      directiveId: 'steer-2', kind: 'note', source: 'regulator', note: 'Cite two sources.', appliedAtStep: 1, appliedAtLedgerStep: 3, at: '2026-12-01T10:02:00.000Z',
    })
    recordLedgerSteering('run-steer-idx', {
      directiveId: 'steer-3', kind: 'halt', source: 'owner', appliedAtStep: 2, at: '2026-12-01T10:03:00.000Z',
    })
    const turn = getStepTurn('run-steer-idx')
    expect(turn?.steering[0]).toMatchObject({ directiveId: 'steer-2', appliedAtStep: 1, appliedAtLedgerStep: 3 })
    expect(turn?.steering[1]).toMatchObject({ directiveId: 'steer-3', appliedAtStep: 2 })
    expect(turn?.steering[1]).not.toHaveProperty('appliedAtLedgerStep')
  })

  it('ignores records for turns that were never begun', () => {
    expect(recordLedgerStep('nope', stepInput())).toBeNull()
    recordLedgerToolOutcomes('nope', 0, [])
    recordLedgerSteering('nope', { directiveId: 'x', kind: 'halt', source: 'owner', appliedAtStep: 0 })
    finishStepTurn('nope', 'completed')
    expect(getStepTurn('nope')).toBeNull()
    expect(listStepTurns()).toEqual([])
  })
})

describe('step ledger — pruning cap', () => {
  it('prunes the oldest finished turns past the cap', () => {
    for (let i = 0; i < MAX_STEP_TURNS + 5; i++) {
      beginStepTurn({ id: `run-${i}`, provider: 'nexus' })
      finishStepTurn(`run-${i}`, 'completed')
    }
    const turns = listStepTurns()
    expect(turns).toHaveLength(MAX_STEP_TURNS)
    expect(getStepTurn('run-0')).toBeNull()
    expect(getStepTurn(`run-${MAX_STEP_TURNS + 4}`)).not.toBeNull()
  })

  it('never prunes a turn that is still open', () => {
    beginStepTurn({ id: 'run-open', provider: 'nexus' })
    for (let i = 0; i < MAX_STEP_TURNS + 5; i++) {
      beginStepTurn({ id: `run-x${i}`, provider: 'nexus' })
      finishStepTurn(`run-x${i}`, 'completed')
    }
    expect(getStepTurn('run-open')).not.toBeNull()
    expect(listStepTurns()).toHaveLength(MAX_STEP_TURNS)
  })
})

describe('step ledger — export surface', () => {
  it('exports the documented envelope, chronological', () => {
    beginStepTurn({ id: 'run-a', provider: 'nexus' })
    recordLedgerStep('run-a', stepInput())
    finishStepTurn('run-a', 'completed')
    beginStepTurn({ id: 'run-b', provider: 'qwen' })
    finishStepTurn('run-b', 'steered-halt')

    const out = exportStepLedger()
    expect(out.format).toBe('forgeclaw-step-ledger')
    expect(out.version).toBe(1)
    expect(out.turnCount).toBe(2)
    expect(out.turns.map(t => t.id)).toEqual(['run-a', 'run-b'])
    expect(out.turns[1].outcome).toBe('steered-halt')
    expect(() => JSON.stringify(out)).not.toThrow()
  })
})

describe('classifyToolOutput — the directive text rule', () => {
  it('classifies guardian prefixes as blocked, tool errors as failure, the rest as success', () => {
    expect(classifyToolOutput('[GUARDIAN BLOCKED] Detected repeated tool call loop.')).toBe('blocked')
    expect(classifyToolOutput('[GUARDIAN REJECTED] co-sign required')).toBe('blocked')
    expect(classifyToolOutput('[TOOL ERROR] path is required')).toBe('failure')
    expect(classifyToolOutput('  [TOOL ERROR] network down')).toBe('failure')
    expect(classifyToolOutput('✓ Workflow completed. Run: https://example.invalid/run/1')).toBe('success')
    expect(classifyToolOutput('File contents here…')).toBe('success')
    expect(classifyToolOutput('')).toBe('success')
  })
})
