# Held-Out Probe Bot — "the Examiner"

The question it answers: **did the skill move, or did the model just fit the frozen cases?**
Every graded run can get a **probe grade** beside its frozen grade. The probe cases are new, in the graded form, measure the same
skills as the frozen `v1` / `domains-v1` sections, and share nothing with anything the model was trained or graded on. The frozen bar
stays the seat gate. Probes explain the frozen grade; they never replace it. The Examiner grades. It never vetoes and never promotes.

Python stdlib only, plus two small TypeScript helpers run with the grader's own runner (`npx vite-node`, as in `run-loop.sh`).

| file | role |
|---|---|
| `examiner_bot.py` | the office: `generate` · `grade` · `calibrate` · `guard` · `retire` · `status`; writes the shared ledger |
| `probe_pools.py` | seeded candidate pools (surface text and parameters only, never labels) |
| `probe_materialize.ts` | **label oracle**, run inside a temporary worktree at the pinned app SHA `1ee0026`. It labels each candidate with the app's own routers and tool code, using the frozen builders' expectation families, or rejects it |
| `probe_score.ts` | scoring shim: imports the frozen `loop-tree/eval/score.ts` (`score`, `scoreCase`, reference policies) without modifying it |
| `probe_disjoint.py` | counted disjointness proof |
| `probe_form.py` | counted form comparison |
| `probe_guard.py` | the evaluation-only guard that the mixer, foundry and package builders import |
| `test_examiner_bot.py` | unit tests; `EXAMINER_INTEGRATION=1` adds the end-to-end test |

## The laws and where each is enforced

1. **Disjointness is proven, not claimed** (`probe_disjoint.py`). Every probe is checked against every row of every source:
   - the frozen suites (`loop-tree/eval/{v1,domains-v1}`, plus the app-side copies)
   - the sealed and other frozen surfaces (capbench*, unrestrict*). These are hashed and compared only; their text is never printed and they are never run.
   - every training mix passed with `--exclude-mix`
   - every earlier probe set

   Four counted checks: `exact_prompt`, `exact_case` (prompt + prefix), `near_prompt` (word 3-gram Jaccard ≥ 0.5; 1-grams for prompts under 3 words) and `span_8gram` (any 8-word span of the probe found in a source prompt or row text). The counts per source go into `DISJOINTNESS.json` and the manifest. The check runs twice: once to filter candidates, then again from scratch on the exact cases being shipped. **Any hit on the shipped set refuses the set.** A mix path that does not exist refuses the run, because a missing mix cannot be proven disjoint.
