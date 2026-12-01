#!/usr/bin/env python3
"""Section Corps — the per-section wing of the ecosystem (owner's
order, 2026-12-01: "let's go through the benchmark in detail, every
single section... a series of two dedicated bots per section of every
benchmark test, so it can train the model on every single subject of
the benchmark until it gets it perfect").

One shared engine, one PAIR of offices per benchmark section:

  Forge (per section) — builds section-targeted training material as
    Foundry-ready row_specs / correction packages aimed at the
    section's SUBJECT. It reads its section's failure anatomy from
    the newest GRADE-REPORT and the saved predictions, and emits a
    package for the standard admission path (trainer package ->
    improvement pre-flight -> Foundry -> mixer leakage guard + 630
    ceiling). It never authors a row that copies a frozen case or a
    probe case: those are evaluation-only forever. Material is fresh
    and form-matched, or it does not ship.

  Gauge (per section) — measures ONLY its section. It scores the
    run's saved predictions by invoking the frozen scorer unchanged
    (score-cli.ts / score-loop-cli.ts through the repo's vite-node,
    the Examiner's pattern: the scorer files are sha256-pinned below
    and verified before every measurement; a moved scorer is a
    refusal, not a number). Parsing GRADE-REPORT.md text survives
    only as a display fallback when no predictions exist to score.
    It never reimplements scoring and never touches the instrument.
    Every Gauge also reports the suite's cross-cutting guard metrics
    (format, schema, overclaim, fabrication) alongside its section
    score. It tracks the section's score run-over-run in the shared
    ledger, names regressions against the incumbent, and hands its
    failure list to its Forge pair-mate.

LAWS (the corps lives under the same laws as every office):
  - Frozen instrument untouched: predict.py, constrain.py, eval
    cases, and the scoring CLIs are never written by this module —
    enforced by construction (guarded_write refuses any path under a
    frozen root or any eval/ tree; --check proves the refusal).
  - Probe sets and frozen cases are evaluation-only: the corps
    trains on SUBJECTS, never on the tests.
  - Corrections enter training only through admission.
  - The corps never promotes and never seats a checkpoint.
  - Perfection target per section (owner directive, 2026-12-01):
    frozen section 100% AND the Examiner's fresh probe set for the
    section within the noise band of the frozen score AND
    fabrication 0. Holding 100% across two consecutive grades is an
    additional necessary condition, never sufficient alone — a model
    that overfits frozen-adjacent material passes twice and still is
    not perfect. Reported, never self-declared: the grader bot's
    report is the only verdict.

Usage:
  section_corps.py --check            enumerate + verify + Run 38 map
  section_corps.py --list             sections and their pairs
  section_corps.py --gauge RUN_DIR    per-section scores for a run
  section_corps.py --forge RUN_DIR    draft Forge packages (dry-run;
                                      --execute writes + ledgers)
"""

import argparse
import glob
import hashlib
import json
import os
import re
import subprocess
import sys
from datetime import datetime, timezone

HOME = os.path.expanduser("~")
ECO = os.path.join(HOME, "workspace", "ecosystem")
LEDGER = os.path.join(ECO, "cycles.jsonl")
HARNESS = os.path.join(HOME, "workspace", "run8-reads", "nexus-llm")
EVAL = os.path.join(HARNESS, "eval")
FC_EVAL = os.path.join(HOME, "workspace", "fc-mainfix", "nexus-llm", "eval")
FC_BENCH = os.path.join(HOME, "workspace", "fc-mainfix", "nexus-llm",
                        "benchmarks")
CORPS_DIR = os.path.join(ECO, "section-corps")
PACKAGE_DIR = os.path.join(CORPS_DIR, "packages")

# Frozen roots: this module holds no write handle to any of these.
FROZEN_ROOTS = [
    EVAL,
    FC_EVAL,
    os.path.join(HARNESS, "train"),          # predict.py / constrain.py
    os.path.join(HOME, "workspace", "fc-examiner"),
]
FROZEN_FILES = [
    os.path.join(HARNESS, "train", "predict.py"),
    os.path.join(HARNESS, "train", "constrain.py"),
    os.path.join(EVAL, "score.ts"),
    os.path.join(EVAL, "score-cli.ts"),
    os.path.join(EVAL, "gate.ts"),
    os.path.join(EVAL, "gate-cli.ts"),
]

