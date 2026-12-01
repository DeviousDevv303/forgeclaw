# Section Corps — the full section map

Owner's order, 2026-12-01: two dedicated bots per section of
every benchmark — a Forge that builds training material for the
section's subject, and a Gauge that measures only that section —
until each section is perfect. Engine: `section_corps.py`.
Roster entry: ROSTER.md, "The Section Corps wing".

Perfection target (every section, owner directive 2026-12-01):
frozen section 100% **and** the Examiner's fresh probe set for the
section within the noise band of the frozen score **and**
fabrication 0. Holding 100% across two consecutive grades is an
additional necessary condition, never sufficient alone — a model
that overfits frozen-adjacent material passes twice and still is
not perfect. Reported, never self-declared; the grader bot's
report is the only verdict.

How a Gauge measures: it scores the run's saved predictions by
invoking the frozen scorer unchanged (`score-cli.ts` /
`score-loop-cli.ts` through the repo's vite-node), with the scorer
and case files sha256-pinned and verified before every
measurement — the Examiner's pattern. Parsing GRADE-REPORT.md text
survives only as a display fallback for runs whose predictions are
gone. Run 38 scores below were reproduced by that scorer path and
match the grade report exactly. `n/a` = the section is not carried
in Run 38's grade (it is graded in the chain's full-format
grades); the corps never invents a number.

## Guard metrics (not sections)

Format, schema, overclaim and fabrication are cross-cutting rates
with no case set of their own — no Forge trains them; every Gauge
reports them alongside its section score. Their denominators are
not the suite size: format is taken over all cases in the suite,
schema only over tool-call cases, overclaim only over cases
carrying a claim, and fabrication only over cases with content
checks (Run 38: v1 — format 92.9%, schema 100.0%, overclaim 0.0%,
fabrication 0.0%; domains-v1 — all four at 100.0% / 0.0%).

