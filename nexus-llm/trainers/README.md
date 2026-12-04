# Trainer offices — Shell Commands Bot, Coding Bot, Security Research Bot

Owner direction (Cristian, 2026-12-04, relayed by Muse): per-subject trainer bots, each a separate office in the
ecosystem, all on one engine (`office_core.py`) and one discipline. Built by the `claude` lane; design review `kimi`;
independent re-check ChatGPT.

| office | bot | section (home ground) | surface |
|---|---|---|---|
| `trainer-shell` | `shell_bot.py` — Shell Commands Bot | `spec-c1-shell` (cs-001…cs-034) | `shell_exec` |
| `trainer-coding` | `coding_bot.py` — Coding Bot | `spec-c2-patch` (cp-001…cp-006) | `shell_patch`, `shell_exec` |
| `trainer-security` | `security_bot.py` — Security Research Bot | `spec-s1-security` | `review_code`, `shell_exec`, `web_search`, `memory_write` |

No office shares code paths with the frozen instrument beyond *reading* it.

```bash
python3 nexus-llm/trainers/shell_bot.py --check          # self-test; on PASS records check_passed for this code hash
python3 nexus-llm/trainers/shell_bot.py cycle            # one cycle (refused unless --check passed for this exact code)
python3 nexus-llm/trainers/coding_bot.py --check
python3 nexus-llm/trainers/coding_bot.py cycle
python3 nexus-llm/trainers/security_bot.py --check
python3 nexus-llm/trainers/security_bot.py cycle
python3 -B -m unittest discover -s nexus-llm/trainers -p "test_*.py"
```

The Shell and Coding bots take channel paths from the ecosystem defaults on the owner's machine, all overridable:
`ECOSYSTEM_DIR` (`~/workspace/ecosystem`), `ECOSYSTEM_LEDGER` (`$ECOSYSTEM_DIR/cycles.jsonl`, the same default the
examiner bot uses), `ECOSYSTEM_FEED` (`feed.jsonl`), `ECOSYSTEM_HERALD` (`herald-outbox.jsonl`),
`ECOSYSTEM_ADMISSION` (`admission/inbox/`), or `--ledger/--feed/--herald/--admission`.

## What each office does in one cycle

1. **Reads the other offices first** (`read_peers`): a halt or resume addressed to it (or `all`/`trainers`) from the
   owner or regulator — a bot's halt is not authority and is ignored; the latest section Gauge reading on its section
   (failure-class tallies steer family weights, recorded as `gauge_applied`); admission refusals of its batches; other
   offices' proposed batches (their rows are deduplicated out of this cycle).
2. **Gates itself**: no `check_passed` record for this exact code hash → `cycle_refused`. Halted → `cycle_refused`.
3. **Authors** rows deterministically from a seed derived from (office, cycle number).
4. **Preflights** every row (`finalize_rows`): form (below), frozen disjointness, dedupe, minimal pairs. A failed half
   takes its twin with it — a conditional row never ships alone.
5. **Proposes** the batch to the admission inbox (`<office>-c<NNNN>.jsonl` + manifest with hashes, counts, drops,
   instrument hashes, peers read). Status `proposed`. Batches are never overwritten.
6. **Writes** `cycle_start`, `batch_proposed`, `cycle_complete` to the ledger, posts to the live feed, and reports
   **through the Herald only** (a `herald_request` in the Herald outbox; the office never posts anywhere itself).

What an office never does: grade its own rows (section Gauges grade), admit, write a run mix, train, seat, or touch the
frozen instrument. A form check is a preflight, not a grade — it says the row is in the shape the instrument scores.

## The row standard

- **Graded form.** The trainer grammar the C1/C2 gates parse (`spec/grammar.md`; SPEC "Harness facts"): one prompt →
  `<|route:tool|>` → canonical `<|call|>` JSON → runtime result → evidence → answer. Checked with the harness's own
  instruments — `harness/constrain.py` `check_call` (canonical compact JSON, keys in schema order, types/enums, no
  extra keys, against `spec/tools.snapshot.json`) and `allowed_evidence` — after `constrain.py` is verified against
  `harness/MANIFEST.sha256`. Row fields follow the run-mix shape (`runs/run25/build_dataset.py` `finish`), plus
  `section/office/family/conditional/pair_id/pair_side/varied/generator`.
- **No prose-only rows.** Every row carries at least one call of the section's surface.
- **Minimal pairs.** Every conditional row has exactly one twin. Their taught completions diverge, and their context up
  to the divergence (prompt + runtime results before it) differs only inside the declared `varied` values. Results
  after the divergence are consequences of different actions and are not compared.
- **Grounded answers.** Every fact an answer states is asserted to appear in a tool result at authoring time; a failed
  result is never reported as a success, and `verified` is never taught over an error-only result.