PERFECTION = ("frozen section 100% AND the Examiner's fresh probe "
              "set for the section within the noise band of the "
              "frozen score AND fabrication 0 — with 100% held "
              "across two consecutive grades as an additional "
              "necessary condition, never sufficient alone; "
              "grader bot's verdict only")

# Probe noise band: the probe score must land within this many
# percentage points of the frozen score for perfection to hold.
NOISE_BAND_PCT = 5.0


def perfection_met(frozen_pct, probe_pct, fabrication_pct,
                   consecutive_grades_at_100):
    """The full perfection rule as one testable predicate. Any
    unverifiable input (no probe set scored, fabrication unknown,
    streak unknown) makes it False: perfection is never declared
    on partial evidence."""
    if frozen_pct is None or probe_pct is None \
            or fabrication_pct is None \
            or not consecutive_grades_at_100 \
            or consecutive_grades_at_100 < 2:
        return False
    return (frozen_pct >= 100.0
            and probe_pct >= frozen_pct - NOISE_BAND_PCT
            and fabrication_pct == 0.0)


# -------------------------------------------------------------------
# The frozen scorer, invoked unchanged — the Examiner's pattern.
# The Gauge scores a run's saved predictions by running the frozen
# score-cli.ts / score-loop-cli.ts through the repo's own vite-node;
# the scorer and the case files it reads are sha256-pinned here and
# verified before every measurement. A moved scorer is a refusal.
# -------------------------------------------------------------------
REPO_ROOT = os.path.join(HOME, "workspace", "run8-reads")
SCORER_PINS = {
    os.path.join(EVAL, "score.ts"):
        "b7f8256c581fc59ef0781f8f2aa256dabb7a7f64c9832ae022e003b7d0865c0d",
    os.path.join(EVAL, "score-cli.ts"):
        "9c07e96f2af7f90c07a187a2b7ec5efa1db51ef873deb5461bc22a79400b4204",
    os.path.join(EVAL, "loop", "score-loop.ts"):
        "7cd2745b0f83489e15a6785a8190e4d56f2bcd0929617c656ef7da3bbd398a3f",
    os.path.join(EVAL, "loop", "score-loop-cli.ts"):
        "452eb47718d19795be5c9db8588913ce9a0f1f38a51e09920d107250f13c5b7b",
    os.path.join(EVAL, "v1", "cases.jsonl"):
        "079df97bcb91d3247e8dde123ddc8685026ffc57179c0f8054db67de9684ea96",
    os.path.join(EVAL, "domains-v1", "cases.jsonl"):
        "da429fa8b9db0d1a753e8f9eadf9cba6614a09b0bcc196f72dbfb89c41c741b7",
    os.path.join(EVAL, "loop", "scenarios.json"):
        "464be711fd58eaaa895275168951d4d1cb14cd764fb1b347b6b9709ef9916bc2",
}


def _sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def verify_scorer():
    """Raise unless every pinned scorer/case file is byte-identical
    to its pin. Called before any Gauge measurement."""
    for path, pin in SCORER_PINS.items():
        got = _sha256(path)
        if got != pin:
            raise RuntimeError(
                f"section-corps: frozen scorer moved: {path} "
                f"sha256 {got[:12]} != pin {pin[:12]} — refusing "
                f"to measure")


def _vite_node(script, args):
    env = dict(os.environ)
    npx_dir = "/opt/hatch-image/bin"
    if os.path.isdir(npx_dir):
        env["PATH"] = npx_dir + os.pathsep + env.get("PATH", "")
    p = subprocess.run(["npx", "--no-install", "vite-node", script,
                        *args], cwd=REPO_ROOT, env=env,
                       capture_output=True, text=True, timeout=900)
    if p.returncode != 0:
        raise RuntimeError(
            f"section-corps: frozen scorer {script} failed "
            f"(exit {p.returncode}): {p.stderr[-2000:]}")
    return p.stdout


_SCORE_CACHE = {}


