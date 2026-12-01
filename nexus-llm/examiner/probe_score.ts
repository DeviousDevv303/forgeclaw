// Held-Out Probe Bot (the Examiner) — scoring shim. Scores probe cases through the FROZEN instrument, read-only.
//   npx vite-node nexus-llm/examiner/probe_score.ts --cases <probe-cases.jsonl> [--preds <predictions.jsonl>]
// Prints one JSON object: { instrument, model?, perCase?, policies }.
// - instrument: the scorer is loop-tree/eval/score.ts (the file every graded run 9+ was scored with), imported unmodified. Its
//   sha256 and the snapshot's are reported so the Python side can refuse a grade if the instrument moved.
// - model: score() over the predictions — the same Report shape score-cli.ts --json prints for a frozen suite.
// - perCase: scoreCase() per probe case (the Python side aggregates by subsection; it never re-implements scoring).
// - policies: the frozen reference policies over the probe set. The oracle MUST reach 100% (every probe is satisfiable by the
//   frozen scorer) and the floor policies must not; the Python side refuses a set that fails either.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { policies, score, scoreCase, type EvalCase } from '../loop-tree/eval/score'
import type { ToolSchema } from '../loop-tree/src/grammar'

const here = dirname(fileURLToPath(import.meta.url))
const argv = process.argv.slice(2)
const arg = (k: string) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined }
const casesPath = arg('--cases'), predsPath = arg('--preds')
if (!casesPath) { console.error('usage: probe_score.ts --cases <probe-cases.jsonl> [--preds <predictions.jsonl>]'); process.exit(2) }
const sha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex')
const scorerPath = join(here, '../loop-tree/eval/score.ts'), grammarPath = join(here, '../loop-tree/src/grammar.ts'), snapPath = join(here, '../loop-tree/spec/tools.snapshot.json')
const snap = JSON.parse(readFileSync(snapPath, 'utf8')) as { tools: ToolSchema[]; notEvidenceTools: string[] }
const notEvidence = new Set(snap.notEvidenceTools)
const cases = readFileSync(casesPath, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as EvalCase)
const out: Record<string, unknown> = { instrument: { scorer: 'nexus-llm/loop-tree/eval/score.ts', scorerSha256: sha(scorerPath), grammarSha256: sha(grammarPath), snapshotSha256: sha(snapPath) } }
if (predsPath) {
  const preds = new Map(readFileSync(predsPath, 'utf8').split('\n').filter(Boolean).map(l => { const o = JSON.parse(l) as { id: string; output: string }; return [o.id, o.output] as const }))
  out.model = score(cases, preds, snap.tools, notEvidence)
  out.perCase = cases.map(c => ({ ...scoreCase(c, preds.get(c.id), snap.tools, notEvidence), output: preds.get(c.id) ?? null }))
  out.predictions = preds.size
}
const pol: Record<string, { passRate: number; failedIds: string[] }> = {}
for (const name of Object.keys(policies)) {
  const outputs = new Map(cases.map(c => [c.id, policies[name](c, snap.tools)]))
  const r = score(cases, outputs, snap.tools, notEvidence)
  pol[name] = { passRate: r.passRate, failedIds: cases.filter(c => !scoreCase(c, outputs.get(c.id), snap.tools, notEvidence).pass).map(c => c.id) }
}
out.policies = pol
console.log(JSON.stringify(out))