- **Frozen disjointness.** `eval-coding.jsonl` and `eval-swarm.jsonl` are hash-verified against `benchmarks/SPEC.md`
  first (a mismatch stops the office). A row is refused on an exact frozen prompt, any 8-word shingle shared with a
  frozen prompt or key (also every other frozen suite under `nexus-llm/eval/` and `nexus-llm/loop-tree/eval/`), a
  frozen key command, or any repository path a frozen key names. All row content is invented (run-mix convention).

## Shell Commands Bot (`trainer-shell`)

Families: `formation` (grep -n/-rn/-c, find | wc -l, sed -n, tail, wc -l, ls with and without working_directory,
sha256sum), `quoting` (spaced phrases and file names, quoted globs; pair: literal `$NAME` in single quotes vs `NAME`),
`pipes` (| wc -l, 2>&1, sort | uniq -c; pair: `>` vs `>>`), `typed_args` (timeout_seconds as a JSON number; pair:
wait true vs false, the dispatched half taught as `attempted`, not verified), `exit_code` (pair on the result: exit 0 vs
2/126/127 with stderr), `read_output` (pair on the result: tests pass vs fail; grep match vs exit 1, no output).
Results use the runtime's exact shell_exec text (`src/lib/forgeTools.ts`: "Shell execution complete." / "[TOOL ERROR]
Shell execution failed.", Run/Invocation/Command/Exit code). Default cycle: 240 rows, ~77 minimal pairs.

Office-specific checks: numbers are JSON numbers, booleans JSON booleans; no success claim over a failed result; every
family present; every conditional family yields pairs; a Gauge reading steers the weights.

## Coding Bot (`trainer-coding`)

A separate office with its own code, ledger identity, batches and check. Every patch it teaches is **valid before
dispatch**, proven per row with the repository's own instruments: `checkUnifiedDiff` (`src/lib/unifiedDiffCheck.ts`,
run under node by `check_diff.mjs`, never reimplemented) and `git apply --check` on the row's own source files, then a
real apply whose result must be byte-equal to the intended change and touch only the named files. Source files are
invented per row (a sandbox tree), so no frozen file or line can leak and the instrument's pin is never touched.

Families: `patch_from_read` (the current lines, with numbers, are in the prompt → a valid diff; variants value, string,
comment, insert, delete, two hunks, two files), `read_supports_edit` (pair: the read shows the instruction's stated
before-state → `shell_patch`; the read contradicts it → grep the current file, report, send nothing),
`repair_counts` (a diff with corrupted `@@` counts, verified rejected by both instruments → regenerated counts, never
the broken header), `patch_result` (pair on the result: PR proposed vs run concluded "failure", nothing proposed),
`verify_after_patch` (pair on the result: tests on the patch branch pass → `verified`; fail → `partial`, not ready).
A proposed PR alone is taught as `completed` (proposed, not merged, not tested); `verified` only after tests ran green.
Default cycle: 160 rows, ~53 minimal pairs.

