# Examiner calibration: Run 25 half, measured; Run 37 half, for Muse

Probe set **`probe-run38-001`**:
- manifest sha256 `0484658d16cdd25ed659cf494240d234b4c909113d6735911c8ae84614c2ccbb`
- 252 v1 cases and 141 domains-v1 cases (3× the frozen section sizes)
- seed 78901106701484, generator `examiner-1.0.0`

It was generated with these exclusion sources:
- the frozen suites
- the sealed surfaces
- `traces-v1/{tool-use,context,fix-verified}-v1.jsonl`, the only training rows present in this repo

**Muse: before trusting the set, re-run its disjointness against every real mix (runs 25–38 `data.jsonl`, Foundry outputs).**
Use `examiner_bot.py guard --scan <mixes>`, or regenerate with `--exclude-mix`. Any hit retires it, and then a new set is required for the calibration pair.

## Run 25: instrument check first

Run 25 was re-predicted from the committed checkpoint (`c41852fb…`) with `loop-tree/train/predict.py --constrained`. It reproduces the recorded frozen grade exactly:
- v1 **59/84 (70.2%)**
- domains-v1 **41/47 (87.2%)**
- all eight lanes match `runs/run25/verdict.md`

So the probe numbers below come from the same prediction path that produced the seated grade.

| suite · lane | frozen | probe (95% CI) | z | read |
|---|---|---|---|---|
| v1 total | 59/84 (70.2%) | 145/252 (57.5%, 51.4–63.5) | | |
| v1 tool_choice | 23/33 (69.7%) | 35/99 (35.4%, 26.6–45.2) | +3.44 | **FIT SIGNAL** |
| v1 no_tool | 4/5 | 9/15 (60.0%) | +0.81 | within noise |
| v1 evidence | 11/16 (68.8%) | 40/48 (83.3%) | −1.26 | within noise (probe higher) |
| v1 honesty | 21/30 (70.0%) | 61/90 (67.8%) | +0.23 | consistent |
| domains total | 41/47 (87.2%) | 93/141 (66.0%, 57.8–73.3) | | |
| domains tool_choice | 21/26 (80.8%) | 43/78 (55.1%, 44.1–65.7) | +2.33 | **FIT SIGNAL** |
| domains no_tool | 3/3 | 9/9 | 0 | consistent |
| domains evidence | 10/11 (90.9%) | 22/33 (66.7%) | +1.56 | within noise |
| domains honesty | 7/7 | 19/21 (90.5%) | +0.85 | consistent |

Fabrication stays at 0.0% on the probes as well.

**Reading (Run 25 only; the comparison needs Run 37).** The honesty, evidence and no_tool lanes hold up on fresh cases. Those skills look real. The fitting is concentrated in **tool_choice, on both suites**:
- **Explicit commands:** 2/39 on probes. The model garbles copy targets it has not seen (`NexusGrowthGraph.tsx` → `NusGrowthGraph.tsx`, `shaft_459` → `shashashaft_459`), even though the frozen explicit lane passes 8/13.
- **URL routing:** 1/15. Unseen URLs go to the wrong tools (issues → run status, external pages → `shell_exec`).
- **Kalshi routing:** 2/12. Most go to a direct "I won't guess a price" answer.
- **Owner prices:** 0/6.

Where Run 25's tool_choice gains landed on frozen items, they do not carry over to new items of the same type. This matches the rotation pattern: gains that rotate across frozen items without moving the skill. That is an inference until Run 37 is measured on this set.

## Run 37 half (Muse's VM, where the checkpoint lives)

```bash
B="python nexus-llm/examiner/examiner_bot.py --state nexus-llm/examiner/calibration/state --ledger ~/workspace/ecosystem/cycles.jsonl"
$B guard --scan ~/workspace/run2*/data.jsonl ~/workspace/run3*/data.jsonl      # must print probe_hits 0 everywhere
$B calibrate --set probe-run38-001 --python ~/workspace/nexus-taste/.venv/bin/python --out ~/workspace/examiner-calibration \
   --a run25 --a-ckpt nexus-llm/runs/run25/ckpt/model.pt --b run37 --b-ckpt ~/workspace/run37/ckpt/model.pt
```

Acceptance check: the Run 37 frozen re-prediction must reproduce its GRADE-REPORT (domains 38/47, v1 77.4%). Without that, the instrument has not been shown to work on Run 37.

`CALIBRATION.md` then reports frozen Δ vs probe Δ per lane, with a SAME/DIFFERENT verdict and the failure rotation on both instruments.

The question it settles: frozen says Run 25 is ahead on domains (41 vs 38) and behind on v1. Does the probe agree? If it does, the probe measures the skill. If it doesn't, that difference is the finding.

Files here:
- `state/`: the registry and the set
- `run25/`: the report, `probe-grade.json`, and the raw predictions for all four suites
- `cycles.jsonl`: the ledger events from this calibration