2. **Evaluation-only forever** (`probe_guard.py`). The registry records each set's manifest sha256. The guard verifies those hashes before it trusts any keys, then refuses any row whose normalized prompt, or prompt + prefix, matches a probe. `examiner_bot.py guard --scan <files>` exits 1 on a hit and **retires every set that leaked**. A retired set cannot be graded with (`--allow-retired` exists for history only). It stays in the registry, so it can never become training data.
3. **Form-matched by counted comparison** (`probe_form.py`). Each case has a signature: kind · prefix route · step count · status pattern · expectation keys · route · argsMode · target tool · harness mode token (`predict.py`'s copy/create rule). Every probe signature must exist in the frozen suite, and each lane's share must stay within 5 pt of its frozen share. A second, model-free check is **policy parity**: the frozen reference policies (`alwaysDirectNotVerified`, `alwaysVerified`, `invents`, `randomTool`) must score the probe set within 10 pt of how they score the frozen suite. On the first real set they agree to within 2 pt (v1 alwaysDirectNotVerified 21.4% vs 21.4%; domains 12.8% vs 12.8%).
4. **Fresh per cycle, seeded and recorded.** The seed defaults to `sha256(run | generator version | number of prior sets)` and is written into the manifest along with the generator version and the hashes of the pool and oracle files. The same seed on the same state gives byte-identical sets (verified). Earlier sets are exclusion sources, so no case repeats. For continuations a repeat means the same prompt **and** the same injected results.
5. **The frozen instrument is never touched.** Scoring is `loop-tree/eval/score.ts`, imported without modification. The sha256 of the scorer, `grammar.ts` and the tool snapshot is pinned in each manifest and re-checked before every grade. If any of them moved, the grade is refused. The frozen suite hashes (`079df97b…`, `da429fa8…`) are verified on every command.

Two more refusal gates follow from "a probe must measure something":
- **Satisfiable.** The frozen scorer's oracle must pass 100% of the shipped probes. This already caught a real case: the app parses `start_line="120"` as a string while the schema says number, so no answer could pass. Such candidates are dropped before selection, and the final set is re-proven.
- **Discriminating.** No floor policy may pass ≥ 99.9% of a suite.

Labels come from where the frozen labels came from: `isImageGenerationRequest`, `routeLiveDataQuestion`, `extractExplicitToolCall`, `toolsForUrls`, `isRepositoryHeadQuestion`, `proposePosition`/`formatProposal`, `formatFundsStatus`, `formatMarkets`/`runKalshiMarkets`, `formatOwnerPrices`, `canonicalEvidence`, and repo facts read from git, all at the pinned SHA. If a candidate's app label disagrees with its section, it is rejected with a reason and counted in `manifest.rejections`. It is never relabelled. Continuations also pass a fairness gate: anything the answer must contain has to be readable in the injected results.

## Commands

```bash
B="python nexus-llm/examiner/examiner_bot.py --state ~/workspace/ecosystem/examiner --ledger ~/workspace/ecosystem/cycles.jsonl"

# 1. a fresh probe set for the cycle (3x the frozen section sizes by default: v1 252, domains-v1 141)
$B generate --run run38 --exclude-mix ~/workspace/run38/data.jsonl ~/workspace/run37/data.jsonl <every mix / package / foundry output in play>

# 2. probe-grade a checkpoint (predicts probe + frozen suites with loop-tree/train/predict.py --constrained), beside its GRADE-REPORT
$B grade --run run38 --ckpt ~/workspace/run38/ckpt/model.pt --python ~/workspace/nexus-taste/.venv/bin/python --out ~/workspace/run38
#    or from existing predictions:  --preds-v1 … --preds-domains … --frozen-eval <run>/eval

# 3. calibration (acceptance): Run 25 vs Run 37 on one probe set
$B calibrate --a run25 --a-ckpt nexus-llm/runs/run25/ckpt/model.pt --b run37 --b-ckpt ~/workspace/run37/ckpt/model.pt \
   --python ~/workspace/nexus-taste/.venv/bin/python --out ~/workspace/examiner-calibration

# 4. mixer / foundry / package builders: refuse probes (exit 1 on any hit; hits retire the leaked set)
$B guard --scan ~/workspace/run39/data.jsonl
#    or in-process:  from probe_guard import ProbeGuard; ProbeGuard.load(registry).scan_file(path)

$B status ; $B retire --set probe-run38-001 --reason "…"
```

Outputs:
- **Set dir:** `<state>/sets/<set_id>/` contains `cases-v1.jsonl`, `cases-domains.jsonl`, `MANIFEST.json`, `DISJOINTNESS.json`, `FORM.json` and `probe-keys.json`. A refused set goes to `<state>/refused/<set_id>/` with the reasons.
- **Grade:** `PROBE-GRADE-REPORT.md` and `probe-grade.json`. Each lane gets frozen vs probe, the probe's Wilson 95% interval, and a two-proportion z. The verdict per lane is FIT SIGNAL, frozen UNDERSTATES, or consistent within noise, with per-section probe rates.
- **Calibration:** `CALIBRATION.md` and `calibration.json`. For each lane: frozen Δ vs probe Δ (with z), a SAME/DIFFERENT story verdict, and the failure rotation on both instruments.

Ledger events (`cycles.jsonl`, append-only, `office: "examiner"`): `probe_set_generated`, `probe_set_refused`, `probe_graded`, `probe_calibration`, `probe_guard_refused`, `probe_set_retired`.

## Known limits (stated, not hidden)

- **Unprobeable signatures: 3 of 28 v1 form signatures.** These are the bare explicit commands `memory_list`, `github_repo_state` and argument-less `github_list_files`. The only fresh-looking version of those is the frozen prompt itself, so it is excluded by law 1. Coverage is reported in `FORM.json` (25/28 v1, 19/19 domains).
- **Pool longevity at 3×.** In a 10-cycle test, cycles 1–4 used only fresh honesty facts. From cycle 5 on, facts are recycled least-recently-used first with a new question surface; this is disclosed in `generator.recycled_facts`. Cycle 9 of 10 was refused when `dom.tc.funds_status` came up short. Exhaustion shows up as a refusal or a disclosed recycle, never as silent padding. Widen `probe_pools.py` when it shows.
- **Sample size.** At 3×, the domains probe has 141 cases (Wilson half-width about ±6–7 pt near 80%). Frozen lanes are small (n = 3–33), so most per-lane gaps will honestly read "within noise". For a sharper calibration, use `--multiplier 5`.
- **Calibration status:** Run 25 half measured (`calibration/README.md`; frozen grade reproduced exactly; tool_choice FIT SIGNAL on both suites). Run 37 half needs the Run 37 checkpoint (Muse VM).
- **Ecosystem adapters.** `grader_bot.py`, `mixer_bot.py` and the `cycles.jsonl` schema live on Muse's VM and are not in this repo. The ledger entries are flat JSON objects, and the report is a new file beside the run's `GRADE-REPORT`, not an edit to it. If the circuit's ledger needs specific keys, that is a one-function change (`Ledger.append`).
