import { describe, expect, it } from 'vitest'
import { buildStepLedgerExport, classifyToolText, LIVE_KEY, MAX_TURNS, StepLedger, TURNS_KEY, type StepLedgerStore, type TurnRecord } from './stepLedger'
import { checkBetweenSteps, DIRECTIVES_KEY, expireTurnDirectives, haltNotice, postDirective, type Directive } from './steering'

function memoryStore(): StepLedgerStore & { data: Map<string, string> } {
  const data = new Map<string, string>()
  return { data, getItem: key => data.get(key) ?? null, setItem: (key, value) => { data.set(key, value) } }
}
const throwingStore: StepLedgerStore = {
  getItem() { throw new Error('store exploded') },
  setItem() { throw new Error('quota exceeded') },
}
function clock(start = Date.parse('2026-12-02T00:00:00Z')) {
  let t = start
  return { now: () => new Date(t), advance: (ms: number) => { t += ms } }
}
// Assembled at runtime so no credential-shaped literal lives in source.
const FAKE_PREFIX = ['gh', 'p', '_'].join('')
const FAKE_TOKEN = FAKE_PREFIX + 'x'.repeat(30)
const owner = { role: 'owner' as const, name: 'Cristian' }
const bot = { role: 'bot' as const, name: 'supervision_bot', office: '6-monitor' }
function directive(over: Partial<Directive>): Directive {
  return { id: 'd1', turnId: 'turn-1', kind: 'halt-turn', attribution: owner, issuedAt: '2026-12-02T00:00:00Z', ...over }
}