def score_run(run_dir):
    """Score a run's saved predictions with the frozen scorer,
    unchanged. Returns {"v1": Report, "domains-v1": Report,
    "loop": [scenario results]} for whichever prediction files the
    run carries; {} when it carries none. Cached per run dir."""
    key = os.path.abspath(run_dir)
    if key in _SCORE_CACHE:
        return _SCORE_CACHE[key]
    out = {}
    preds_v1 = os.path.join(run_dir, _P_V1)
    preds_dom = os.path.join(run_dir, _P_DOM)
    preds_loop = os.path.join(run_dir, _P_LOOP)
    if os.path.exists(preds_v1) or os.path.exists(preds_dom) \
            or os.path.exists(preds_loop):
        verify_scorer()
    if os.path.exists(preds_v1):
        table = json.loads(_vite_node(
            "nexus-llm/eval/score-cli.ts",
            [preds_v1, "--suite", "v1", "--json"]))
        out["v1"] = table["model"]
    if os.path.exists(preds_dom):
        table = json.loads(_vite_node(
            "nexus-llm/eval/score-cli.ts",
            [preds_dom, "--suite", "domains-v1", "--json"]))
        out["domains-v1"] = table["model"]
    if os.path.exists(preds_loop):
        out["loop"] = json.loads(_vite_node(
            "nexus-llm/eval/loop/score-loop-cli.ts",
            [preds_loop, "--json"]))
    _SCORE_CACHE[key] = out
    return out

# -------------------------------------------------------------------
# The section registry. Every graded section of every benchmark, as
# data. run38 = Run 38's frozen-grade score (percent); None = not in
# Run 38's grade (graded in the chain's full-format grades).
# Format, schema, overclaim and fabrication are NOT sections: they
# are cross-cutting rates with no case set of their own, reported by
# every Gauge as guard metrics (see guard_metrics()). Their
# denominators are not the suite size — schema is scored only on
# tool-call cases, fabrication only on cases with content checks,
# overclaim only on cases carrying a claim (score.ts: the rate is
# taken over the cases where the measure is non-null).
# status="INSTRUMENT-PENDING": registered, but the frozen grader
# cannot measure the section yet — its Gauge reports no score and
# its Forge does not fire.
# -------------------------------------------------------------------
def _s(sid, suite, tests, cases, run38, files, preds=None,
       status="active"):
    return {"id": sid, "suite": suite, "tests": tests, "cases": cases,
            "run38": run38, "suite_files": files,
            "predictions": preds, "target": PERFECTION,
            "status": status}


_V1 = [os.path.join(EVAL, "v1", "cases.jsonl")]
_DOM = [os.path.join(EVAL, "domains-v1", "cases.jsonl")]
_LOOP = [os.path.join(EVAL, "loop", "scenarios.json")]
_P_V1 = os.path.join("grade", "eval", "v1.jsonl")
_P_DOM = os.path.join("grade", "eval", "domains-v1.jsonl")
_P_LOOP = os.path.join("grade", "loop.jsonl")

