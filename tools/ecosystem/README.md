# Ecosystem staging: supervision bot (office #6, live mode)

`supervision_bot.py` is meant to live at `~/workspace/ecosystem/supervision_bot.py`. That workspace
was not reachable from the session that built it, so it is staged here, unregistered.

To install (owner or regulator, on the machine that holds the ecosystem):

1. Copy `supervision_bot.py` into `~/workspace/ecosystem/`, then run `python3 supervision_bot.py --check`
   there. It must print `PASS`.
2. Add it to `ROSTER.md` as office #6 (monitor), mode `live`.
3. Add its stage to `loop_driver` stage coverage.
4. Compare the record fields it appends to `cycles.jsonl` (`cycle_id, office, actor, mode, registry, ts, kind, ...`)
   with the ledger schema used there. That schema was not available to the builder, so this check is still open.

Data flow:

    ForgeClaw  Settings → EXPORT STEP LEDGER  →  forgeclaw-step-ledger.json
    supervision_bot.py --ledger forgeclaw-step-ledger.json --cycles cycles.jsonl --directives-out directives.json
    directives.json  →  app directive channel (localStorage `forgeclaw_supervision_directives_v1`)

The last hop is an operator hand-off today, because there is no live transport yet. See the
"Honest limits" section in the bot's docstring and the header of `src/lib/supervision/steering.ts`.