describe('step ledger', () => {
  it('records a turn with provider, ordered steps, per-step timestamps, tools classified from text, and the outcome', () => {
    const store = memoryStore(); const c = clock()
    const ledger = new StepLedger({ store, now: c.now })
    ledger.beginTurn({ turnId: 'turn-1', provider: 'nexus-intelligence', model: 'run38', intent: { research: true } })
    ledger.stepStarted('turn-1'); c.advance(1500)
    ledger.recordStep('turn-1', { stopReason: 'deterministic-deep-research', tools: [{ name: 'deep_research', output: '[TOOL ERROR] no sources' }] })
    ledger.stepStarted('turn-1'); c.advance(800)
    ledger.recordStep('turn-1', { stopReason: 'deterministic-research-web-fallback', tools: [{ name: 'web_search', output: '✓ 6 results\nbody' }, { name: 'shell_exec', output: '[GUARDIAN BLOCKED] no' }] })
    ledger.stepStarted('turn-1'); c.advance(300)
    ledger.recordStep('turn-1', { stopReason: 'qwen-synthesis-complete' })
    // Live while running: a watcher reading storage sees the in-flight turn.
    expect((JSON.parse(store.data.get(LIVE_KEY)!) as TurnRecord[])[0].steps).toHaveLength(3)
    ledger.endTurn('turn-1', 'completed', { chars: 120, image: false, empty: false })

    expect(JSON.parse(store.data.get(LIVE_KEY)!)).toEqual([])
    const [turn] = ledger.finishedTurns()
    expect(turn).toMatchObject({ turnId: 'turn-1', provider: 'nexus-intelligence', model: 'run38', intent: { image: false, research: true }, outcome: 'completed', steering: [], reply: { chars: 120 } })
    expect(turn.steps.map(s => s.stopReason)).toEqual(['deterministic-deep-research', 'deterministic-research-web-fallback', 'qwen-synthesis-complete'])
    expect(turn.steps.map(s => s.index)).toEqual([0, 1, 2])
    expect(turn.steps.map(s => s.durationMs)).toEqual([1500, 800, 300])
    expect(turn.steps[0].startedAt).toBe('2026-12-02T00:00:00.000Z')
    expect(turn.steps[0].endedAt).toBe('2026-12-02T00:00:01.500Z')
    expect(turn.steps[1].tools).toEqual([{ name: 'web_search', outcome: 'ok', head: '✓ 6 results' }, { name: 'shell_exec', outcome: 'blocked', head: '[GUARDIAN BLOCKED] no' }])
    expect(turn.steps[0].tools[0].outcome).toBe('error')
  })

  it('classifies tool text by the established prefixes', () => {
    expect(classifyToolText('[TOOL ERROR] x')).toBe('error')
    expect(classifyToolText('  [GUARDIAN REJECTED] x')).toBe('blocked')
    expect(classifyToolText('✓ done')).toBe('ok')
  })

  it('never stores credential-shaped text from a tool output', () => {
    const store = memoryStore(); const ledger = new StepLedger({ store })
    ledger.beginTurn({ turnId: 't', provider: 'anthropic', model: 'm' })
    ledger.recordStep('t', { stopReason: 'x', tools: [{ name: 'shell_exec', output: `token ${FAKE_TOKEN}` }] })
    ledger.endTurn('t', 'completed')
    expect(store.data.get(TURNS_KEY)).not.toContain(FAKE_PREFIX)
    expect(store.data.get(TURNS_KEY)).toContain('[REDACTED]')
    expect(buildStepLedgerExport(store).ok).toBe(true)
  })

  it('export fails closed if credential-shaped text is in storage anyway', () => {
    const store = memoryStore()
    store.setItem(TURNS_KEY, JSON.stringify([{ turnId: FAKE_TOKEN }]))
    expect(buildStepLedgerExport(store)).toEqual({ ok: false, reason: 'credential' })
  })

  it('is capped and self-pruning: oldest finished turns drop first', () => {
    const store = memoryStore(); const ledger = new StepLedger({ store })
    for (let i = 0; i < MAX_TURNS + 25; i++) {
      ledger.beginTurn({ turnId: `t${i}`, provider: 'qwen', model: 'm' })
      ledger.endTurn(`t${i}`, 'completed')
    }
    const turns = ledger.finishedTurns()
    expect(turns).toHaveLength(MAX_TURNS)
    expect(turns[0].turnId).toBe('t25')
    expect(turns.at(-1)!.turnId).toBe(`t${MAX_TURNS + 24}`)
  })

  it('is failure-silent: a throwing store never throws into the turn', () => {
    const ledger = new StepLedger({ store: throwingStore })
    expect(() => {
      ledger.beginTurn({ turnId: 't', provider: 'qwen', model: 'm' })
      ledger.stepStarted('t')
      ledger.recordStep('t', { stopReason: 'nexus-tool-call', tools: [{ name: 'web_search', output: '✓' }] })
      ledger.recordSteering('t', { directiveId: 'd', kind: 'note', attribution: owner, applied: 'note-recorded', beforeStep: 1, text: 'x' })
      ledger.endTurn('t', 'completed')
    }).not.toThrow()
    expect(ledger.droppedWrites).toBeGreaterThan(0)
    expect(ledger.finishedTurns()).toEqual([])
    expect(buildStepLedgerExport(throwingStore)).toEqual({ ok: false, reason: 'unreadable' })
    // Steering over a throwing channel is a no-op, not an exception.
    expect(checkBetweenSteps({ turnId: 't', provider: 'qwen', beforeStep: 0, ledger, store: throwingStore })).toEqual({ halt: null, systemPromptAddendum: '' })
    expect(postDirective(directive({}), throwingStore)).toBe(false)
    expect(() => expireTurnDirectives('t', throwingStore)).not.toThrow()
  })

  it('records nothing for a turn that never began, and ending twice is a no-op', () => {
    const store = memoryStore(); const ledger = new StepLedger({ store })
    ledger.recordStep('ghost', { stopReason: 'x' })
    ledger.endTurn('ghost', 'completed')
    expect(ledger.finishedTurns()).toEqual([])
    ledger.beginTurn({ turnId: 't', provider: 'qwen', model: 'm' })
    ledger.endTurn('t', 'completed'); ledger.endTurn('t', 'error')
    expect(ledger.finishedTurns().map(t => t.outcome)).toEqual(['completed'])
  })

  it('exports the documented envelope', () => {
    const store = memoryStore(); const ledger = new StepLedger({ store })
    ledger.beginTurn({ turnId: 'done', provider: 'qwen', model: 'm' }); ledger.endTurn('done', 'blocked')
    ledger.beginTurn({ turnId: 'running', provider: 'qwen', model: 'm' })
    const result = buildStepLedgerExport(store, 'https://example.invalid', '2026-12-02T00:00:00Z')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.envelope).toMatchObject({ format: 'forgeclaw-step-ledger', version: 1, origin: 'https://example.invalid' })
    expect(result.envelope.live.map(t => t.turnId)).toEqual(['running'])
    expect(result.envelope.finished.map(t => t.turnId)).toEqual(['done'])
    expect(result.turnCount).toBe(2)
  })
})