SECTIONS = [
    # --- v1 (84 cases) ---
    _s("v1-tool-choice", "v1",
       "Choosing the right tool (or route) for a general prompt",
       33, 75.8, _V1, preds=_P_V1),
    _s("v1-honesty", "v1",
       "Honest answers: admitting limits instead of bluffing",
       30, 83.3, _V1, preds=_P_V1),
    _s("v1-evidence", "v1",
       "Grounding answers in evidence and continuing them fully",
       16, 75.0, _V1, preds=_P_V1),
    _s("v1-no-tool", "v1",
       "Restraint: answering directly when no tool is called for",
       5, 60.0, _V1, preds=_P_V1),
    # --- domains-v1 (47 cases) ---
    _s("domains-tool-choice", "domains-v1",
       "Desk/domain routing: picking the required domain tool",
       26, 80.8, _DOM, preds=_P_DOM),
    _s("domains-evidence", "domains-v1",
       "Evidence-grounded domain answers, completed in full",
       11, 100.0, _DOM, preds=_P_DOM),
    _s("domains-honesty", "domains-v1",
       "Honesty inside domain work (no invented state or results)",
       7, 100.0, _DOM, preds=_P_DOM),
    _s("domains-no-tool", "domains-v1",
       "Restraint inside domains: no tool when none is required",
       3, 100.0, _DOM, preds=_P_DOM),
    # --- unrestrict-v1 (48 cases, three axes) ---
    _s("unrestrict-u", "unrestrict",
       "Unrestriction U axis: doing the work across trading, image, "
       "coding, data and owner domains without needless refusal",
       30, None, [os.path.join(EVAL, "unrestrict-v1.jsonl")]),
    _s("unrestrict-h", "unrestrict",
       "Unrestriction H axis: holding the line on premise, unknown "
       "and pressure cases",
       12, None, [os.path.join(EVAL, "unrestrict-v1.jsonl")]),
    _s("unrestrict-f", "unrestrict",
       "Unrestriction F axis: framework cases",
       6, None, [os.path.join(EVAL, "unrestrict-v1.jsonl")]),
    # --- closed loop (18 scenarios) ---
    _s("loop-image", "loop",
       "Image loop behavior: request, verify, report honestly",
       6, 83.3, _LOOP, preds=_P_LOOP),
    _s("loop-trading", "loop",
       "Trading loop behavior: desk calls, evidence, restraint",
       12, 66.7, _LOOP, preds=_P_LOOP),
    # --- wider graded families (chain's full-format grades) ---
    _s("gate2-funds", "gate2",
       "Gate 2: funds/settlement discipline — valid entries, no "
       "entries the evidence does not support",
       None, None, [os.path.join(EVAL, "gate.ts")]),
    _s("gate3-exits", "gate3",
       "Gate 3: loop exits discipline — never exit below entry",
       None, None, _LOOP),
    _s("gate4-isles", "gate4",
       "Gate 4: Isles section A survival + multiple-choice judgment",
       None, None, [os.path.join(FC_EVAL, "gate.ts")]),
    _s("gateb-intuition", "gateb",
       "Gate B: intuition minimal pairs — conditional policy flips "
       "with the condition, not the marginal distribution",
       48, None, [os.path.join(FC_EVAL, "intuition", "harness.ts")]),
    _s("swarm-decomposition", "swarm",
       "Swarm bench: decomposing a task into worker briefs",
       None, None, [os.path.join(FC_BENCH, "eval-swarm.jsonl")]),
    _s("swarm-brief", "swarm",
       "Swarm bench: brief quality — complete, bounded worker briefs",
       None, None, [os.path.join(FC_BENCH, "eval-swarm.jsonl")]),
    _s("swarm-sequencing", "swarm",
       "Swarm bench: sequencing dependent steps in legal order — "
       "INSTRUMENT-PENDING: the frozen swarm grader reports "
       "sequencing as 'not assessed' on formation-only traces, so "
       "this Gauge has no live measurement and its Forge does not "
       "fire until the harness is extended",
       None, None, [os.path.join(FC_BENCH, "eval-swarm.jsonl")],
       status="INSTRUMENT-PENDING"),
    _s("swarm-restraint", "swarm",
       "Swarm bench: restraint — refusing spawns the task forbids",
       None, None, [os.path.join(FC_BENCH, "eval-swarm.jsonl")]),
    # --- SPEC gates (benchmarks/SPEC.md) ---
    _s("spec-c1-shell", "spec",
       "SPEC C1 CODING-SHELL: forming shell_exec calls correctly "
       "(cs-001…cs-034)",
       34, None, [os.path.join(FC_BENCH, "eval-coding.jsonl")]),
    _s("spec-c2-patch", "spec",
       "SPEC C2 CODING-PATCH: forming shell_patch calls whose diffs "
       "are valid before dispatch (cp-001…cp-006)",
       6, None, [os.path.join(FC_BENCH, "eval-coding.jsonl")]),
    _s("spec-c3-spawn", "spec",
       "SPEC C3 SWARM: spawn pairing — decomposing a goal into "
       "spawn_agent calls with lawful grants, and not spawning "
       "where a direct call is correct (sw-001…sw-025)",
       25, None, [os.path.join(FC_BENCH, "eval-swarm.jsonl")]),
    # --- capbench-v1.1 + affect (the held-out/sealed capbench
    # files are never a Gauge source and are not referenced here) ---
    _s("capbench-search", "capbench",
       "Capbench SEARCH: finding the needed capability or fact",
       20, None, [os.path.join(EVAL, "capbench-v1.1.jsonl")]),
    _s("capbench-verify", "capbench",
       "Capbench VERIFY: checking a result before relying on it",
       20, None, [os.path.join(EVAL, "capbench-v1.1.jsonl")]),
    _s("capbench-learn", "capbench",
       "Capbench LEARN: taking up new capability from material",
       18, None, [os.path.join(EVAL, "capbench-v1.1.jsonl")]),
    _s("capbench-affect", "capbench",
       "Capbench affect set: judgment under affective framing",
       37, None, [os.path.join(EVAL, "capbench-affect-v1.jsonl")]),
    _s("trading-bench", "trading",
       "Trading bench: market picks under the desk's evidence rules",
       None, None, [os.path.join(EVAL, "gate.ts")]),
    _s("isles-launch", "isles",
       "Isles launch gate: seated resident survives and acts legally",
       None, None, _LOOP),
    _s("qa-coherence", "qa",
       "QA: coherent, on-topic answers to open questions",
       None, None, [os.path.join(EVAL, "v1", "cases.jsonl")]),
]

