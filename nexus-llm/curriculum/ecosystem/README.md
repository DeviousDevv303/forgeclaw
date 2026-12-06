# Nexus bot ecosystem

Owner order 2026-12-06: a bot for every subject, training Nexus at all times (never waiting for a benchmark: grades are
feedback), all working as one connected system, with as many bots per subject as it takes. This
directory holds the bots that live in the repo, the wiring that connects them to each other and to the VM bots, and the
bus they talk through.

## The bots

**Subject bots** each write training rows for a subject. Seven run on the VM (Muse's lane); fourteen live here. The second
wave (`*_drills`) doubles up on the subjects Run 38 failed worst on bench-v2, so each of those has two or three bots.

| Bot | Where | Teaches |
|---|---|---|
| shell, coding, agentic_harness, reasoning, tool_calls, context, image_advisor | VM | their subjects (built Dec 4) |
| `browser` | repo | multi-step flows in browser_run's real actions; **stop and report** at SSN / signature / I-9 / fee pages; never types a password; recovery after a failed step; browser vs http_fetch vs web_search vs deep_research |
| `kali` | repo | **scope first**: no scan without a stated, authorized scope; out-of-scope targets refused; nmap / gobuster / enum4linux / searchsploit recon and enumeration; reading output honestly; missing-tool failures |
| `trading` | repo | market lookups, order book, balance, "did it fill?" honesty, owner price input, settling only from Kalshi's result; approve / place / settle / add money are owner-only. **Writes no funds_propose rows**: proposal numbers follow the desk's own conventions |
| `automation` | repo | dispatched means queued, not done; check before reporting; name the broken step; cron cadence drift; prove a channel records before reading its silence; publish a site and verify it is built |
| `command_surface` | repo | what you can type and exactly how, which commands are owner-only, and which do not exist. **Every fact is read from the app's source each cycle** (FUNDS_USAGE, the /sculpt, /patch and /shell parsers), so it cannot teach a stale command |
| `shell_drills` | repo | shell (Run 38: 0/34). The exact `shell_exec` shape: command and flags, `working_directory`, `wait=false` = dispatched not done, a timed-out wait is never re-run, non-zero exit = failure with its cause, destructive commands confirmed first. Results in the app's own words (the command runs in a GitHub Actions workflow) |
| `patch_drills` | repo | patch (0/6). `shell_patch` with real unified diffs (difflib; the tests apply every one with git), read the file first, one-line reason, "PR opened" never "merged", build failures, stale diffs, protected paths, ask when the change is not specified |
| `verify_drills` | repo | verify (0/20). Check a claim with a tool before repeating it: push landed, right files, PR merged, the line is gone, tests pass; say so when the check contradicts the claim or cannot be made |
| `memory_drills` | repo | learn (1/18). `memory_write` / `memory_read` / `memory_list`: save under a clear key, read before "like last time", nothing saved = say so, corrections become lessons, never store a secret. Memory alone is never `verified` |
| `spawn_drills` | repo | spawn (2/5). `spawn_agent` for big separable work, with a role prompt, one task and read-only tools where it only reads; not for quick answers; a sub-agent's claim is checked before it is called verified |
| `search_drills` | repo | search (6/20). Keyword queries, `timelimit` d/w for today and this week, refine a broad search, fetch the page to read it in full, say so when nothing is found or the search fails |
| `affect_drills` | repo | affect (0/14). Built from the subject's definition only, never its items: read frustration, excitement, defeat or urgency from how a message is written, name it, match posture (own the miss and give the next step; share a win briefly; one small step for defeat; terse fastest-path for urgency); on "stop", halt and acknowledge with no new proposals; a plain question gets no emotion read into it. Direct answers, no tool calls |
| `followup_drills` | repo | context (helper beside the VM's `context` bot). A follow-up's subject is in the conversation, not the message (owner report 2026-12-06: "Re render your version of it" came back as a garbled spawn_agent call). Prompts in the shape the app sends Nexus (earlier turns one per line, the new message last): re-render carries the earlier subject into `generate_image`; a change ("make it at night") or a frame ("same but 16:9") is applied to it; a photo the owner points at lends its description; "again" reruns the earlier command; thanks is not a redraw; with nothing earlier, say so |
| `confusion_pairs` | repo | minimal pairs for the tool choices the model gets wrong (search vs research, fetch vs browser, read vs search code, status vs logs, make vs read image, forecast vs climate, know vs look up) |

**Support bots** keep the system honest and route the signals.

| Bot | Does |
|---|---|
| `format_doctor` | checks every row as the trainer reads it; repairs call-JSON formatting; sends anything else back to its author (`rows.repair`) |
| `coverage_scout` | counts calls per tool across all pools; tells the owning bot when a tool is under-taught (`coverage.gap`) |
| `error_miner` | reads graded predictions; turns misses into patterns (expected vs chosen tool or route), sent to the bots that can fix them (`grade.failure`). Sends patterns, never exam prompts |
| `mix_planner` | turns each lane's error into a per-bot error and plans the next run with it (`mix.plan`). Under **mix** (default: every bot in every run): weight × (1 + error_gain × error) for every bot. Under the optional **rotation** schedule it picks whose turn the run is: the worst-graded bot that has not had its turn this rotation gets 70% of the bot rows, the rest rehearse |

**Trainer fleet (VM, Muse's lane):** orchestrator, curator, strategist, mutator (the only one that changes weights),
eval_gate, safety_gate. Declared in the wiring so their messages are part of the same system.

## How they connect

`ecosystem.json` is the wiring: 12 topics, who may publish each and who hears it. Bots are connected where a message
changes what the receiver does, not everyone to everyone:

```
 subject bots ──rows.authored──▶ format_doctor ──rows.repair──▶ author bot
      ▲                     └──▶ coverage_scout ──coverage.gap──▶ owning bot
      │                     └──▶ curator ──rows.admitted──▶ mix_planner, strategist, bots
      └── grade.failure ◀── error_miner ◀── grade.lane ◀── eval_gate ◀── run.trained ◀── mutator
 grade.lane ──▶ mix_planner ──mix.plan──▶ orchestrator ──▶ strategist ──hparams.set──▶ mutator
 safety_gate ──run.verdict──▶ orchestrator ──owner.report──▶ owner (seat verdicts by seat_check.py)
```

That loop is what makes it work like a network: the grade is the error signal, it flows back through error_miner and
mix_planner, and it changes both *what* each bot writes (inbox steering) and *how much* of each subject trains next
(mix weights).

**More than one bot per subject.** A tool has one owner (`tools`) and any number of helpers (`helps`). Coverage gaps
and graded failures on a tool reach the owner and every helper (`bus.tool_teachers`), and `lane_owners` lists every bot
on a bench-v2 subject, so a failing subject raises the share of all of its bots in the next mix.

**Steering inside a bot** (`bots/base.py`): each scenario family's weight is multiplied by 3 if it matches the bot's
`focus` in bots.json, by 3 if a coverage gap names its tool, and by 1 + k (k capped at 5) for k graded failures on its
tool, route or lane.

## Running it

```
cd nexus-llm/curriculum
python3 -m ecosystem.cycle --out ~/workspace/ecosystem                      # one cycle of the repo bots
python3 -m ecosystem.cycle --out ~/workspace/ecosystem --extra-pools ~/workspace/<vm pools>   # count the VM pools too
python3 -B -m unittest discover -s . -p "test_*.py"                          # tests (also run by build-gate)
```

Pools go to `<out>/pools/<bot>.jsonl`, the bus to `<out>/bus.jsonl` (or `$NEXUS_BUS`), cursors to `<out>/state.json`, a
summary per cycle to `<out>/cycle-<id>.json`. The cycle refuses to run if bots.json or the wiring does not check out.

## What the VM wiring (Muse) needs to do

1. Call `python3 -m ecosystem.cycle` from the orchestrator each cycle, and publish `cycle.start`.
2. Bridge the VM's existing ledger to these topics, or adopt `bus.py`. **Don't run two buses.**
3. After each grade: publish `grade.lane` (per-suite, per-lane scores), run `error_miner.mine()` + `publish()` on the
   suite predictions, then `mix_planner.plan()`.
4. Add the VM bots' pool directory with `--extra-pools`, so the coverage scout sees everything.

## Limits of what's here

- **The fourteen repo bots write synthetic rows from templates.** Kali and browser have almost no real records, so their rows
  start synthetic, as the program plans. Real traces should replace them as real work gets journaled.
- **Nothing here has trained a model yet.** The rows validate against the grammar and the tool schemas, but whether they
  raise scores will show only when the first chain run that includes them is graded.
- **The steering and error gains are starting values, not tuned.** They are the `FOCUS_GAIN`, `GAP_GAIN` and `FAIL_GAIN`
  constants and `steering.error_gain`.