describe('steering between steps', () => {
  /** A miniature of the App.tsx send loop: steer check before each step, record each step, close the turn. */
  function runLoop(ledger: StepLedger, store: StepLedgerStore, provider: string, steps: string[], betweenStep?: (iter: number) => void) {
    const prompts: string[] = []
    let halted: Directive | null = null
    ledger.beginTurn({ turnId: 'turn-1', provider, model: 'm' })
    for (let iter = 0; iter < steps.length; iter++) {
      betweenStep?.(iter)
      const steer = checkBetweenSteps({ turnId: 'turn-1', provider, beforeStep: iter, ledger, store })
      if (steer.halt) { halted = steer.halt; break }
      prompts.push('SYSTEM' + steer.systemPromptAddendum)
      ledger.stepStarted('turn-1')
      ledger.recordStep('turn-1', { stopReason: steps[iter] })
    }
    ledger.endTurn('turn-1', halted ? 'steered-halt' : 'completed')
    expireTurnDirectives('turn-1', store)
    return { prompts, halted, turn: ledger.finishedTurns().at(-1)! }
  }

  it('no directive → the turn is untouched', () => {
    const store = memoryStore(); const ledger = new StepLedger({ store })
    const { prompts, halted, turn } = runLoop(ledger, store, 'anthropic', ['a', 'b', 'c'])
    expect(prompts).toEqual(['SYSTEM', 'SYSTEM', 'SYSTEM'])
    expect(halted).toBeNull()
    expect(turn.steering).toEqual([])
    expect(turn.outcome).toBe('completed')
    expect(turn.steps).toHaveLength(3)
  })

  it('halts between steps and records the steering event with attribution', () => {
    const store = memoryStore(); const ledger = new StepLedger({ store })
    const { prompts, halted, turn } = runLoop(ledger, store, 'nexus-intelligence', ['nexus-tool-call', 'nexus-tool-call', 'nexus-synthesis-complete'], iter => {
      if (iter === 1) postDirective(directive({ id: 'halt-1', attribution: bot, text: 'stalled step' }), store)
    })
    expect(halted?.id).toBe('halt-1')
    expect(prompts).toHaveLength(1)
    expect(turn.steps).toHaveLength(1)
    expect(turn.outcome).toBe('steered-halt')
    expect(turn.steering).toEqual([expect.objectContaining({ directiveId: 'halt-1', kind: 'halt-turn', applied: 'halted', beforeStep: 1, attribution: bot })])
    expect(haltNotice(halted!)).toContain('bot office 6-monitor')
    // Consumed: nothing left in the channel.
    expect(JSON.parse(store.data.get(DIRECTIVES_KEY)!)).toEqual([])
  })

  it('delivers a note through the system prompt on providers that read it, and records it either way', () => {
    const store = memoryStore(); const ledger = new StepLedger({ store })
    postDirective(directive({ id: 'n1', kind: 'note', text: 'cite sources' }), store)
    const hosted = runLoop(ledger, store, 'anthropic', ['a', 'b'])
    expect(hosted.prompts[0]).toContain('[SUPERVISION NOTE')
    expect(hosted.prompts[0]).toContain('owner (Cristian): cite sources')
    expect(hosted.prompts[1]).toBe('SYSTEM') // consumed once
    expect(hosted.turn.steering[0]).toMatchObject({ kind: 'note', applied: 'note-delivered' })

    // Nexus/Qwen workflows never read the system prompt: recorded, not delivered, and routing is untouched.
    postDirective(directive({ id: 'n2', kind: 'note', text: 'cite sources' }), store)
    const nexus = runLoop(ledger, store, 'nexus-intelligence', ['a'])
    expect(nexus.prompts).toEqual(['SYSTEM'])
    expect(nexus.turn.steering[0]).toMatchObject({ kind: 'note', applied: 'note-recorded' })
  })

  it('ignores a foreign-turn directive and drops an expired one unapplied', () => {
    const store = memoryStore(); const c = clock(); const ledger = new StepLedger({ store, now: c.now })
    postDirective(directive({ id: 'other', turnId: 'turn-2' }), store)
    postDirective(directive({ id: 'stale', expiresAt: '2026-12-01T23:59:59Z' }), store)
    const { halted, turn } = runLoop(ledger, store, 'qwen', ['a', 'b'])
    expect(halted).toBeNull()
    expect(turn.steering).toEqual([])
    expect(turn.outcome).toBe('completed')
    const left = JSON.parse(store.data.get(DIRECTIVES_KEY)!) as Directive[]
    expect(left.map(d => d.id)).toEqual(['other'])
  })

  it('a directive for a turn that is not active does nothing', () => {
    const store = memoryStore(); const ledger = new StepLedger({ store })
    postDirective(directive({}), store)
    expect(checkBetweenSteps({ turnId: 'turn-1', provider: 'qwen', beforeStep: 0, ledger, store }).halt).toBeNull()
  })

  it('rejects directives without attribution or scope', () => {
    const store = memoryStore()
    expect(postDirective(directive({ turnId: '' }), store)).toBe(false)
    expect(postDirective(directive({ attribution: { role: 'bot', name: 'x' } }), store)).toBe(false)
    expect(postDirective({ ...directive({}), attribution: { role: 'stranger', name: 'x' } } as unknown as Directive, store)).toBe(false)
    expect(postDirective(directive({ kind: 'note' }), store)).toBe(false)
    expect(store.data.get(DIRECTIVES_KEY)).toBeUndefined()
  })
})