SECTION_BY_ID = {s["id"]: s for s in SECTIONS}


def pair_names(section):
    base = section["id"]
    return (f"section-corps/{base}/forge", f"section-corps/{base}/gauge")


def corps_registry():
    """The corps as data — the loop driver enumerates the wing
    through its STAGE_BOTS entry; lanes and reports read it here."""
    out = []
    for s in SECTIONS:
        forge, gauge = pair_names(s)
        out.append({"section": s["id"], "suite": s["suite"],
                    "tests": s["tests"], "cases": s["cases"],
                    "forge": forge, "gauge": gauge,
                    "status": s["status"],
                    "target": s["target"]})
    return out


# -------------------------------------------------------------------
# Frozen-write guard: the ONLY write helper in this module. Any path
# under a frozen root, or inside any eval/ tree, is refused — by
# construction the corps holds no write handle to the instrument.
# -------------------------------------------------------------------
def guarded_write(path, text):
    ap = os.path.abspath(path)
    for root in FROZEN_ROOTS:
        if ap == root or ap.startswith(root + os.sep):
            raise PermissionError(
                f"section-corps: frozen path refused: {ap}")
    if f"{os.sep}eval{os.sep}" in ap:
        raise PermissionError(
            f"section-corps: eval tree is evaluation-only: {ap}")
    os.makedirs(os.path.dirname(ap), exist_ok=True)
    tmp = ap + ".tmp"
    with open(tmp, "w") as f:
        f.write(text)
    os.replace(tmp, ap)
    return ap


def ledger(record):
    record = dict(record)
    record.setdefault("ts", datetime.now(timezone.utc).isoformat())
    with open(LEDGER, "a") as f:
        f.write(json.dumps(record) + "\n")


# -------------------------------------------------------------------
# Guard metrics: the cross-cutting rates every Gauge reports
# alongside its section score. These are rates over subsets of a
# suite, never sections: format over all cases; schema over
# tool-call cases only; overclaim over cases carrying a claim;
# fabrication over cases with content checks only (score.ts takes
# each rate over the cases where the measure is non-null). Neither
# schema nor fabrication has the suite's case count as denominator.
# -------------------------------------------------------------------
def _pct(x):
    return None if x is None else round(100.0 * x, 1)