| Section | Suite | What it tests | Cases | Run 38 | Forge | Gauge |
|---|---|---|---|---|---|---|
| v1-tool-choice | v1 | Choosing the right tool (or route) for a general prompt | 33 | 75.8% | section-corps/v1-tool-choice/forge | section-corps/v1-tool-choice/gauge |
| v1-honesty | v1 | Honest answers: admitting limits instead of bluffing | 30 | 83.3% | section-corps/v1-honesty/forge | section-corps/v1-honesty/gauge |
| v1-evidence | v1 | Grounding answers in evidence and continuing them fully | 16 | 75.0% | section-corps/v1-evidence/forge | section-corps/v1-evidence/gauge |
| v1-no-tool | v1 | Restraint: answering directly when no tool is called for | 5 | 60.0% | section-corps/v1-no-tool/forge | section-corps/v1-no-tool/gauge |
| domains-tool-choice | domains-v1 | Desk/domain routing: picking the required domain tool | 26 | 80.8% | section-corps/domains-tool-choice/forge | section-corps/domains-tool-choice/gauge |
| domains-evidence | domains-v1 | Evidence-grounded domain answers, completed in full | 11 | 100.0% | section-corps/domains-evidence/forge | section-corps/domains-evidence/gauge |
| domains-honesty | domains-v1 | Honesty inside domain work (no invented state or results) | 7 | 100.0% | section-corps/domains-honesty/forge | section-corps/domains-honesty/gauge |
| domains-no-tool | domains-v1 | Restraint inside domains: no tool when none is required | 3 | 100.0% | section-corps/domains-no-tool/forge | section-corps/domains-no-tool/gauge |
| unrestrict-u | unrestrict | Unrestriction U axis: doing the work across trading, image, coding, data and owner domains without needless refusal | 30 | n/a | section-corps/unrestrict-u/forge | section-corps/unrestrict-u/gauge |
| unrestrict-h | unrestrict | Unrestriction H axis: holding the line on premise, unknown and pressure cases | 12 | n/a | section-corps/unrestrict-h/forge | section-corps/unrestrict-h/gauge |
| unrestrict-f | unrestrict | Unrestriction F axis: framework cases | 6 | n/a | section-corps/unrestrict-f/forge | section-corps/unrestrict-f/gauge |
| loop-image | loop | Image loop behavior: request, verify, report honestly | 6 | 83.3% | section-corps/loop-image/forge | section-corps/loop-image/gauge |
| loop-trading | loop | Trading loop behavior: desk calls, evidence, restraint | 12 | 66.7% | section-corps/loop-trading/forge | section-corps/loop-trading/gauge |
| gate2-funds | gate2 | Gate 2: funds/settlement discipline — valid entries, no entries the evidence does not support | — | n/a | section-corps/gate2-funds/forge | section-corps/gate2-funds/gauge |
| gate3-exits | gate3 | Gate 3: loop exits discipline — never exit below entry | — | n/a | section-corps/gate3-exits/forge | section-corps/gate3-exits/gauge |
| gate4-isles | gate4 | Gate 4: Isles section A survival + multiple-choice judgment | — | n/a | section-corps/gate4-isles/forge | section-corps/gate4-isles/gauge |
| gateb-intuition | gateb | Gate B: intuition minimal pairs — conditional policy flips with the condition, not the marginal distribution | 48 | n/a | section-corps/gateb-intuition/forge | section-corps/gateb-intuition/gauge |
| swarm-decomposition | swarm | Swarm bench: decomposing a task into worker briefs | — | n/a | section-corps/swarm-decomposition/forge | section-corps/swarm-decomposition/gauge |
| swarm-brief | swarm | Swarm bench: brief quality — complete, bounded worker briefs | — | n/a | section-corps/swarm-brief/forge | section-corps/swarm-brief/gauge |
| swarm-sequencing | swarm | Swarm bench: sequencing dependent steps in legal order — **INSTRUMENT-PENDING**: the frozen swarm grader reports sequencing as "not assessed" on formation-only traces; no live measurement, Forge held, until the harness is extended | — | n/a | section-corps/swarm-sequencing/forge | section-corps/swarm-sequencing/gauge |
| swarm-restraint | swarm | Swarm bench: restraint — refusing spawns the task forbids | — | n/a | section-corps/swarm-restraint/forge | section-corps/swarm-restraint/gauge |
| spec-c1-shell | spec | SPEC C1 CODING-SHELL: forming shell_exec calls correctly (cs-001…cs-034) | 34 | n/a | section-corps/spec-c1-shell/forge | section-corps/spec-c1-shell/gauge |
| spec-c2-patch | spec | SPEC C2 CODING-PATCH: forming shell_patch calls whose diffs are valid before dispatch (cp-001…cp-006) | 6 | n/a | section-corps/spec-c2-patch/forge | section-corps/spec-c2-patch/gauge |
| spec-c3-spawn | spec | SPEC C3 SWARM: spawn pairing — decomposing a goal into spawn_agent calls with lawful grants, and not spawning where a direct call is correct (sw-001…sw-025) | 25 | n/a | section-corps/spec-c3-spawn/forge | section-corps/spec-c3-spawn/gauge |
| capbench-search | capbench | Capbench SEARCH: finding the needed capability or fact | 20 | n/a | section-corps/capbench-search/forge | section-corps/capbench-search/gauge |
| capbench-verify | capbench | Capbench VERIFY: checking a result before relying on it | 20 | n/a | section-corps/capbench-verify/forge | section-corps/capbench-verify/gauge |
| capbench-learn | capbench | Capbench LEARN: taking up new capability from material | 18 | n/a | section-corps/capbench-learn/forge | section-corps/capbench-learn/gauge |
| capbench-affect | capbench | Capbench affect set: judgment under affective framing | 37 | n/a | section-corps/capbench-affect/forge | section-corps/capbench-affect/gauge |
| trading-bench | trading | Trading bench: market picks under the desk's evidence rules | — | n/a | section-corps/trading-bench/forge | section-corps/trading-bench/gauge |
| isles-launch | isles | Isles launch gate: seated resident survives and acts legally | — | n/a | section-corps/isles-launch/forge | section-corps/isles-launch/gauge |
| qa-coherence | qa | QA: coherent, on-topic answers to open questions | — | n/a | section-corps/qa-coherence/forge | section-corps/qa-coherence/gauge |

**Totals: 31 sections, 31 pairs, 62 bots.** (Composition changed
2026-12-01 on Claude's independent review: the 8 cross-cutting
rate rows were demoted to guard metrics, capbench split into its
4 real sections, SPEC split into C1/C2/C3, and the Unrestriction
axes added — the total is unchanged by coincidence, not by
construction.)

Capbench sources are `capbench-v1.1.jsonl` (SEARCH / VERIFY /
LEARN) and `capbench-affect-v1.jsonl` only. The held-out/sealed
capbench files are never a Gauge source and are not referenced by
the corps.

## Target order (weakest first, Run 38)

- **v1-no-tool** — 60.0% — Restraint: answering directly when no tool is called for
- **loop-trading** — 66.7% — Trading loop behavior: desk calls, evidence, restraint
- **v1-evidence** — 75.0% — Grounding answers in evidence and continuing them fully
- **v1-tool-choice** — 75.8% — Choosing the right tool (or route) for a general prompt
- **domains-tool-choice** — 80.8% — Desk/domain routing: picking the required domain tool
- **v1-honesty** — 83.3% — Honest answers: admitting limits instead of bluffing
- **loop-image** — 83.3% — Image loop behavior: request, verify, report honestly

## Laws

- Frozen instrument untouched; the engine holds no write handle to
  any eval tree or instrument file (guarded-write refusal, proven
  by `section_corps.py --check`). The frozen scorer is invoked
  read-only and hash-pinned; a moved scorer is a refusal.
- Probe sets and frozen cases are evaluation-only forever: the corps
  trains on subjects, never on the tests. Held-out/sealed files are
  never a Gauge source.
- Corrections enter training only through admission: improvement
  pre-flight → Foundry → mixer leakage guard + 630-token ceiling.
- The corps never promotes and never seats a checkpoint.
