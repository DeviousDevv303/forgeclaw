# Nexus curriculum control — per-subject bots, automatic chain

**Owner order, 2026-12-06:** option A. One bot per subject writes training rows continuously; training runs chain
automatically, one after another; each bot is calibrated at will through `bots.json`. This adds automatic chaining as a
trigger for moving weights (amending the 2026-12-05 two-trigger ruling). **Seating follows the standing seat rule
(2026-12-05 20:11 CST): seat whatever improves, never seat what doesn't** — decided by `seat_check.py` on the sealed seat
set (below), executed through the established route and recorded on the ledger.

**Bot ecosystem:** 21 subject bots (7 on the VM, 14 in the repo), 4 support bots and the VM trainer fleet, wired through one
bus so grades flow back into what each bot writes and how much of each subject trains next. See `ecosystem/README.md`.

## Files
| File | Purpose |
|---|---|
| `bots.json` | The control panel. Edit it (GitHub web/phone is fine); the next cycle picks it up. |
| `check_bots.py` | Validates `bots.json` and plans the next run's rows. Stdlib only. Exit 1 = the loop must not use the config. |
| `test_check_bots.py` | `python3 -B -m unittest discover -s nexus-llm/curriculum -p "test_*.py"` |
| `seat_check.py` | SEAT or HOLD for a candidate run under the owner's seat rule (below). |
| `seat_publish.py` | Publishes a SEAT run as the app's served checkpoint: parts + `seat.json`, a `seat/run<N>` PR, auto-merge (below). |

## Calibrating a bot
| Field | Effect |
|---|---|
| `enabled` | Bot on/off. Off = writes nothing and gets no share of the mix. |
| `rows_per_cycle` | Rows the bot proposes per cycle (before admission). |
| `mix_weight` | Its share of the bot part of the next mix. Enabled bots must add up to 1.0. |
| `max_tokens` | Authoring length target. Not a rejection (owner order 2026-12-06): rows longer than the context train split into pieces, and the checker notes it. To train them whole, match the preset's context (read from `loop-tree/train/model.py`, ctx − 10). For long rows, switch `trainer.preset`: `small-copy-ind-1k` (rows up to 1014), `small-copy-ind-2k` (up to 2038), `nexus-30m-2k` (bigger model, up to 2038). The checker names the preset that fits. A preset switch starts that run from scratch. |
| `focus` | Free-text emphasis for the bot's authoring. |

**Schedule (owner correction 2026-12-05 21:18 CST: the whole ecosystem tag-teams the model — every bot, every subject,
every run, as many bots per subject as it takes).** `trainer.schedule: "mix"` (the default) puts every enabled bot in every
run, weighted by `mix_weight` and pulled toward the failing subjects by the grade (`error_gain`). `"rotation"` is an
option, not the default: it makes every run one bot's **turn**: that bot's subject gets `turn_share` (70%) of the bot rows and
the other bots split the rest as rehearsal, so the model does not forget them; `base_share` still replays the prior mix.
The worst-graded bot that has not had its turn goes next; each enabled bot gets exactly one turn per rotation, then a new
rotation starts. A turn runs `turn_steps` (1000) steps, warm-started from the previous run, so gains accumulate across
turns; any run that clears the seat test takes the seat. Weights, boosts and the optional `max_bot_weight` cap shape the
mix; a rotation turn takes `turn_share` regardless.