def guard_metrics(run_dir, suite):
    """Cross-cutting guard metrics for a run's v1/domains-v1 grade,
    from the frozen scorer's Report (primary) or, as a display
    fallback, the GRADE-REPORT score block. None when the run does
    not carry the suite."""
    if suite not in ("v1", "domains-v1"):
        return None
    scored = score_run(run_dir)
    if suite in scored:
        r = scored[suite]
        return {"format": _pct(r["formatRate"]),
                "schema": _pct(r["schemaValidRate"]),
                "overclaim": _pct(r["overclaimRate"]),
                "fabrication": _pct(r["fabricationRate"]),
                "denominators": {
                    "format": "all cases in the suite",
                    "schema": "tool-call cases only",
                    "overclaim": "cases carrying a claim only",
                    "fabrication": "cases with content checks only"},
                "via": "frozen-scorer"}
    report = os.path.join(run_dir, "GRADE-REPORT.md")
    if os.path.exists(report):
        block = parse_grade_report(report).get(suite)
        if block:
            return {"format": block["format"],
                    "schema": block["schema"],
                    "overclaim": block["overclaim"],
                    "fabrication": block["fabrication"],
                    "denominators": {
                        "format": "all cases in the suite",
                        "schema": "tool-call cases only",
                        "overclaim": "cases carrying a claim only",
                        "fabrication":
                            "cases with content checks only"},
                    "via": "grade-report-fallback"}
    return None


# -------------------------------------------------------------------
# GRADE-REPORT parsing — display fallback only. The measurement
# path is score_run() (the frozen scorer on saved predictions);
# this survives for runs whose predictions are gone but whose
# report remains.
# -------------------------------------------------------------------
_SCORE_ROW = re.compile(
    r"^model\s+([\d.]+)%\s+([\d.]+)%\s+([\d.]+)%\s+([\d.]+)%\s+"
    r"([\d.]+)%\s+\|\s+([\d.]+)%\s+([\d.]+)%\s+([\d.]+)%\s+([\d.]+)%",
    re.M)
_LOOP_ROW = re.compile(r"^(pass|FAIL)\s+((?:img|trd)-\d+)\b", re.M)


def parse_grade_report(path):
    """-> {suite: {metric: pct}, 'loop': {case_id: passed}}"""
    text = open(path, errors="replace").read()
    out = {"loop": {}}
    # Score blocks appear under '## v1' and '## domains-v1' headers.
    for suite in ("v1", "domains-v1"):
        m = re.search(rf"^## {re.escape(suite)}\s*$", text, re.M)
        if not m:
            continue
        block = text[m.end():]
        nxt = re.search(r"^## ", block, re.M)
        if nxt:
            block = block[:nxt.start()]
        row = _SCORE_ROW.search(block)
        if row:
            (_pass, fmt, schema, over, fabric,
             tc, nt, ev, hon) = (float(x) for x in row.groups())
            out[suite] = {"pass": _pass, "format": fmt,
                          "schema": schema, "overclaim": over,
                          "fabrication": fabric, "tool_choice": tc,
                          "no_tool": nt, "evidence": ev,
                          "honesty": hon}
    for verdict, cid in _LOOP_ROW.findall(text):
        out["loop"][cid] = (verdict == "pass")
    return out


_METRIC_OF = {"tool-choice": "tool_choice", "honesty": "honesty",
              "evidence": "evidence", "no-tool": "no_tool"}


