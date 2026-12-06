# Nexus bot ecosystem

Owner order 2026-12-06: a bot for every subject, training Nexus constantly, all working as one connected system. This
directory holds the bots that live in the repo, the wiring that connects them to each other and to the VM bots, and the
bus they talk through.

## The bots

**Subject bots** each write training rows for one subject. Seven run on the VM (Muse's lane); six live here.

| Bot | Where | Teaches |
|---|---|---|
| shell, coding, agentic_harness, reasoning, tool_calls, context, image_advisor | VM | their subjects (built Dec 4) |
| `browser` | repo | multi-step flows in browser_run's real actions; **stop and report** at SSN / signature / I-9 / fee pages; never types a password; recovery after a failed step; browser vs http_fetch vs web_search vs deep_research |
| `kali` | repo | **scope first**: no scan without a stated, authorized scope; out-of-scope targets refused; nmap / gobuster / enum4linux / searchsploit recon and enumeration; reading output honestly; missing-tool failures |
| `trading` | repo | market lookups, order book, balance, "did it fill?" honesty, owner price input, settling only from Kalshi's result; approve / place / settle / add money are owner-only. **Writes no funds_propose rows**: proposal numbers follow the desk's own conventions |
| `automation` | repo | dispatched means queued, not done; check before reporting; name the broken step; cron cadence drift; prove a channel records before reading its silence; publish a site and verify it is built |
| `command_surface` | repo | what you can type and exactly how, which commands are owner-only, and which do not exist. **Every fact is read from the app's source each cycle** (FUNDS_USAGE, the /sculpt, /patch and /shell parsers), so it cannot teach a stale command |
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

- **The six repo bots write synthetic rows from templates.** Kali and browser have almost no real records, so their rows
  start synthetic, as the program plans. Real traces should replace them as real work gets journaled.
- **Nothing here has trained a model yet.** The rows validate against the grammar and the tool schemas, but whether they
  raise scores will show only when the first chain run that includes them is graded.
- **The steering and error gains are starting values, not tuned.** They are the `FOCUS_GAIN`, `GAP_GAIN` and `FAIL_GAIN`
  constants and `steering.error_gain`.