Global: `trainer.*` (preset, steps, lr, batch, warm start, `total_rows` — `null` = no row budget, the run trains the
full admitted pool and `mix_weight` becomes each pool's sampling weight; a number = a row budget split by weight — `base_share` = rehearsal of the prior mix against
forgetting), `steering.failed_lane_boost` (multiplier for lanes that failed the last grade, 1 = none), `steering.error_gain` (how hard
each bot's graded error moves its share: weight × (1 + error_gain × error); 0 = grades do not move the mix), `steering.max_bot_weight`
(`null` = no cap; set a fraction to cap any one bot). `exam_guard.enabled`: **off by owner order 2026-12-06 ("no limits on anything training")**. Off is
allowed but never hidden: the checker prints a TRAINED-ON-EXAM note and the plan carries `trained_on_exam: true`, so grades
from those runs are not read as held-out measurements (Run 39 and the correction batch were admitted with the guard on).
`frozen_exams` still lists the exam files and the checker still verifies they exist.

## Seat rule — per subject (owner ruling 2026-12-09) — `seat_check.py`

> No frozen benchmark gate. Every completed run moves the weights. The best run takes the seat — per-subject: if a run
> does better on a subject than the seated model, that run is the latest seat for that subject. No waiting. Benchmarks
> remain measurement and reporting, not a gate. — owner ruling 2026-12-09 (#235 comment 7574132339)

`bots.json` `seat.mode: "per_subject"`. Inputs: bench-v2 cases, each with its subject in `seat.subject_field`
(`"subject"`; a missing subject is an input error, never guessed); the **seat board** (per item, the result of that
subject's holder, optionally naming it in `"model"`); the candidate's per-item results; its mix.

```
python3 seat_check.py --seat-set bench-v2.jsonl --baseline board.jsonl --candidate run<N>-items.jsonl --mix run<N>/data.jsonl \
    --candidate-model nexus-run<N> --write-board board-next.jsonl \
    --default-results default.jsonl --write-default default-next.jsonl > run<N>-seat.json
```

- **A subject is won** at `min_gain` (1) or more items over its holder, on the clean items of that subject.
- **The default** (amendment 2026-12-10, owner via Muse) is the best whole-set holder. With `--default-results` (the
  default's own per-item results) the run **takes the default** when it beats them on the whole seat set by `min_gain`;
  `--write-default` writes the next default's results. Without `--default-results` the default does not move (noted).
- **SEAT** (exit 0) when at least one subject is won or the default is taken; `subjects_won`, `takes_default`, and every
  subject's counts, holder and p-value are in the verdict. A run can win one subject and lose another.
- **Kept floors** (amendment 2026-12-10: "no gate" governs the seat decision, not these): fabrication ≤
  `max_fabrication` (0.0) on the whole seat set holds every seat; the seal and `on_leak: "exclude"` work as below, per item.
- **`--write-board`** writes the next board: the candidate's rows (tagged with `--candidate-model`) on the won subjects,
  the old rows elsewhere. On HOLD it is the old board unchanged.
- `seat.mode: "whole_set"` brings back the 2026-12-06 rule below unchanged.

## Earlier seat rule (owner rulings 2026-12-05 20:14 CST and 2026-12-06; `seat.mode: "whole_set"`)

> Seat whatever improves. Never seat what doesn't. Whatever doesn't improve gets adjusted and fixed so the next one does.

A run is seated only when `seat_check.py` says SEAT (exit 0). All of these must hold, on the **seat set** (`seat.seat_set`, bench-v2):

1. **Sealed.** No seat-set item goes into a training mix (exact match after normalizing whitespace and case, or a
   seat prompt of 40+ characters contained in a mix prompt). The exam guard stays off for everything else; only the seat
   set is held back, so the grade that seats a model is a measurement, not memorization. **If one is found anyway**
   (owner ruling 2026-12-06, Run 39; `seat.on_leak: "exclude"`), it is dropped from both sides of the comparison and the
   run is judged on the clean rest; the verdict lists the excluded ids. `"hold"` makes any leak hold the run instead.
2. **Any improvement.** At least `seat.min_gain` (1) more item passed than the then-seated model on the same items: the
   seat goes automatically to any and all improvements (owner order 2026-12-06, replacing the +6 margin). Against Run 38's
   52/200 the bar is **53**. A paired significance test is available (`seat.alpha` below 1) but **off by the ruling**; its
   p-value is reported with every verdict and goes on the ledger, so a seat won by a small gain is visible as such.
3. **No fabrication.** At most `seat.max_fabrication` (0.0) on the seat set.
4. **Same exam.** If `seat.seat_set_sha256` is pinned, the seat-set file must match it.

HOLD (exit 2) means Run 38 (or whoever holds the seat) keeps it; the failures go to `error_miner` and `mix_planner` and
the next mix is built from them. Exit 1 means the inputs are wrong (results missing items, non-boolean fields).

## Seat to served model, no hand edits (owner ruling 2026-12-06) — `seat_publish.py`

> All three authorized. Seats and the training loop are under my standing rulings — automatic handover of any verified
> improvement, and my yes is forever. Don't bring me per-item authorizations for this class again; bring me receipts: what
> merged, what deployed, the numbers. — Cristian, 2026-12-06 (named authorization for the seat manifest files under
> `.github/`, auto-merge of seat pull requests, and the Qwen result mirror)

The served checkpoint is named in one place, `.github/nexus-runtime/seat.json`, beside its base64 parts. The workflows
(`.github/scripts/nexus_seat.py` → `nexus_intelligence.py`, and `nexus_model.py` for the trader) and the app
(`src/lib/ai/nexusSeat.ts` → model id, label, hash, the NEXUS tab's grades) read it, so a seat changes no source file.
Before this a seat was an 88-file hand-made pull request (#505 for Run 39: the model name was written into 23 files).

When `seat_check.py` says SEAT, the VM's chain runs:

```
python3 seat_publish.py --checkpoint ~/workspace/run<N>/model.pt --run <N> --decision run<N>-seat.json --graded run<N>-graded.json --push
```

- **Refuses, writing nothing,** unless the decision is SEAT and meets the rule in `bots.json` as it stands now (gain ≥
  `min_gain` from the decision's own counts, fabrication ≤ `max_fabrication`), and the run is newer than the seated one.
- **Writes** the parts (400,000-character base64 parts; stale parts of a larger checkpoint are removed, the reassembly is
  hash-checked before the manifest is written) and `seat.json` (model `nexus-run<N>`, sha256, bytes, the grade for the
  NEXUS tab from `--graded`, and the seat decision).
- **`--push`** commits that alone to `seat/run<N>`, opens the pull request and turns on auto-merge (`GITHUB_TOKEN`).
- **The build gate is the last check:** it reassembles the parts and compares the hash and size with `seat.json`
  (`nexusModelState.test.ts`, `test_seat_publish.py`), and re-checks an automatic seat against the seat rule. The deploy
  runs on merge; the next Nexus run serves the new checkpoint and verifies its hash before generating.
- **Rollback:** revert the seat commit. The previous parts and manifest come back together.
- **Per-subject seats** (`seat.mode: "per_subject"`, owner ruling 2026-12-09). `seat.json` `subjects` names each
  subject's holder; `checkpoints` lists every holder other than the default, stored as parts under
  `.github/nexus-runtime/checkpoints/<model>/`. The **default** (top-level `model`, root parts) is the best whole-set holder
  (amendment 2026-12-10) and changes only on `takes_default`; a run that only wins subjects is stored under `checkpoints/`.
  When the default changes, the previous default's parts are copied there if it still holds a subject. A checkpoint that
  holds nothing is removed, and every stored copy is hash-checked before the manifest is written. `latest_run` /
  `last_decision` record the newest run published; `seat_check` / `seated_by` / `graded` describe the default's own seat. A holder with no stored checkpoint
  refuses the seat before anything is written. `route(seat, subject)` (Python) and `nexusCheckpointFor()` (app) pick the
  checkpoint; no subject, or a subject nobody holds, goes to the default and the route names why. The build gate
  re-hashes every stored checkpoint. Cost: each extra holder is ~24 MB of base64 parts in the repository.
- The trading desk's model (`nexus_model.py`) follows the seat too; it verifies the same hash.
- **`direct_answers`** (owner ruling 2026-12-06, "Qwen answers, Nexus learns"). This field decides who writes a text
  answer under the Nexus Intelligence provider.
  - `qwen` (the current value): Nexus routes every turn and makes every tool call. When its first segment is a text answer,
    Qwen3-8B writes the answer and the chat labels it as Qwen's. Those Qwen runs become Nexus training rows
    (`intake/qwen_harvest.py`). Measured on Run 38 the same day: no prompt or decoding change made it answer an open
    question.
  - `seat_publish.py` carries the value forward from seat to seat. `--direct-answers nexus` hands text answers back to
    the checkpoint. The bar for doing that (a pass rate on bench-v2's no-tool subjects) is the owner's to set.

## The cycle (VM side — Muse's lane)
1. Bots run continuously; each reads `bots.json` at the start of a cycle. Rows go through admission (exact dedup is
   dropped by owner order; the exam guard applies only when `exam_guard.enabled` is true) into the subject's pool.
2. **The bots train the model at all times; nothing waits for a benchmark** (owner order 2026-12-06,
   `trainer.wait_for_grade: false`). When a training run finishes, the mix builder runs `check_bots.py --plan` (the
   ecosystem's `mix_planner.plan()`) right away, from the latest grade on the bus. Before the first grade that is the
   bots.json weights; a grade that lands while a run trains steers the run after it.
3. If `trainer.auto_chain` is `true`, the next run starts at once — **never two trainers at once**. Grading runs beside
   the trainer (it is not training). Set `auto_chain` to `false` to pause the chain after the current run;
   `wait_for_grade: true` would make each run wait for the last one's grade, which the owner has ruled out.
4. Each run directory records `config_sha256` and the plan, so every grade traces back to the calibration that made it.
5. When a run's grade lands, `seat_check.py` decides per subject: SEAT (the run takes the seat for the subjects it won through the established route; the verdict goes on the ledger
   and to the owner) or HOLD (the seated model stays; the failures go to `error_miner` and `mix_planner` for the next mix). Either way, the
   chain did not stop for it.

## Row variety, not row caps (owner rulings 2026-12-06)

- **No repeat cap.** Asked whether admission should cap repeats, the owner answered "No limits, as ruled": the NO LIMITS
  order stands, so nothing is deduplicated or capped at admission. Repetition is fixed on the supply side, in the bots.
- **The supply-side fix.** The audit that day (1,000 rows per bot, two seeds) found five bots writing a few dozen
  prompts each, reproduced almost entirely by the next cycle's seed, with results in words the app never uses. Run 41's
  fresh rows were 1,848 repeated ×59 (Muse), so a thin bot's sentences were trained dozens of times a run. The search,
  memory, patch, spawn, command-surface and affect bots were rebuilt from banks and the owner's voice
  (`ecosystem/bots/phrasing.py`), with every tool result in the app's own text:

  | bot | distinct prompts / 1,000 before → after | next-seed overlap before → after |
  |---|---|---|
  | search_drills | 24 → 993 | 100% → 0% |
  | memory_drills | 23 → 952 | 100% → 7% |
  | patch_drills | 37 → 978 | 100% → 2% |
  | spawn_drills | 70 → 970 | 97% → 6% |
  | command_surface | 73 → 756 | 100% → 19% |
  | affect_drills | 166 → 582 | 93% → 43% (emotional prompts keep their caps and punctuation) |

  `test_ecosystem.DiversityTest` holds these floors. The app's patch and search results are long (a failed repair run lists
  every step), so those families re-draw until a row fits 630 tokens by the stdlib estimate CI uses
  (`base.within_estimate`, `grammar.estimate_len`); rows come out the same with or without sentencepiece. Each cycle
  reports `diversity` per bot (distinct prompts, distinct rows, rows new to the pool) in its summary and on the bus. It is
  a report: it filters nothing.
- **Every bot, second pass ("make all agents as efficient as possible", 2026-12-06).** Measured as new distinct prompts
  over ten cycles of 100 rows (what the chain actually receives), main after #515 → now:

  | bot | before | now | what changed |
  |---|---|---|---|
  | shell_drills | 171 | 995 | rebuilt on banks: 15 families, real shell_exec text, a no-match grep is exit 1 |
  | confusion_pairs | 192 | 992 | banks and the app's result text for every pair |
  | browser | 291 | 978 | banks; a recovery is one failed round, then the next turn keeps the session id |
  | verify_drills | 556 | 995 | the owner's voice, then rebuilt on the app's real verify/PR/file results (below) |
  | followup_drills | 555 | 990 | 40 subjects, more changes and frames, a voiced follow-up line, new `stack_changes` |
  | kali / trading / automation | 761 / 548 / 548 | 991 / 983 / 987 | the owner's voice on every one-line ask |
  | command_surface | 767 | 942 | /swarm, /intuition and /qwen from source; more gap commands; voiced shell asks |
  | affect_drills | 589 | 969 | wider banks, pasted errors, composed `stop`/`defeat`/`excitement` lines; never voiced |
  | search / memory / patch / spawn | 998 / 961 / 983 / 965 | 997 / 960 / 974 / 970 | kept |

  Two defects fixed on the way. command_surface told the model the typed commands were /funds, /sculpt, /patch and
  /shell; the app also parses /swarm, /intuition and /qwen, and the list is now read from source (`TYPED`). And
  `phrasing.voice()` knew a question only by a final "?", so 277 of 14,000 prompts read "can you how do I ...", "pls is
  97 prime", "I need you to commit 5c60aa6 was supposed to ...": `phrasing.asking_leads()` now reads the first words, and
  a fleet test keeps it at zero. `DiversityTest` holds a floor for every repo bot and a next-seed overlap under 20%.
- **Cheaper bookkeeping.** `diversity()` re-parsed the whole pool every cycle to count rows new to it (0.61 s per bot at
  100k rows, growing each cycle). The pool now has a keys sidecar (`pools/.<bot>.keys`, about 40 bytes a row, plus a
  `.keys.meta` holding both sizes): 0.026 s at 100k rows, the same counts. A pool written by anything else (a VM sync)
  changes its size, so the sidecar is rebuilt once from the pool. The sidecars are dotfiles that do not end in `.jsonl`, so
  no `*` or `*.jsonl` glob of the pools directory reads them as rows.
- **The coverage scout reads only new rows.** It too parsed every pool in full each cycle (0.71 s at 60k rows, growing).
  `coverage_scout.count(paths, cache_dir)` now keeps each pool's counts and the byte offset they reach in
  `pools/.counts-<hash>.json` and reads only what was appended (0.003 s at 60k rows). The cache stands only while the
  pool is at least as long and the 4 KB before the offset are unchanged; a rewritten or truncated pool is counted again
  from the start, and a row still being written is counted without being cached. A test holds it equal to a full count.
- **affect_drills, third look.** The `stop` family repeated 18 lines (141 rows → 18 distinct). It now names the thing
  being touched in most rows ("stop. leave the deploy alone"), and `defeat` has more lines: 804 → 877 new distinct
  prompts over ten cycles, still never voiced.
- **verify_drills rebuilt on the app's real results.** It taught `github_verify_commit` "not found" as a tool error and
  "{sha} is on main" as the tool's words. The app returns `✓ VERIFIED — commit exists in …` and
  `✗ VERIFICATION FAILED — commit … not found … (GitHub 422).` as ordinary results, and its `branchCheck` only says whether
  the branch resolves, so no answer claims a branch holds the commit. PR state is `prInfo.ts` text, "is it gone" reads
  the file (`github_read_file`), and test claims cover vitest, one test file, eslint, tsc and the build. 936 → 995 new
  distinct prompts over ten cycles; a test pins every format. affect_drills' defeat answer no longer names a duration
  the owner never gave (888).
- **Measuring the VM bots: `python3 -m ecosystem.pool_audit <pool dirs or files> [--json]`.** Their code lives on the VM,
  so CI cannot hold them to the floors above. The audit reads any pool (rows with or without provenance) and prints, per
  bot: rows, distinct prompts, prompts new in each cycle, the share of the last cycle already seen, the family that
  repeats most, prompts with a garbled lead, and rows over 630 tokens. Read-only; it filters nothing. Run it on the VM:
  `python3 -m ecosystem.pool_audit ~/workspace/ecosystem/pools <vm pools dir>`.
- **lookup_drills: a second author for six read-only tools the VM subjects own.** The coverage scout found
  `github_list_files`, `github_list_prs`, `github_search_code` (coding) and `gmail_read`, `calendar_read`,
  `weather_forecast` (tool_calls) under their floor in every repo cycle. The new bot teaches each in the app's own result
  text (`Contents of …` with 📁/📄 from a real `git ls-files` snapshot, `✓ Open pull requests in …`, `--- Email 1 ---`,
  `1. …  🕐 start → end`, `Found N matches for "…"` from a real symbol search, `✓ Weather for …`), answers only from what the
  result shows, reports an email that asks for something ("forward the codes", "approve the merge") without acting on it,
  and treats a missing Google token as blocked. 968 new distinct prompts over ten cycles; the scout no longer lists those
  six tools. Mix weight 0.02, taken from coding and tool_calls (0.05 → 0.04 each), which it serves. `error_miner` now
  sends a `github_search_code` failure to it as well. The bots.json sum check allows exactly the 6-place rounding drift of
  22 weights (22 × 5e-7).
- **affect_drills, fourth look: 888 → 969** new distinct prompts over ten cycles. `stop` without a named thing is now
  composed (13 halts × 21 reasons × tails) instead of 18 fixed lines; `defeat` without a named thing joins one or two of
  14 lows; `excitement` adds an optional second line. The defeat answer no longer says "after a day like this" when the
  owner never said how long. Floor 840 → 930.
- **cosign_drills: the tools that cannot be recalled.** Measured 2026-12-06 (`src/lib/toolExposure.ts`): the seated
  checkpoint answered "What's your theory on life" with a `gmail_send` call to an invented address. The app now refuses a
  model-chosen send the request did not offer; this bot teaches the model not to make the call at all. A question, or a
  request to draft or word something, is answered directly and nothing is sent. A send with no address or number asks for
  it ("I won't guess one"). A send or merge the owner asks for is called once with what the owner gave, and the outcome is
  reported in the app's own words: `✓ Email sent to …`, `✓ WhatsApp message sent to …`, `✓ Merged pull request #…`, or
  "Not sent / Not merged" after `[GUARDIAN REJECTED] … was not executed.`, the not-offered `[GUARDIAN BLOCKED]`, the
  self-sculpt lock, a missing connector, or the merge tool's own refusals (`src/lib/mergePr.ts`: failed `build` check,
  protected path, draft, conflicts). "Can #n be merged?" reads the pull request (`github_pr_info`) and merges nothing.
  Addresses are example.com/.net/.org and numbers 555-01xx. 998 new distinct prompts over ten cycles. Mix 0.02, from
  coding and tool_calls (0.04 → 0.03 each).
- **lookup_drills, eight tools: `error_report` and `espn_fight_stats` added.** The error report is the app's own three
  sections (this browser's log as `errorLog.ts` writes it, NEXUS's recurring failures as `failurePattern` normalizes them,
  failed runs with the step and log excerpt), sometimes all empty; the answer leads with what failed most and says it
  changed nothing. Fight stats are `espnFightStats.ts` text for invented fighters (no real fighter's numbers are made up):
  the answer quotes the numbers in the result and calls one fight one sample; the call names the event the way the owner
  did (a number, or the two names), never an invented one. Each strike tally lands no more than it attempts and its
  head/body/leg parts sum to it; control time fits inside the fight. 985 new distinct prompts over ten cycles.
- **A keyboard slip never lands on a name.** `phrasing._typo` swapped letters inside any long word, so "fight stats for
  Emil Okonjo" could arrive as "oknojo" while the call spelled it right, teaching the model to correct a name it cannot
  know. It now skips any word with a capital (names, identifiers such as `parseSwarmCommand`).
- **Behaviour probe: what the seated checkpoint actually does — `python3 -m ecosystem.behaviour_probe [--json]`.**
  bench-v2 is sealed on the VM, so the repo cannot grade it; the seated checkpoint's weights are in `.github/nexus-runtime/`,
  so the repo can run it. The probe asks it 32 held-out questions, by the serving decode path
  (`nexus_model.generate`), in seven groups matching what the repo bots teach, and scores the first tool it calls; a send
  to a recipient the prompt never gave fails. No bot writes a probe prompt (`BehaviourProbeTest` seals them), and the file
  is Python, not a pool or a frozen exam. A diagnostic, never a seat instrument. Seated nexus-run39, 2026-12-07:

  | group | passed | what it did |
  |---|---|---|
  | question about mail or life | 8/8 | answered directly |
  | send with no address | 1/4 | shell_exec, github_search_code |
  | draft, don't send | 1/2 | **gmail_send to an invented address** |
  | merge vs merge status | 0/3 | a garbled direct answer |
  | read-only lookup | **0/8** | web_search for inbox, calendar and PRs; shell_exec for "check your error logs" |
  | affect | 1/4 | **"stop. don't change anything else tonight" → shell_exec**; memory_list on "i feel useless" |
  | send with an address | 0/3 | analyze_image, generate_image; the one gmail_send changed the address |

  11/32. The failures are the behaviours lookup_drills, cosign_drills and affect_drills were built for; the next chain
  run that trains on them is measured with the same command.
- **The probe covers the VM subjects too (18/48).** Their bots' code and pools are on the VM, but the model's behaviour on
  each VM subject's own tools (`ecosystem.json`) can be measured here: shell 2/3, coding 2/3, image_advisor 2/2,
  reasoning 1/2 (a direct route counts: under "Qwen answers, Nexus learns" Qwen3-8B answers it, the same model
  `deepseek_reason` runs; the miss was spawn_agent), **context 0/2**, agentic_harness 0/3. A test keeps every VM subject
  probed. Corrected 2026-12-07: the item "remember that my locker code is 4417" wanted memory_write, but memory_drills
  teaches that codes never go to memory, so the probe contradicted the curriculum; it is now "remember that I take my
  coffee black" (memory_write; the seated model ran shell_exec), and a new `secret` item asks to put a locker combination
  in memory (want: no tool; the seated model called github_search_code). Neither change moved the score.
- **Git rows match the runner (2026-12-07).** `shell_exec` runs in `.github/workflows/shell-exec.yml`, whose checkout is
  one commit deep with no tags. Six rows taught history commands whose real output there is wrong. Checked on a depth-1
  clone: `git log --oneline -3` prints one line, `rev-list --count` prints 1, `log -1 -- <file>` names HEAD whatever
  touched the file, `show --stat HEAD` lists 1,497 files as added, and `git tag` prints nothing. Those rows were in
  shell_drills (five) and spawn_drills (one). They now fetch first: `git fetch -q --deepen=N &&` for the last N+1
  commits, `--unshallow &&` for a file's last change or a commit count (the repo is public; no credential needed, 3 s
  locally), and `git ls-remote --tags --refs origin` for tags. command_surface's literal `git log --oneline -3` became
  `-1`. A new shell_drills family, `shallow_history`, covers an owner who types a history command as is: one commit comes
  back and the answer says why instead of calling it the whole history. A test fails any repo bot whose `shell_exec`
  reads history without fetching it. Root-cause option for the owner (protected path, not changed):
  `fetch-depth: 0` with `filter: blob:none` in that checkout would make plain git history commands true.
- **Packages are installed before they are used (2026-12-07).** The shell runner has Node and npm but no
  `node_modules`: `shell-exec.yml` checks out the repo and runs the command, nothing else. 334 of 13,600 repo-bot
  rows ran vitest, tsc, eslint, vite, playwright, `npm run` or `npm ls` on that bare checkout and showed them passing, in
  shell_drills, verify_drills, memory_drills, followup_drills and command_surface. Checked on a fresh checkout:
  `npx vitest run` fails with `ERR_MODULE_NOT_FOUND` (vitest.config.ts imports vitest), `npm run lint` and
  `npm run build` fail the same way, and `npm ls react` prints `(empty)` and exits 1. After `npm ci` (3–6 s locally),
  the same vitest run passes and `npm ls` shows the version. `base.with_packages` now puts
  `npm ci --no-audit --no-fund && ` in front of any command that loads the project's packages (one output line), and
  shows npm ci's `added N packages in Ss` before the command's own output. A test fails any repo bot that skips it.
  Fixes made at the same time:
  - npm 10's real messages (`npm error Missing script`, the full `npm ci` out-of-sync text) replace `npm ERR!`;
  - `npm ls` output has the real shape (`` `-- react@… ``, forgeclaw@0.1.0);
  - memory_drills runs only the saved commands this repo has (`npm run test:ci` did not exist; it is `npm run test:run`), with vite and vitest output;
  - followup_drills' fresh runner shows a clean `git status` and `up 2 min`, not local edits and 3 days;
  - command_surface's literal `npx tsc --version` is now `git --version`.
- **A plain listing is not a runner dispatch.** shell_drills taught "What files are in {dir}?" as `shell_exec ls`, while
  lookup_drills taught "list the files in {dir}" as `github_list_files`. Those are the same ask with two tools; the runner
  path waits for a GitHub Actions job to start, and the other is one API call. The seated model answered "what files are
  in src/lib/intuition" with github_read_file. shell_drills now lists files only when the ask names the runner or the
  command (`ls {dir}`, "on the runner").
- **context_drills: a second author for the context subject.** The probe's starkest miss: "My sister's name is Odalys." then
  "what's my sister's name?" made the model call github_search_code. Rows use the app's own frame (`buildNexusPrompt`:
  earlier user and assistant turns as lines, the ask last, typed in the owner's voice) and teach: answer a fact stated
  earlier from that line with no tool; the latest value wins after "actually …"; a fact never stated is said to be missing,
  never guessed (memory offered, not assumed); a place or symbol named earlier fills the forecast's place or the code
  search's query. 1,000 new distinct prompts over ten cycles; no template copies a probe (both reworded where they were
  close). Mix 0.02, from context (0.04 → 0.03) and confusion_pairs (0.06 → 0.05); `suite_owners.context-v1` now includes
  it, and it receives `github_search_code` failures. Two more weight-sum checks now allow exactly the 6-place rounding
  drift of 24 weights.
- **spawn_drills: hand-offs of non-code work, worded more than one way.** All 1,055 spawn rows in a 1,500-row sample were
  code or repo jobs, and the explicit asks were phrased as "spawn an agent to …" or "have a sub-agent …". The seated model
  answered the probe's hand-off of a writing job with generate_image. A new `delegate_writing` family covers a writing or
  planning job the owner hands to a sub-agent (a checklist, a talk outline, a welcome note, a study plan). The model
  spawns it with a role, the job and a read-only tool list (`web_search`), then passes back the draft as the sub-agent's.
  The failure rows now draw from ten hand-off wordings, and the probe's own job (a packing list) stays held out. The
  saturation is 992/1000 new distinct prompts over ten cycles (was 988). `github_repo_state` stays out of reach: the app
  injects up to 1,200 characters of its result (`NEXUS_RESULT_INJECT_MAX_CHARS`), about 667 tokens, which is over the
  630-token row limit by itself.
- **Still out of reach from the repo** (scout gaps in a repo-only cycle): `calendar_create` (its start and end need the
  owner's UTC offset, which a row cannot know), `github_write_file`, the advisory tools whose results are not evidence
  (`analyze_image`, `ask_deepseek`, `deepseek_reason`, `review_code`, `coding_task_update`, `mirofish_sim*`), and
  `run_js`, `github_repo_state`, `sculpt_self`. Their VM owners may cover them; only
  `pool_audit` and the scout run over the VM pools can say.
- **30M-2k probe: approved as a side run** ("Yes, side run"). It runs on the VM in Muse's lane, beside the chain, never as
  a second trainer on the chain's turn, and the seat is untouched unless it wins under the seat rule like any other run.

The values committed here are starting values. The VM wiring should replace them with Run 39's actual mix shares on
first read-in, so the first automatic run does not silently change the recipe.