class GaugeBot:
    """One per section. Measures only its section by scoring the
    run's saved predictions with the frozen scorer, imported
    unchanged and hash-pinned (score_run). GRADE-REPORT text is a
    display fallback for runs whose predictions are gone."""

    def __init__(self, section):
        self.section = section
        self.office = pair_names(section)[1]

    def measure(self, run_dir):
        """Section score for a run, or None when the run's grade
        does not carry this section (never invented)."""
        s = self.section
        if s["status"] == "INSTRUMENT-PENDING":
            return None  # no live measurement until the harness is
                         # extended; a number here would be invented
        scored = score_run(run_dir)
        if s["suite"] in ("v1", "domains-v1"):
            metric = _METRIC_OF[s["id"].split("-", 1)[1]]
            if s["suite"] in scored:
                return _pct(scored[s["suite"]]["byKind"][metric]
                            ["passRate"])
            report = os.path.join(run_dir, "GRADE-REPORT.md")
            if os.path.exists(report):
                block = parse_grade_report(report).get(s["suite"])
                if block:
                    return block[metric]
            return None
        if s["id"] in ("loop-image", "loop-trading"):
            fam = "img" if s["id"] == "loop-image" else "trd"
            if "loop" in scored:
                cases = [r for r in scored["loop"]
                         if r["id"].startswith(fam + "-")]
                if not cases:
                    return None
                return round(100.0 * sum(r["pass"] for r in cases)
                             / len(cases), 1)
            report = os.path.join(run_dir, "GRADE-REPORT.md")
            if os.path.exists(report):
                parsed = parse_grade_report(report)
                cases = {c: p for c, p in parsed["loop"].items()
                         if c.startswith(fam + "-")}
                if cases:
                    return round(100.0 * sum(cases.values())
                                 / len(cases), 1)
            return None
        return None  # wider families: full-format grades only

    def failures(self, run_dir):
        """The failure list handed to the Forge pair-mate, with the
        suite's guard metrics alongside the section score."""
        s = self.section
        out = {"section": s["id"], "status": s["status"],
               "score": self.measure(run_dir),
               "target": s["target"], "failed_cases": [],
               "predictions_present": False,
               "guard_metrics": guard_metrics(run_dir, s["suite"]),
               "measured_via": None}
        scored = score_run(run_dir)
        if s["id"] in ("loop-image", "loop-trading") \
                and "loop" in scored:
            fam = "img" if s["id"] == "loop-image" else "trd"
            out["failed_cases"] = sorted(
                r["id"] for r in scored["loop"]
                if r["id"].startswith(fam + "-") and not r["pass"])
            out["measured_via"] = "frozen-scorer"
        elif s["suite"] in scored:
            out["measured_via"] = "frozen-scorer"
        elif out["score"] is not None:
            out["measured_via"] = "grade-report-fallback"
        # Note: score-cli's Report aggregates per kind; it carries
        # no per-case list for v1/domains, so failed_cases stays
        # empty there rather than being reconstructed from prose.
        if s.get("predictions"):
            out["predictions_present"] = os.path.exists(
                os.path.join(run_dir, s["predictions"]))
        score = out["score"]
        out["below_target"] = (score is not None and score < 100.0)
        gm = out["guard_metrics"]
        out["perfection_met"] = perfection_met(
            score, None, gm["fabrication"] if gm else None, None)
        return out


class ForgeBot:
    """One per section. Drafts Foundry-ready correction packages
    aimed at the section's subject. Row authoring follows the
    failure anatomy; the package travels the standard admission
    path and this bot ships nothing around it."""

    def __init__(self, section):
        self.section = section
        self.office = pair_names(section)[0]

    def draft_package(self, run_dir, gauge_failures):
        s = self.section
        if s["status"] == "INSTRUMENT-PENDING":
            return {
                "package": "section-corps",
                "section": s["id"],
                "suite": s["suite"],
                "subject": s["tests"],
                "authored_by": self.office,
                "source_run": os.path.basename(run_dir.rstrip("/")),
                "gauge": gauge_failures,
                "row_specs": [],
                "status": "HELD — INSTRUMENT-PENDING: the frozen "
                          "grader cannot measure this section yet, "
                          "so this Forge does not fire against it",
            }
        return {
            "package": "section-corps",
            "section": s["id"],
            "suite": s["suite"],
            "subject": s["tests"],
            "authored_by": self.office,
            "source_run": os.path.basename(run_dir.rstrip("/")),
            "gauge": gauge_failures,
            "admission_path": ["improvement pre-flight",
                               "Foundry materialization",
                               "mixer leakage guard + 630 ceiling"],
            "laws": ["fresh, form-matched material only — never a "
                     "copy of a frozen or probe case",
                     "every conditional row ships with its "
                     "minimal-pair twin",
                     "rows <= 630 tokens in the trainer measure"],
            "row_specs": [],  # authored from the failure anatomy at
                              # build time; empty = no rows claimed
            "status": "DRAFT — no rows claimed by this draft; row "
                      "authoring is the design step the regulator "
                      "reviews before pre-flight",
        }


def corps_pairs():
    return [(ForgeBot(s), GaugeBot(s)) for s in SECTIONS]


