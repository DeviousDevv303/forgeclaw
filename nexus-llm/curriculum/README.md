# Nexus curriculum control — per-subject bots, automatic chain

**Owner order, 2026-12-06:** option A. One bot per subject writes training rows continuously; training runs chain
automatically, one after another; each bot is calibrated at will through `bots.json`. This adds automatic chaining as a
trigger for moving weights (amending the 2026-12-05 two-trigger ruling). **Seating a checkpoint still needs the owner's
word** — the chain trains and grades, it never seats.

## Files
| File | Purpose |
|---|---|
| `bots.json` | The control panel. Edit it (GitHub web/phone is fine); the next cycle picks it up. |
| `check_bots.py` | Validates `bots.json` and plans the next run's rows. Stdlib only. Exit 1 = the loop must not use the config. |
| `test_check_bots.py` | `python3 -B -m unittest discover -s nexus-llm/curriculum -p "test_*.py"` |

## Calibrating a bot
| Field | Effect |
|---|---|
| `enabled` | Bot on/off. Off = writes nothing and gets no share of the mix. |
| `rows_per_cycle` | Rows the bot proposes per cycle (before admission). |
| `mix_weight` | Its share of the bot part of the next mix. Enabled bots must add up to 1.0. |
| `max_tokens` | Length limit for its rows. Must fit the preset's context (read from `loop-tree/train/model.py`, ctx − 10). For long rows, switch `trainer.preset`: `small-copy-ind-1k` (rows up to 1014), `small-copy-ind-2k` (up to 2038), `nexus-30m-2k` (bigger model, up to 2038). The checker names the preset that fits. A preset switch starts that run from scratch. |
| `focus` | Free-text emphasis for the bot's authoring. |

Global: `trainer.*` (preset, steps, lr, batch, warm start, `total_rows` — `null` = no row budget, the run trains the
full admitted pool and `mix_weight` becomes each pool's sampling weight; a number = a row budget split by weight — `base_share` = rehearsal of the prior mix against
forgetting), `steering.failed_lane_boost` (multiplier for lanes that failed the last grade, 1 = none), `steering.max_bot_weight`
(`null` = no cap; set a fraction to cap any one bot). `exam_guard.enabled` must be `true` — frozen exam items never enter training
(program law §3.1); the checker rejects any config that turns it off, and checks every listed exam file exists.

## The cycle (VM side — Muse's lane)
1. Bots run continuously; each reads `bots.json` at the start of a cycle. Every row goes through admission
   (exam-leakage guard against `exam_guard.frozen_exams`, `max_tokens`) into its subject's pool.
2. When a training run finishes and is graded, the mix builder runs
   `check_bots.py --plan --failed <lanes that failed the grade>` and builds the next mix from the pools.
3. If `trainer.auto_chain` is `true`, the next run starts — **never two trainers at once**. Set it to `false` to pause the
   chain after the current run.
4. Each run directory records `config_sha256` and the plan, so every grade traces back to the calibration that made it.
5. A run that beats the incumbent on every frozen exam is reported; it is seated only on the owner's word.

The values committed here are starting values. The VM wiring should replace them with Run 39's actual mix shares on
first read-in, so the first automatic run does not silently change the recipe.