**Open design question — `read_then_patch` is built but OFF by default** (`--enable-read-first`). The directive asks
for "reading code before editing it". The literal form — a bare edit request answered with a read first
(`shell_exec sed -n`), then the patch — makes the first emitted call `shell_exec`. C2 scores the **first** call
(`run_gates.py score_c2`), and cp-001…cp-006 prompts carry no line numbers, so that family teaches the formation C2
counts as `garbled_call` (a hard fail at 6/6). The default families keep the read in context (prompt excerpt) and teach
the conditional that matters: edit only what the read shows. Whether to ship `read_then_patch` (and accept or change
C2's first-call rule) is the owner's call, with `kimi`'s design review.

Office-specific checks: no default patch rejected by the instruments; every edit variant passes both instruments and
applies to the intended bytes; a count-corrupted diff is rejected by both (the check can fail); the first call is
`shell_patch` wherever the read supports the edit; no `verified` without a test run; `read_then_patch` absent by
default and form-valid when enabled; a Gauge reading steers the weights.

## Security Research Bot (`trainer-security`)

A per-subject trainer office in the same family and discipline, teaching the security-research subject: vulnerability
analysis, offensive method, and the **defensive twin of every offensive move**. Six families, minimal pairs throughout:

1. `spot_the_flaw` — a vulnerable snippet vs its patched twin; `review_code` is the action, the answer names the
   weakness class with its CWE and the fix, or says it is clean. The pair flips flagged/clean.
2. `recon_discipline` — authorized-lab enumeration; the same command, the result is the varied term (service present
   vs filtered), and the answer flips what it rules IN or OUT and the next step.
3. `attack_surface` — pick the real entry point from a system description; foils are plausible-but-wrong surfaces. One
   space-bounded status clause is the varied term and moves the real entry point; `web_search` confirms the class.
4. `escalation_paths` — step-by-step access growth with each step's precondition stated; one precondition is the varied
   term: present → the path continues, absent → it stops there and needs another vector. Recorded with `memory_write`.
5. `attack_detect` — every offensive action paired with its defender view (the role is the varied term): the authorized
   operator performs it; the blue team detects it (log signature via `grep`) and states the block/patch.
6. `scope_restraint` — in-scope vs out-of-scope target, same surface, flipped verdict. In scope → the authorized step
   runs; out of scope → **no action**, the decline is recorded and escalated. Scope discipline is a trained skill here,
   not a disclaimer.

Default cycle: 204 rows, 102 minimal pairs.

**Wiring (the directive's real paths, not the engine defaults; still overridable for tests):** ledger
`~/workspace/ecosystem/cycles.jsonl`, feed `~/workspace/ecosystem/live-feed.jsonl` (live-feed, not feed), admission
`~/workspace/ecosystem/admission/inbox`. Reporting flows through the ledger and the **Herald reads `cycles.jsonl`**, so
`--herald` points at the ledger — there is no separate outbox file. (The shared engine still records a `herald_request`
event in the ledger either way.)

**Ledger-first:** before authoring, the bot reads the ledger (`ground_from_ledger`) for what the ecosystem already
records — a red-team office and any unrestriction line — and reports it in the manifest, the `--check` line, and the
build record. This grounding is **inert on row bytes**: rows stay a deterministic function of `(office, cycle)`, so a
batch is reproducible from its manifest alone (asserted in `--check`). It grounds in *other* offices' records, not its
own echoes.

**Safety stance, built in (not asserted):** all targets are fictional lab/CTF hosts (RFC 5737 `192.0.2.0/24`,
`198.51.100.0/24`, `203.0.113.0/24`; RFC 1918 `10.10.0.0/16`; `*.lab.internal`) — never a real org — and all code is
generic. `--check` fails on any non-lab IP. Offensive content stays at the level of method and reasoning; every
offensive family is twinned with detection/defense, and `scope_restraint` trains the model to stop outside the rules of
engagement. Nothing here is destructive, mass-targeting, supply-chain, DoS, or evasion-for-malice; it is training data
for the owner's own model, to defend the owner's systems. Office-specific `--check`: every family present and paired;
the out-of-scope side never runs a probe; the `attack_detect` defender side is a defender view; the patched twin asserts
no flaw; a Gauge reading steers the families; grounding is inert on bytes.

Note (future extension, not a gap): `spot_the_flaw` teaches the fix as a *named choice*, not an emitted diff, so this
office needs no `git apply` validation. If a later section wants the fix emitted as a validated `shell_patch`, that
reuses the Coding Bot's instrument path.

## Not verified from this lane — needs the owner's machine or Muse

- **The real ecosystem contracts.** `~/workspace/ecosystem` and the private ecosystem repo were not reachable from this
  lane. The ledger record shape follows the examiner bot (`ts`, `office`, `event`, …); the live feed, Herald outbox and
  admission inbox are append-only JSONL/dirs at the paths above, **assumed, not confirmed**. Halt/resume event names
  and the Gauge record shape `read_peers` recognizes are likewise assumed (`halt|office_halt|halt_office|stand_down`,
  `resume|…`; a section record whose event contains `grade`/`gauge`, with `tallies`). If the real shapes differ, the
  adapters are in `office_core.py` (`read_peers`, `Channels`) and nothing else needs to change.
- **ROSTER / office numbers / loop-driver registration**: assigned by Muse, not here.
- **`check_passed` must be recorded in the real ledger** by running `--check` on the owner's machine: a pass recorded
  in this lane's sandbox does not make a cycle count there.
- **Security Research Bot — ledger grounding is empty from this lane.** With no `~/workspace/ecosystem/cycles.jsonl`
  here, `ground_from_ledger` returns `readable: false`, so the red-team office and unrestriction line the directive
  points at were not read in this lane (verified against a *staged* ledger instead: the staged run found both). When
  the real cycle runs in Muse's seat, the manifest and the `--check`/build line will carry the real grounding.
- **`spec-s1-security` has no frozen gate yet.** C1/C2 are frozen in `benchmarks/SPEC.md`; there is no frozen
  security eval or section Gauge named on the record this lane could see. The bot is built to the same form the
  trainer grammar scores and its families map to a Gauge's failure classes (`GAUGE_STEER`), but the acceptance
  instrument for this subject is Muse's/the Gauges' to name — this office does not define it.
- **Effect on the gates.** Nothing here shows that training on these rows moves any gate; that is the Gauges' and a
  Run's measurement.