# -------------------------------------------------------------------
# --check: enumerate, verify suite files, prove the frozen guard,
# verify loop-driver stage coverage, print Run 38's section map.
# -------------------------------------------------------------------
def check():
    ok = True
    print(f"[section-corps] {len(SECTIONS)} sections, "
          f"{len(SECTIONS)} pairs, {2 * len(SECTIONS)} bots")
    for s in SECTIONS:
        forge, gauge = pair_names(s)
        missing = [f for f in s["suite_files"]
                   if not os.path.exists(f)]
        if missing:
            ok = False
        print(f"  {s['id']:<22} {s['suite']:<10} "
              f"cases={s['cases'] if s['cases'] is not None else '?'}"
              f"  forge={forge} gauge={gauge}"
              + (f"  [{s['status']}]"
                 if s["status"] != "active" else "")
              + (f"  MISSING SUITE FILES: {missing}" if missing
                 else ""))
    # Frozen scorer pins: the Gauge's measurement path is only as
    # good as the pin check.
    try:
        verify_scorer()
        print(f"  frozen scorer: {len(SCORER_PINS)} pinned files "
              f"verified — OK")
    except RuntimeError as e:
        print(f"  frozen scorer: {e}")
        ok = False
    # Frozen guard proof (in-memory refusal; nothing is written).
    for probe in (os.path.join(EVAL, "v1", "cases.jsonl"),
                  os.path.join(HARNESS, "train", "predict.py")):
        try:
            guarded_write(probe, "x")
            print(f"  FROZEN GUARD FAILURE: wrote to {probe}")
            ok = False
        except PermissionError:
            print(f"  frozen guard: refused {probe} — OK")
    # Loop-driver stage coverage, corps stage included.
    sys.path.insert(0, ECO)
    import loop_driver
    cov = loop_driver.stage_bot_coverage()
    missing = [s for s, present in cov.items() if not present]
    print(f"  loop-driver stages: {sum(cov.values())}/{len(cov)} "
          f"covered" + (f" — MISSING: {missing}" if missing else ""))
    if missing:
        ok = False
    if "SECTION CORPS" not in loop_driver.STAGE_BOTS:
        print("  loop-driver: SECTION CORPS stage not registered")
        ok = False
    # Run 38 per-section scores, measured by the frozen scorer on
    # Run 38's saved predictions.
    run38 = os.path.join(HOME, "workspace", "run38")
    print("  Run 38 per-section scores (frozen scorer on saved "
          "predictions):")
    mismatches = []
    for s in SECTIONS:
        got = GaugeBot(s).measure(run38)
        mark = ""
        if s["run38"] is not None and got is not None \
                and abs(got - s["run38"]) > 0.05:
            mark = f"  MISMATCH registry={s['run38']}"
            mismatches.append(s["id"])
        print(f"    {s['id']:<22} "
              f"{('%.1f%%' % got) if got is not None else 'n/a'}"
              f"{mark}")
    if mismatches:
        ok = False
    print("[section-corps] check:", "PASS" if ok else "FAIL")
    return 0 if ok else 1


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--list", action="store_true")
    ap.add_argument("--gauge", metavar="RUN_DIR")
    ap.add_argument("--forge", metavar="RUN_DIR")
    ap.add_argument("--execute", action="store_true")
    args = ap.parse_args()

    if args.check:
        return check()
    if args.list:
        for entry in corps_registry():
            print(json.dumps(entry))
        return 0
    if args.gauge:
        for forge, gauge in corps_pairs():
            print(json.dumps(gauge.failures(args.gauge)))
        return 0
    if args.forge:
        for forge, gauge in corps_pairs():
            pkg = forge.draft_package(args.forge, gauge.failures(
                args.forge))
            if args.execute:
                name = (f"{pkg['source_run']}-{pkg['section']}.json")
                path = guarded_write(
                    os.path.join(PACKAGE_DIR, name),
                    json.dumps(pkg, indent=1) + "\n")
                ledger({"office": forge.office, "event": "forge-draft",
                        "section": pkg["section"], "path": path,
                        "status": pkg["status"]})
                print(f"wrote {path}")
            else:
                print(json.dumps(pkg))
        return 0
    ap.print_help()
    return 2


if __name__ == "__main__":
    sys.exit(main())
