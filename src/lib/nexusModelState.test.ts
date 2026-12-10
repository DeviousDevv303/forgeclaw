// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
// The NEXUS tab's model facts are checked against the repository itself, so the tab cannot keep describing a checkpoint the
// app no longer serves, or grades the record does not hold.
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { nexusProvider } from './ai/providers/nexusProvider'
import { NEXUS_MODEL_STATE as M, pct } from './nexusModelState'
import { NEXUS_SEAT, nexusCheckpointFor, type NexusSeat } from './ai/nexusSeat'

const root = join(__dirname, '../..')

describe('the model the NEXUS tab describes is the model the app serves', () => {
  it('the checkpoint hash equals the sha256 of the served runtime parts', () => {
    const dir = join(root, '.github/nexus-runtime')
    const parts = readdirSync(dir).filter(f => f.startsWith('model.pt.b64.part-')).sort()
    expect(parts.length).toBeGreaterThan(0)
    const bytes = Buffer.from(parts.map(f => readFileSync(join(dir, f), 'utf8')).join('').replace(/\s+/g, ''), 'base64')
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(M.sha256)
  })

  it('size, window, id and label match the provider definition', () => {
    const model = nexusProvider.models[0]
    expect(model.id).toBe(M.id)
    expect(model.label).toBe(M.label)
    expect(model.note).toContain(`${M.parameters} params`)
    expect(model.note).toContain(`${M.contextTokens}-token window`)
    expect(model.contextK).toBe(M.contextTokens / 1000)
    expect(M.label).toContain(`Run ${M.run}`)
  })

  it('the manifest names the checkpoint the parts reassemble to', () => {
    const dir = join(root, '.github/nexus-runtime')
    const seat = JSON.parse(readFileSync(join(dir, 'seat.json'), 'utf8')) as { model: string; run: number; bytes: number }
    const parts = readdirSync(dir).filter(f => f.startsWith('model.pt.b64.part-')).sort()
    const bytes = Buffer.from(parts.map(f => readFileSync(join(dir, f), 'utf8')).join('').replace(/\s+/g, ''), 'base64')
    expect(bytes.length).toBe(seat.bytes)
    expect(seat.model).toBe(`nexus-run${seat.run}`)
    expect(M.id).toBe(seat.model)
  })

  // An automatic seat (seat_publish.py) carries seat_check.py's decision; the build refuses one that does not meet the seat
  // rule the owner set in bots.json (gain of at least min_gain items on the seat suite, fabrication at most max_fabrication).
  // Per-subject seats (owner ruling 2026-12-09, amendment 2026-12-10): the default moves only on a whole-set win over the
  // previous default; every subject won must clear min_gain over its holder.
  const cfg = JSON.parse(readFileSync(join(root, 'nexus-llm/curriculum/bots.json'), 'utf8')) as { seat: { seat_set: string; min_gain: number; max_fabrication: number } }
  const meetsRule = (check: NonNullable<NexusSeat['seat_check']>) => {
    expect(check.verdict).toBe('SEAT')
    expect(check.suite).toBe(cfg.seat.seat_set)
    expect(check.gain).toBe(check.candidate_pass - check.baseline_pass)
    expect(check.fabrication).toBeLessThanOrEqual(cfg.seat.max_fabrication)
    if (check.mode !== 'per_subject') return expect(check.gain).toBeGreaterThanOrEqual(cfg.seat.min_gain)
    expect(check.subjects_won!.length > 0 || check.takes_default).toBe(true)
    for (const subject of check.subjects_won!) {
      const t = check.subjects![subject]
      expect(t.gain).toBe(t.candidate_pass - t.baseline_pass)
      expect(t.gain).toBeGreaterThanOrEqual(cfg.seat.min_gain)
    }
    if (check.takes_default) expect(check.default!.candidate_pass - check.default!.baseline_pass).toBeGreaterThanOrEqual(cfg.seat.min_gain)
  }

  it.runIf(M.seatCheck !== null)('an automatic seat of the default meets the seat rule', () => {
    meetsRule(M.seatCheck!)
    if (M.seatCheck!.mode === 'per_subject') expect(M.seatCheck!.takes_default).toBe(true)
  })

  it.runIf(NEXUS_SEAT.last_decision !== undefined)('the latest per-subject seat meets the rule and holds what it won', () => {
    const last = NEXUS_SEAT.last_decision!
    meetsRule(last.decision)
    expect(NEXUS_SEAT.latest_run).toBe(last.run)
    expect(last.model).toBe(`nexus-run${last.run}`)
    for (const subject of last.subjects_won) expect(NEXUS_SEAT.subjects![subject].model).toBe(last.model)
    if (last.takes_default) expect(M.id).toBe(last.model)
  })

  it('every per-subject seat holder routes to stored parts that reassemble to its hash', () => {
    const dir = join(root, '.github/nexus-runtime')
    for (const [model, ck] of Object.entries(NEXUS_SEAT.checkpoints ?? {})) {
      const sub = join(dir, ck.dir)
      const parts = readdirSync(sub).filter(f => f.startsWith('model.pt.b64.part-')).sort()
      const bytes = Buffer.from(parts.map(f => readFileSync(join(sub, f), 'utf8')).join('').replace(/\s+/g, ''), 'base64')
      expect(createHash('sha256').update(bytes).digest('hex'), model).toBe(ck.sha256)
    }
    for (const subject of Object.keys(NEXUS_SEAT.subjects ?? {})) expect(() => nexusCheckpointFor(NEXUS_SEAT, subject)).not.toThrow()
  })

  // A seat made by hand before seat_publish.py existed (Run 38) is checked against the prose verdict the loop recorded.
  it.runIf(M.seatCheck === null)('every graded number is in the run verdict the loop recorded', () => {
    const state = JSON.parse(readFileSync(join(root, 'nexus-llm/loop-state.json'), 'utf8')) as { verdicts: Record<string, string>; last_check: string }
    const verdict = state.verdicts[`run${M.run}`]
    expect(verdict.toLowerCase()).toContain(M.graded.verdict.toLowerCase())
    expect(verdict).toContain(`graded ${M.graded.on}`)
    expect(verdict).toContain(`v1 ${pct(M.graded.v1)} counted ${M.graded.v1.hits}/${M.graded.v1.n}`)
    expect(verdict).toContain(`domains-v1 ${pct(M.graded.domains)} counted ${M.graded.domains.hits}/${M.graded.domains.n}`)
    expect(verdict).toContain(`closed loop ${M.graded.closedLoop.hits}/${M.graded.closedLoop.n}`)
    expect(verdict).toContain(`fabrication ${M.graded.fabrication} both`)
    expect(verdict).toContain(`gate ${M.graded.gate}`)
    // The loop's own record names the same checkpoint by its hash prefix.
    expect(state.last_check).toContain(`sha256 ${M.sha256.slice(0, 8)}`)
  })
})

describe('per-subject checkpoint router (owner ruling 2026-12-09)', () => {
  const manifest: NexusSeat = {
    ...NEXUS_SEAT, model: 'nexus-run44', run: 44, sha256: 'a'.repeat(64),
    subjects: {
      shell: { model: 'nexus-run44', run: 44, sha256: 'a'.repeat(64), pass: 34, n: 100, seated: '2026-12-10' },
      trading: { model: 'nexus-run39', run: 39, sha256: 'b'.repeat(64), pass: 22, n: 100, seated: '2026-12-05' },
      kali: { model: 'nexus-run41', run: 41, sha256: 'c'.repeat(64), pass: 9, n: 20, seated: '2026-12-07' },
    },
    checkpoints: { 'nexus-run39': { run: 39, sha256: 'b'.repeat(64), bytes: 1, dir: 'checkpoints/nexus-run39' } },
  }

  it('a subject held by another run routes to that run\'s stored parts', () => {
    expect(nexusCheckpointFor(manifest, 'trading')).toMatchObject({ model: 'nexus-run39', dir: 'checkpoints/nexus-run39', route: 'subject' })
  })

  it('the default answers its own subjects, no subject, and unknown subjects, and says which', () => {
    expect(nexusCheckpointFor(manifest, 'shell')).toMatchObject({ model: 'nexus-run44', dir: '', route: 'subject' })
    expect(nexusCheckpointFor(manifest)).toMatchObject({ model: 'nexus-run44', route: 'default', why: 'no subject given' })
    expect(nexusCheckpointFor(manifest, 'coding')).toMatchObject({ route: 'default', why: "no seat holder for 'coding'" })
  })

  it('a holder with no stored checkpoint fails loud, never falls back silently', () => {
    expect(() => nexusCheckpointFor(manifest, 'kali')).toThrow(/no stored checkpoint/)
  })
})
