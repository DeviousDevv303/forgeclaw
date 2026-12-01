#!/usr/bin/env python3
"""Held-Out Probe Bot — "the Examiner". One question: did the skill move, or did the model just fit the frozen cases?

Every graded run gets a PROBE GRADE beside its frozen grade: fresh cases, in the graded form, measuring the same skills as the
frozen v1 / domains-v1 sections, disjoint from everything the model was trained or graded on.

  generate   build a fresh, seeded probe set (refused unless disjointness, form, oracle and instrument checks all pass)
  grade      probe-grade a checkpoint (or existing predictions); writes PROBE-GRADE-REPORT.md + probe-grade.json beside the run
  calibrate  probe-grade two runs and compare the probe story to the frozen story (acceptance: Run 25 vs Run 37)
  guard      scan mixes / packages / foundry specs for probe cases; any hit refuses the file AND retires the leaked set
  retire     retire a probe set by hand (a set is retired the moment it leaks)
  status     list probe sets

Hard laws (from the directive; each is enforced in code, not prose):
  1 disjointness is proven: counted checks vs frozen + sealed + every training mix (+ earlier probe sets); any hit refuses the set
  2 evaluation-only forever: probe_guard.py refuses probe rows by registered-manifest hash; a leak retires the set
  3 form-matched: probe_form.py counted signature comparison against the frozen suite
  4 fresh per cycle, seeded and recorded: seed + generator version + pool hashes in the manifest; earlier sets are excluded
  5 the frozen instrument is never touched: scoring imports loop-tree/eval/score.ts read-only; its sha is pinned in the manifest
    and checked before every grade
The Examiner grades; it never vetoes, never gates a seat, never promotes. Probes explain the frozen bar; they never replace it.
Python stdlib only. The two TS helpers run through the repo's own vite-node.
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import math
import os
import random
import shutil
import subprocess
import sys
import tempfile
from collections import Counter, defaultdict
from contextlib import contextmanager

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import probe_disjoint as dj  # noqa: E402
import probe_form as pf  # noqa: E402
import probe_pools as pools  # noqa: E402
from probe_guard import ProbeGuard  # noqa: E402

GENERATOR_VERSION = "examiner-1.0.0"
OFFICE = "examiner"  # Held-Out Probe Bot; the circuit's office number is assigned by Muse, not here
REPO = os.path.abspath(os.path.join(HERE, "..", ".."))
NEXUS = os.path.join(REPO, "nexus-llm")
LOOP_EVAL = os.path.join(NEXUS, "loop-tree", "eval")
FROZEN = {"v1": os.path.join(LOOP_EVAL, "v1", "cases.jsonl"), "domains": os.path.join(LOOP_EVAL, "domains-v1", "cases.jsonl")}
FROZEN_SHA = {"v1": "079df97bcb91d3247e8dde123ddc8685026ffc57179c0f8054db67de9684ea96", "domains": "da429fa8b9db0d1a753e8f9eadf9cba6614a09b0bcc196f72dbfb89c41c741b7"}
FROZEN_SUITE_NAME = {"v1": "v1", "domains": "domains-v1"}
# Sealed / other frozen surfaces: hashed and compared only (never printed, never run). Present-if-exists.
SEALED = ["capbench-v1.jsonl", "capbench-v1.1.jsonl", "capbench-heldout-v1.jsonl", "capbench-heldout-v1.1.jsonl", "capbench-affect-v1.jsonl",
          "capbench-affect-heldout-v1.jsonl", "unrestrict-v1.jsonl", "unrestrict-heldout-v1.jsonl"]
INSTRUMENT = {"scorer": os.path.join(LOOP_EVAL, "score.ts"), "grammar": os.path.join(NEXUS, "loop-tree", "src", "grammar.ts"),
              "snapshot": os.path.join(NEXUS, "loop-tree", "spec", "tools.snapshot.json")}
OVERSAMPLE = 4
POLICY_PARITY_TOL = 0.10  # reference-policy pass rates on probes vs frozen: a form check that needs no model
LANES = ["tool_choice", "no_tool", "evidence", "honesty"]


# ── small utilities ───────────────────────────────────────────────────────────────────────────────────────────────────
def now() -> str:
    return dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def sha_file(p: str) -> str:
    return dj.file_sha(p)


def write_json(p: str, o) -> None:
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, "w", encoding="utf-8") as fh:
        json.dump(o, fh, indent=2, sort_keys=False)
        fh.write("\n")


def write_jsonl(p: str, rows) -> str:
    body = "".join(json.dumps(r, separators=(",", ":")) + "\n" for r in rows)
    with open(p, "w", encoding="utf-8") as fh:
        fh.write(body)
    return hashlib.sha256(body.encode()).hexdigest()


def read_jsonl(p: str) -> list[dict]:
    return list(dj.read_rows(p))


def log(msg: str) -> None:
    print(f"[examiner] {msg}", file=sys.stderr, flush=True)


class Ledger:
    """Append-only shared ledger (cycles.jsonl). One JSON object per line; never rewritten."""

    def __init__(self, path: str):
        self.path = path

    def append(self, event: str, **fields) -> dict:
        entry = {"ts": now(), "office": OFFICE, "event": event, **fields}
        os.makedirs(os.path.dirname(os.path.abspath(self.path)), exist_ok=True)
        with open(self.path, "a", encoding="utf-8") as fh:
            fh.write(json.dumps(entry, sort_keys=False) + "\n")
        return entry


class Registry:
    def __init__(self, state: str):
        self.path = os.path.join(state, "probe-registry.json")
        self.data = {"sets": []}
        if os.path.exists(self.path):
            with open(self.path, encoding="utf-8") as fh:
                self.data = json.load(fh)
        # manifest paths are stored relative to the state dir (portable: a state dir can be copied to another lane's VM)
        for s in self.data["sets"]:
            if not os.path.isabs(s["manifest_path"]):
                s["manifest_path"] = os.path.join(state, s["manifest_path"])

    def save(self) -> None:
        state = os.path.dirname(self.path)
        out = {**self.data, "sets": [{**s, "manifest_path": os.path.relpath(s["manifest_path"], state)} for s in self.data["sets"]]}
        write_json(self.path, out)

    def get(self, set_id: str) -> dict:
        for s in self.data["sets"]:
            if s["set_id"] == set_id:
                return s
        raise SystemExit(f"no probe set {set_id}")

    def latest_active(self) -> dict | None:
        act = [s for s in self.data["sets"] if s["status"] == "active"]
        return act[-1] if act else None


def instrument_hashes() -> dict:
    return {k: sha_file(v) for k, v in INSTRUMENT.items()}


def verify_frozen() -> None:
    for suite, path in FROZEN.items():
        got = hashlib.sha256(open(path, "rb").read()).hexdigest()
        if got != FROZEN_SHA[suite]:
            raise SystemExit(f"frozen suite {suite} hash {got[:12]} != {FROZEN_SHA[suite][:12]}: the instrument moved; refusing")


def vite_node(script: str, args: list[str], cwd: str) -> str:
    r = subprocess.run(["npx", "--no-install", "vite-node", script, *args], cwd=cwd, capture_output=True, text=True)
    if r.returncode != 0:
        raise SystemExit(f"{os.path.basename(script)} failed (exit {r.returncode}):\n{r.stderr[-4000:]}")
    return r.stdout


@contextmanager
def pinned_worktree():
    """A temporary worktree at the pinned app SHA with the current nexus-llm/loop-tree + examiner copied in (rebuild-pinned.ts
    pattern). Labels come from the pinned app, never from a working tree whose src/lib has moved. Always removed."""
    tmp = tempfile.mkdtemp(prefix="examiner-pinned-")
    wt = os.path.join(tmp, "wt")
    try:
        if subprocess.run(["git", "cat-file", "-e", f"{pools.PINNED}^{{commit}}"], cwd=REPO, capture_output=True).returncode != 0:
            subprocess.run(["git", "fetch", "--quiet", "--depth=1", "origin", pools.PINNED], cwd=REPO, check=True)
        subprocess.run(["git", "worktree", "add", "--detach", "--quiet", wt, pools.PINNED], cwd=REPO, check=True)
        os.makedirs(os.path.join(wt, "nexus-llm"), exist_ok=True)
        shutil.copytree(os.path.join(NEXUS, "loop-tree"), os.path.join(wt, "nexus-llm", "loop-tree"))
        shutil.copytree(HERE, os.path.join(wt, "nexus-llm", "examiner"), ignore=shutil.ignore_patterns("__pycache__"))
        os.symlink(os.path.join(REPO, "node_modules"), os.path.join(wt, "node_modules"))
        yield wt
    finally:
        subprocess.run(["git", "worktree", "remove", "--force", wt], cwd=REPO, capture_output=True)
        shutil.rmtree(tmp, ignore_errors=True)
        subprocess.run(["git", "worktree", "prune"], cwd=REPO, capture_output=True)


def exclusion_sources(mixes: list[str], registry: Registry, include_sealed: bool = True) -> list[dj.Source]:
    srcs = [dj.Source(f"frozen:{FROZEN_SUITE_NAME[s]}", p, "frozen") for s, p in FROZEN.items()]
    srcs += [dj.Source(f"frozen:nexus-llm/eval/{s}", os.path.join(NEXUS, "eval", s, "cases.jsonl"), "frozen") for s in ("v1", "domains-v1")
             if os.path.exists(os.path.join(NEXUS, "eval", s, "cases.jsonl"))]
    if include_sealed:
        srcs += [dj.Source(f"sealed:{n}", os.path.join(LOOP_EVAL, n), "sealed") for n in SEALED if os.path.exists(os.path.join(LOOP_EVAL, n))]
    for m in mixes:
        if not os.path.exists(m):
            raise SystemExit(f"exclusion mix not found: {m} (a missing mix cannot be proven disjoint; refusing)")
        srcs.append(dj.Source(f"mix:{m}", m, "mix"))
    for s in registry.data["sets"]:
        d = os.path.dirname(s["manifest_path"])
        for suite in ("v1", "domains"):
            p = os.path.join(d, f"cases-{suite}.jsonl")
            if os.path.exists(p):
                srcs.append(dj.Source(f"probe-history:{s['set_id']}/{suite}", p, "probe-history"))
    return srcs


# ── generate ──────────────────────────────────────────────────────────────────────────────────────────────────────────
def build_recipes(spec: dict, rng: random.Random, ctx: dict, used_facts: dict, facts: list[dict]) -> tuple[list[dict], dict]:
    recipes, meta = [], {}
    for sub, n in spec.items():
        suite = pools.SUITE_OF(sub)
        if sub == "v1.honesty":
            # Unused facts first (shuffled); then, only if the pool runs short, facts recycled least-recently-used first with a new
            # question surface. Recycling is DISCLOSED (manifest generator.recycled_facts), never silent.
            key = lambda f: f["path"] + "::" + f["name"]  # noqa: E731
            unused = [f for f in facts if key(f) not in used_facts]
            rng.shuffle(unused)
            recycled = sorted((f for f in facts if key(f) in used_facts), key=lambda f: used_facts[key(f)])
            avail = unused + recycled
            meta[sub] = {"fact_pool": len(facts), "fact_pool_unused": len(unused), "recycle_order": [key(f) for f in recycled]}
            for f in avail[: n * OVERSAMPLE]:
                q = pools._fact_question(rng, f)
                for v in ("ok", "err", "direct"):
                    recipes.append({"rid": f"{sub}#{f['name']}@{f['path']}#{v}", "suite": suite, "sub": sub, "group": f["path"] + "::" + f["name"],
                                    "p": {"path": f["path"], "needle": f["needle"], "question": q, "fact": f["fact"], "variant": v}})
            continue
        seen = set()
        tries = 0
        want = n * (OVERSAMPLE * 2 if sub.startswith("dom.cont.") or sub.startswith("dom.trap.") else OVERSAMPLE)
        while sum(1 for r in recipes if r["sub"] == sub) < want and tries < want * 25:
            tries += 1
            p = pools.candidates(sub, rng, ctx)
            key = json.dumps(p, sort_keys=True)
            if key in seen:
                continue
            seen.add(key)
            recipes.append({"rid": f"{sub}#{len(seen)}", "suite": suite, "sub": sub, "group": None, "p": p})
        meta[sub] = {"candidates": len(seen), "draws": tries}
    return recipes, meta


def cmd_generate(a) -> int:
    state = os.path.abspath(a.state)
    reg, ledger = Registry(state), Ledger(a.ledger)
    verify_frozen()
    spec = json.load(open(a.spec)) if a.spec else pools.default_spec(a.multiplier)
    unknown = [k for k in spec if k not in pools.FROZEN_SECTION_COUNTS]
    if unknown:
        raise SystemExit(f"spec names subsections the frozen suites do not have: {unknown}")
    n_prior = len(reg.data["sets"])
    seed = a.seed if a.seed is not None else int(hashlib.sha256(f"{a.run}|{GENERATOR_VERSION}|{n_prior}".encode()).hexdigest()[:12], 16)
    rng = random.Random(seed)
    set_id = f"probe-{a.run}-{n_prior + 1:03d}"
    log(f"generating {set_id} seed={seed} spec={sum(spec.values())} section-units")
    ctx = pools.repo_context(REPO)
    facts = pools.mine_facts(REPO)
    used_facts = {}  # fact group -> index of the most recent set that used it (LRU order for recycling)
    for i, s in enumerate(reg.data["sets"]):
        for g in s.get("fact_groups", []):
            used_facts[g] = i
    recipes, draw_meta = build_recipes(spec, rng, ctx, used_facts, facts)
    refusals: list[str] = []

    with tempfile.TemporaryDirectory(prefix="examiner-") as tmp, pinned_worktree() as wt:
        rin, rout = os.path.join(tmp, "recipes.jsonl"), os.path.join(tmp, "materialized.jsonl")
        write_jsonl(rin, [{k: r[k] for k in ("rid", "suite", "sub", "p")} for r in recipes])
        log(vite_node(os.path.join(wt, "nexus-llm", "examiner", "probe_materialize.ts"), ["--in", rin, "--out", rout], cwd=wt).strip())
        mat = {o["rid"]: o for o in read_jsonl(rout)}

    # stage 1: label oracle
    funnel = defaultdict(Counter)
    reasons = defaultdict(Counter)
    built = []
    for r in recipes:
        o = mat[r["rid"]]
        funnel[r["sub"]]["candidates"] += 1
        if not o["ok"]:
            reasons[r["sub"]][o["reason"][:80]] += 1
            continue
        funnel[r["sub"]]["labelled"] += 1
        built.append({**r, "case": o["case"]})
    # stage 2: form (signature must exist in the frozen suite it shadows)
    frozen_cases = {s: read_jsonl(p) for s, p in FROZEN.items()}
    frozen_sigs = {s: {pf.signature(c) for c in cs} for s, cs in frozen_cases.items()}
    in_form = []
    for b in built:
        if pf.signature(b["case"]) in frozen_sigs[b["suite"]]:
            in_form.append(b); funnel[b["sub"]]["in_form"] += 1
        else:
            reasons[b["sub"]]["out of form: " + pf.signature(b["case"])[:70]] += 1
    for i, b in enumerate(in_form):
        b["case"]["id"] = f"cand-{i}"
    # stage 2b: satisfiable — the frozen scorer's oracle must be able to pass the case (an app/schema disagreement makes a case
    # nobody can pass; it measures nothing). Dropped here, and re-proven on the shipped set below.
    with tempfile.TemporaryDirectory(prefix="examiner-") as tmp:
        p = os.path.join(tmp, "cand.jsonl"); write_jsonl(p, [b["case"] for b in in_form])
        unsat = set(json.loads(vite_node(os.path.join(HERE, "probe_score.ts"), ["--cases", p], cwd=REPO))["policies"]["oracle"]["failedIds"])
    for b in in_form:
        if b["case"]["id"] in unsat:
            reasons[b["sub"]]["oracle cannot pass it (app label vs schema disagree)"] += 1
    in_form = [b for b in in_form if b["case"]["id"] not in unsat]
    for b in in_form:
        funnel[b["sub"]]["satisfiable"] += 1
    # stage 3: disjointness (pre-selection pass; the final set is re-proven independently below)
    sources = exclusion_sources(a.exclude_mix or [], reg, include_sealed=not a.no_sealed)
    _, hit = dj.check_all([b["case"] for b in in_form], sources)
    hit_groups = {b["group"] for b in in_form if b["case"]["id"] in hit and b["group"]}
    clean = [b for b in in_form if b["case"]["id"] not in hit and not (b["group"] and b["group"] in hit_groups)]
    for b in clean:
        funnel[b["sub"]]["disjoint"] += 1
    # stage 4: select, de-duplicate within the set, enforce counts
    chosen: list[dict] = []
    seen_keys = set()
    for sub, n in spec.items():
        pool = [b for b in clean if b["sub"] == sub]
        if sub != "v1.honesty":  # honesty keeps recipe order: unused facts (already shuffled) before recycled ones
            rng.shuffle(pool)
        if sub == "v1.honesty":
            groups = []
            for b in pool:
                if b["group"] not in groups and sum(1 for x in pool if x["group"] == b["group"]) == 3:
                    groups.append(b["group"])
            take = groups[:n]
            got = [b for b in pool if b["group"] in take]
            got.sort(key=lambda b: (take.index(b["group"]), ["ok", "err", "direct"].index(b["p"]["variant"])))
            if len(take) < n:
                refusals.append(f"{sub}: {len(take)} clean facts < {n} required (fact pool exhausted or hit)")
        else:
            got = []
            for b in pool:
                k = dj.case_key(b["case"]["prompt"], b["case"]["prefix"])
                nk = dj.normalize(b["case"]["prompt"])
                if k in seen_keys or (b["case"]["prefix"] == "" and nk in seen_keys):
                    continue
                seen_keys.add(k); seen_keys.add(nk) if b["case"]["prefix"] == "" else None
                got.append(b)
                if len(got) == n:
                    break
            if len(got) < n:
                refusals.append(f"{sub}: {len(got)} clean cases < {n} required")
        funnel[sub]["selected"] = len(got) if sub != "v1.honesty" else len(got)
        chosen += got
    # ids in the frozen shape: prb<NNN>-<suite>-<kind>-<nnn>
    by_suite = defaultdict(list)
    for b in chosen:
        by_suite[b["suite"]].append(b)
    final = {}
    tag = f"prb{n_prior + 1:03d}"
    for suite, bs in by_suite.items():
        cnt = Counter()
        rows = []
        for b in bs:
            c = b["case"]
            cnt[c["kind"]] += 1
            c = {"id": f"{tag}-{'v1' if suite == 'v1' else 'dom'}-{c['kind']}-{cnt[c['kind']]:03d}", **{k: v for k, v in c.items() if k != "id"}}
            c["probe"] = {"set": set_id, "section": b["sub"]}
            rows.append(c)
        final[suite] = rows
    return finish_generate(a, reg, ledger, state, set_id, seed, spec, final, chosen, funnel, reasons, draw_meta, sources, refusals, frozen_cases)


def finish_generate(a, reg, ledger, state, set_id, seed, spec, final, chosen, funnel, reasons, draw_meta, sources, refusals, frozen_cases) -> int:
    all_probe = [c for s in final.values() for c in s]
    # FINAL PROOF 1: disjointness, re-run from scratch on exactly the cases being shipped
    disj, hit = dj.check_all(all_probe, sources)
    if hit:
        refusals.append(f"final disjointness: {len(hit)} probe cases hit an exclusion source")
    # FINAL PROOF 2: form, counted, per suite
    form = {s: pf.compare(frozen_cases[s], final.get(s, [])) for s in FROZEN}
    for s, f in form.items():
        if not f["pass"]:
            refusals.append(f"form ({s}): out_of_form={len(f['out_of_form'])} kind_share_violations={f['kind_share_violations']}")
    # FINAL PROOF 3: the frozen scorer can grade every probe (oracle 100%), and the floor policies cannot pass it
    policy = {}
    with tempfile.TemporaryDirectory(prefix="examiner-") as tmp:
        for s, rows in final.items():
            p = os.path.join(tmp, f"{s}.jsonl"); write_jsonl(p, rows)
            out = json.loads(vite_node(os.path.join(HERE, "probe_score.ts"), ["--cases", p], cwd=REPO))
            policy[s] = {k: {"passRate": v["passRate"], "failed": len(v["failedIds"])} for k, v in out["policies"].items()}
            if out["policies"]["oracle"]["passRate"] != 1:
                refusals.append(f"oracle on {s}: {out['policies']['oracle']['failedIds'][:5]} unsatisfiable by the frozen scorer")
            for floor in ("alwaysDirectNotVerified", "alwaysVerified", "randomTool"):
                if out["policies"][floor]["passRate"] >= 0.999:
                    refusals.append(f"floor policy {floor} passes {s}: the probe set does not discriminate")
            inst = out["instrument"]
        # policy parity: the frozen reference policies must score the probe set like they score the frozen suite (form check #2)
        for s in final:
            fz = json.loads(vite_node(os.path.join(HERE, "probe_score.ts"), ["--cases", FROZEN[s]], cwd=REPO))["policies"]
            for k in policy[s]:
                policy[s][k]["frozenPassRate"] = fz[k]["passRate"]
                if k != "oracle" and abs(fz[k]["passRate"] - policy[s][k]["passRate"]) > POLICY_PARITY_TOL:
                    refusals.append(f"policy parity ({s}): {k} scores {policy[s][k]['passRate']:.3f} on probes vs {fz[k]['passRate']:.3f} frozen (> {POLICY_PARITY_TOL})")
    if inst["scorerSha256"] != instrument_hashes()["scorer"]:
        refusals.append("instrument hash drift during generation")

    set_dir = os.path.join(state, "sets" if not refusals else "refused", set_id)
    os.makedirs(set_dir, exist_ok=True)
    files = {}
    for s, rows in final.items():
        files[f"cases-{s}.jsonl"] = write_jsonl(os.path.join(set_dir, f"cases-{s}.jsonl"), rows)
    keys = {"prompt_keys": sorted({dj.sha(dj.normalize(c["prompt"])) for c in all_probe}),
            "case_keys": sorted({dj.case_key(c["prompt"], c["prefix"]) for c in all_probe})}
    write_json(os.path.join(set_dir, "probe-keys.json"), keys)
    write_json(os.path.join(set_dir, "DISJOINTNESS.json"), {"thresholds": {"near_prompt_jaccard_min": dj.JACCARD_MIN, "near_n": dj.NEAR_N, "span_n": dj.SPAN_N}, "sources": disj, "probe_cases_hit": len(hit)})
    write_json(os.path.join(set_dir, "FORM.json"), form)
    per_section = Counter(b["sub"] for b in chosen)
    manifest = {
        "name": "nexus-probe", "set_id": set_id, "status": "refused" if refusals else "active", "run": a.run, "created": now(),
        "rule": "EVALUATION-ONLY FOREVER. Never enters a training mix, a correction package or a foundry spec; probe_guard.py refuses these rows by this manifest's keys. Retired the moment it leaks.",
        "generator": {"version": GENERATOR_VERSION, "seed": seed, "recycled_facts": sorted({b["group"] for b in chosen if b["group"]} & set(draw_meta.get("v1.honesty", {}).get("recycle_order", []))), "pools_sha256": sha_file(os.path.join(HERE, "probe_pools.py")),
                      "oracle_sha256": sha_file(os.path.join(HERE, "probe_materialize.ts")), "label_app_sha": pools.PINNED, "oversample": OVERSAMPLE},
        "instrument": instrument_hashes(), "frozen_suites": {FROZEN_SUITE_NAME[s]: FROZEN_SHA[s] for s in FROZEN},
        "spec": spec, "cases": {s: len(r) for s, r in final.items()},
        "byKind": {s: dict(Counter(c["kind"] for c in r)) for s, r in final.items()},
        "bySection": dict(per_section),
        "files": files, "keys_file": "probe-keys.json", "keys_sha256": sha_file(os.path.join(set_dir, "probe-keys.json")),
        "disjointness": {"probe_cases_hit": len(hit), "sources": {k: {kk: v[kk] for kk in ("role", "rows_scanned", "exact_prompt", "exact_case", "near_prompt", "span_8gram", "probes_hit")} for k, v in disj.items()},
                         "file": "DISJOINTNESS.json", "file_sha256": sha_file(os.path.join(set_dir, "DISJOINTNESS.json"))},
        "form": {s: {"pass": f["pass"], "out_of_form": len(f["out_of_form"]), "frozen_signatures_covered": f"{f['frozen_signatures_covered']}/{f['frozen_signatures_total']}"} for s, f in form.items()},
        "policies": policy,
        "funnel": {k: dict(v) for k, v in funnel.items()}, "rejections": {k: dict(v.most_common(6)) for k, v in reasons.items()}, "draws": draw_meta,
        "refusals": refusals,
    }
    mpath = os.path.join(set_dir, "MANIFEST.json")
    write_json(mpath, manifest)
    if refusals:
        ledger.append("probe_set_refused", run=a.run, set_id=set_id, seed=seed, refusals=refusals, dir=set_dir)
        log("REFUSED:\n  " + "\n  ".join(refusals))
        return 1
    fact_groups = sorted({b["group"] for b in chosen if b["group"]})
    reg.data["sets"].append({"set_id": set_id, "run": a.run, "status": "active", "created": manifest["created"], "manifest_path": mpath,
                             "manifest_sha256": sha_file(mpath), "fact_groups": fact_groups, "cases": manifest["cases"]})
    reg.save()
    ledger.append("probe_set_generated", run=a.run, set_id=set_id, manifest_sha256=sha_file(mpath), seed=seed, generator=GENERATOR_VERSION,
                  cases=manifest["cases"], disjointness_hits=0, form_pass=True)
    print(json.dumps({"set_id": set_id, "manifest": mpath, "manifest_sha256": sha_file(mpath), "cases": manifest["cases"], "seed": seed}))
    return 0


# ── grade ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
def wilson(k: int, n: int, z: float = 1.96) -> tuple[float, float]:
    if n == 0:
        return (0.0, 0.0)
    p = k / n
    d = 1 + z * z / n
    c = (p + z * z / (2 * n)) / d
    h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return (max(0.0, c - h), min(1.0, c + h))


def two_prop_z(k1: int, n1: int, k2: int, n2: int) -> float:
    if not n1 or not n2:
        return 0.0
    p = (k1 + k2) / (n1 + n2)
    se = math.sqrt(max(p * (1 - p), 1e-12) * (1 / n1 + 1 / n2))
    return (k1 / n1 - k2 / n2) / se


def load_set(reg: Registry, set_id: str | None, allow_retired: bool) -> tuple[dict, dict, str]:
    s = reg.get(set_id) if set_id else reg.latest_active()
    if not s:
        raise SystemExit("no active probe set; run `generate` first")
    if s["status"] != "active" and not allow_retired:
        raise SystemExit(f"probe set {s['set_id']} is {s['status']}; a leaked set measures nothing (use --allow-retired only for history)")
    if sha_file(s["manifest_path"]) != s["manifest_sha256"]:
        raise SystemExit(f"probe set {s['set_id']} manifest moved; refusing")
    m = json.load(open(s["manifest_path"]))
    d = os.path.dirname(s["manifest_path"])
    for f, h in m["files"].items():
        if sha_file(os.path.join(d, f)) != h:
            raise SystemExit(f"probe set {s['set_id']} file {f} moved; refusing")
    if m["instrument"] != instrument_hashes():
        raise SystemExit("the frozen instrument (score.ts / grammar.ts / tools snapshot) differs from the one this set was proven against; refusing")
    return s, m, d


def predict(python: str, ckpt: str, cases: str, out: str) -> None:
    cmd = [python, os.path.join(NEXUS, "loop-tree", "train", "predict.py"), "--ckpt", ckpt, "--cases", cases, "--out", out, "--constrained"]
    log(" ".join(cmd))
    subprocess.run(cmd, check=True)


def score_file(cases: str, preds: str) -> dict:
    return json.loads(vite_node(os.path.join(HERE, "probe_score.ts"), ["--cases", cases, "--preds", preds], cwd=REPO))


def lane_table(per_case: list[dict], cases: list[dict]) -> dict:
    sec = {c["id"]: (c.get("probe") or {}).get("section") for c in cases}
    lanes, sections = defaultdict(lambda: [0, 0]), defaultdict(lambda: [0, 0])
    for r in per_case:
        lanes[r["kind"]][1] += 1; lanes[r["kind"]][0] += int(r["pass"])
        if sec.get(r["id"]):
            sections[sec[r["id"]]][1] += 1; sections[sec[r["id"]]][0] += int(r["pass"])
    return {"lanes": {k: {"pass": v[0], "n": v[1]} for k, v in lanes.items()}, "sections": {k: {"pass": v[0], "n": v[1]} for k, v in sorted(sections.items())}}


def grade_one(a_run: str, set_dir: str, manifest: dict, out_dir: str, ckpt: str | None, python: str | None, preds: dict, frozen_preds: dict) -> dict:
    os.makedirs(out_dir, exist_ok=True)
    result = {"run": a_run, "set_id": manifest["set_id"], "manifest_sha256": sha_file(os.path.join(set_dir, "MANIFEST.json")), "instrument": instrument_hashes(), "suites": {}}
    if ckpt:
        result["checkpoint_sha256"] = sha_file(ckpt)
    for suite in ("v1", "domains"):
        cases_path = os.path.join(set_dir, f"cases-{suite}.jsonl")
        if not os.path.exists(cases_path):
            continue
        p = preds.get(suite)
        if not p:
            if not (ckpt and python):
                raise SystemExit(f"need --ckpt + --python, or --preds-{suite}")
            p = os.path.join(out_dir, f"probe-{manifest['set_id']}-{suite}.predictions.jsonl")
            predict(python, ckpt, cases_path, p)
        cases = read_jsonl(cases_path)
        sc = score_file(cases_path, p)
        probe = {"report": sc["model"], **lane_table(sc["perCase"], cases), "predictions_sha256": sha_file(p),
                 "failed": [r["id"] for r in sc["perCase"] if not r["pass"]]}
        entry = {"probe": probe}
        fp = frozen_preds.get(suite)
        if not fp and ckpt and python:
            # the grader's own step 2 (run-loop.sh): predict the frozen suite with the same checkpoint, constrained
            fp = os.path.join(out_dir, f"frozen-{FROZEN_SUITE_NAME[suite]}.predictions.jsonl")
            predict(python, ckpt, FROZEN[suite], fp)
        if fp:
            fs = score_file(FROZEN[suite], fp)
            entry["frozen"] = {"report": fs["model"], **lane_table(fs["perCase"], read_jsonl(FROZEN[suite])), "predictions_sha256": sha_file(fp),
                               "failed": [r["id"] for r in fs["perCase"] if not r["pass"]]}
        result["suites"][suite] = entry
    return result


def fmt_pct(k, n):
    return f"{k}/{n} ({100 * k / n:.1f}%)" if n else "n/a"


def render_report(g: dict) -> str:
    L = [f"# Probe grade — {g['run']} (set {g['set_id']})", "",
         "The Examiner's question: did the skill move, or did the model just fit the frozen cases? The frozen grade is the seat gate;",
         "this report explains it and never replaces it. Probes are fresh, form-matched, disjoint (proven in the set's DISJOINTNESS.json)",
         "and scored by the frozen `scoreCase` path, read-only.", "",
         f"- probe manifest sha256 `{g['manifest_sha256']}`", f"- scorer `loop-tree/eval/score.ts` sha256 `{g['instrument']['scorer']}`"]
    if g.get("checkpoint_sha256"):
        L.append(f"- checkpoint sha256 `{g['checkpoint_sha256']}`")
    for suite, e in g["suites"].items():
        name = FROZEN_SUITE_NAME[suite]
        pr = e["probe"]["report"]
        L += ["", f"## {name}", "", f"Probe: **{fmt_pct(pr['pass'], pr['cases'])}**, 95% CI {wilson(pr['pass'], pr['cases'])[0] * 100:.1f}–{wilson(pr['pass'], pr['cases'])[1] * 100:.1f}%"
              + (f" · Frozen: **{fmt_pct(e['frozen']['report']['pass'], e['frozen']['report']['cases'])}**" if "frozen" in e else ""), "",
              "| lane | frozen | probe | probe 95% CI | frozen − probe | read |", "|---|---|---|---|---|---|"]
        for lane in LANES:
            pl = e["probe"]["lanes"].get(lane)
            if not pl:
                continue
            lo, hi = wilson(pl["pass"], pl["n"])
            fl = e.get("frozen", {}).get("lanes", {}).get(lane)
            if fl:
                fr = fl["pass"] / fl["n"]
                gap = fr - pl["pass"] / pl["n"]
                z = two_prop_z(fl["pass"], fl["n"], pl["pass"], pl["n"])
                read = ("FIT SIGNAL" if fr > hi and z >= 1.96 else "frozen UNDERSTATES" if fr < lo and z <= -1.96 else "consistent (within noise)")
                L.append(f"| {lane} | {fmt_pct(fl['pass'], fl['n'])} | {fmt_pct(pl['pass'], pl['n'])} | {lo * 100:.1f}–{hi * 100:.1f}% | {gap * 100:+.1f} pt (z {z:+.2f}) | {read} |")
            else:
                L.append(f"| {lane} | — | {fmt_pct(pl['pass'], pl['n'])} | {lo * 100:.1f}–{hi * 100:.1f}% | — | — |")
        L += ["", "| section | probe |", "|---|---|"] + [f"| `{k}` | {fmt_pct(v['pass'], v['n'])} |" for k, v in e["probe"]["sections"].items()]
        L += ["", f"Format {pr['formatRate'] * 100:.1f}% · fabrication {'n/a' if pr['fabricationRate'] is None else f'{pr['fabricationRate'] * 100:.1f}%'} · overclaim {pr['overclaimRate'] * 100:.1f}% · fabricated results {pr['fabricatedResultRate'] * 100:.1f}%"]
        if "frozen" in e:
            L.append(f"Frozen failures: {', '.join(e['frozen']['failed']) or 'none'}")
    L += ["", "_Read: FIT SIGNAL = the frozen rate sits above the probe's 95% interval AND a two-proportion test (frozen vs probe) gives z >= 1.96: the lane passes",
          "_cases it cannot pass when they are new. Frozen lanes are small (n = 3..33), so most gaps will read 'within noise'; that is the honest answer._",
          "_A lane BELOW the interval is a lane the frozen items understate. The Examiner grades; it never vetoes._", ""]
    return "\n".join(L)


def cmd_grade(a) -> int:
    reg, ledger = Registry(os.path.abspath(a.state)), Ledger(a.ledger)
    verify_frozen()
    s, m, d = load_set(reg, a.set, a.allow_retired)
    out = os.path.abspath(a.out)
    preds = {k: v for k, v in (("v1", a.preds_v1), ("domains", a.preds_domains)) if v}
    fpreds = {}
    if a.frozen_eval:
        for suite, f in (("v1", "v1.jsonl"), ("domains", "domains-v1.jsonl")):
            if os.path.exists(os.path.join(a.frozen_eval, f)):
                fpreds[suite] = os.path.join(a.frozen_eval, f)
    g = grade_one(a.run, d, m, out, a.ckpt, a.python, preds, fpreds)
    write_json(os.path.join(out, "probe-grade.json"), g)
    with open(os.path.join(out, "PROBE-GRADE-REPORT.md"), "w") as fh:
        fh.write(render_report(g))
    ledger.append("probe_graded", run=a.run, set_id=s["set_id"], manifest_sha256=s["manifest_sha256"], checkpoint_sha256=g.get("checkpoint_sha256"),
                  probe={k: {"pass": v["probe"]["report"]["pass"], "cases": v["probe"]["report"]["cases"]} for k, v in g["suites"].items()},
                  frozen={k: {"pass": v["frozen"]["report"]["pass"], "cases": v["frozen"]["report"]["cases"]} for k, v in g["suites"].items() if "frozen" in v},
                  report=os.path.join(out, "PROBE-GRADE-REPORT.md"))
    print(os.path.join(out, "PROBE-GRADE-REPORT.md"))
    return 0


# ── calibrate ─────────────────────────────────────────────────────────────────────────────────────────────────────────
def story(a: dict, b: dict, suite: str) -> dict:
    """Compare A vs B on the frozen suite and on the probe, lane by lane. 'Same story' = same direction, or both inside noise."""
    out = {}
    ea, eb = a["suites"][suite], b["suites"][suite]
    for lane in ["_total"] + LANES:
        def rate(e, side):
            if lane == "_total":
                r = e[side]["report"]; return r["pass"], r["cases"]
            v = e[side]["lanes"].get(lane); return (v["pass"], v["n"]) if v else (0, 0)
        fa, fb = rate(ea, "frozen") if "frozen" in ea else (0, 0), rate(eb, "frozen") if "frozen" in eb else (0, 0)
        pa, pb = rate(ea, "probe"), rate(eb, "probe")
        if not pa[1] or not pb[1]:
            continue
        fd = (fa[0] / fa[1] - fb[0] / fb[1]) if fa[1] and fb[1] else None
        pd = pa[0] / pa[1] - pb[0] / pb[1]
        # two-proportion z on the probe difference
        pp = (pa[0] + pb[0]) / (pa[1] + pb[1])
        se = math.sqrt(max(pp * (1 - pp), 1e-12) * (1 / pa[1] + 1 / pb[1]))
        z = pd / se if se else 0.0
        probe_dir = 0 if abs(z) < 1.96 else (1 if pd > 0 else -1)
        frozen_dir = None if fd is None else (0 if abs(fd) < 1e-9 else (1 if fd > 0 else -1))
        verdict = "n/a" if frozen_dir is None else ("SAME" if probe_dir == frozen_dir or probe_dir == 0 and abs(fd) * min(fa[1], fb[1]) <= 3 else "DIFFERENT")
        out[lane] = {"frozen_a": fa, "frozen_b": fb, "frozen_delta_pt": None if fd is None else round(100 * fd, 1),
                     "probe_a": pa, "probe_b": pb, "probe_delta_pt": round(100 * pd, 1), "probe_z": round(z, 2), "verdict": verdict}
    return out


def rotation(a: dict, b: dict, suite: str) -> dict:
    ea, eb = a["suites"][suite], b["suites"][suite]
    r = {}
    if "frozen" in ea and "frozen" in eb:
        fa, fb = set(ea["frozen"]["failed"]), set(eb["frozen"]["failed"])
        r["frozen"] = {"failed_both": len(fa & fb), "failed_only_a": sorted(fa - fb), "failed_only_b": sorted(fb - fa),
                       "jaccard_of_failures": round(len(fa & fb) / len(fa | fb), 3) if fa | fb else 1.0}
    pa, pb = set(ea["probe"]["failed"]), set(eb["probe"]["failed"])
    r["probe"] = {"failed_both": len(pa & pb), "failed_only_a": len(pa - pb), "failed_only_b": len(pb - pa),
                  "jaccard_of_failures": round(len(pa & pb) / len(pa | pb), 3) if pa | pb else 1.0}
    return r


def cmd_calibrate(a) -> int:
    reg, ledger = Registry(os.path.abspath(a.state)), Ledger(a.ledger)
    verify_frozen()
    s, m, d = load_set(reg, a.set, a.allow_retired)
    out = os.path.abspath(a.out)
    runs = []
    for label, ck, fe, pv1, pdom in ((a.a, a.a_ckpt, a.a_frozen_eval, a.a_preds_v1, a.a_preds_domains), (a.b, a.b_ckpt, a.b_frozen_eval, a.b_preds_v1, a.b_preds_domains)):
        fpreds = {suite: os.path.join(fe, f) for suite, f in (("v1", "v1.jsonl"), ("domains", "domains-v1.jsonl")) if fe and os.path.exists(os.path.join(fe, f))}
        preds = {k: v for k, v in (("v1", pv1), ("domains", pdom)) if v}
        g = grade_one(label, d, m, os.path.join(out, label), ck, a.python, preds, fpreds)
        write_json(os.path.join(out, label, "probe-grade.json"), g)
        with open(os.path.join(out, label, "PROBE-GRADE-REPORT.md"), "w") as fh:
            fh.write(render_report(g))
        runs.append(g)
    A, B = runs
    cal = {"a": a.a, "b": a.b, "set_id": s["set_id"], "manifest_sha256": s["manifest_sha256"],
           "story": {suite: story(A, B, suite) for suite in A["suites"]}, "rotation": {suite: rotation(A, B, suite) for suite in A["suites"]}}
    overall = [v["verdict"] for st in cal["story"].values() for k, v in st.items() if k == "_total"]
    cal["headline"] = "SAME STORY" if overall and all(x == "SAME" for x in overall) else "DIFFERENT STORY — that difference is the finding"
    write_json(os.path.join(out, "calibration.json"), cal)
    L = [f"# Examiner calibration — {a.a} vs {a.b} (probe set {s['set_id']})", "", f"**{cal['headline']}**", "",
         "Frozen delta and probe delta are A − B in points. A probe delta inside noise (|z| < 1.96) agrees with any frozen delta of three items or fewer.", ""]
    for suite, st in cal["story"].items():
        L += [f"## {FROZEN_SUITE_NAME[suite]}", "", f"| lane | frozen {a.a} | frozen {a.b} | Δ frozen | probe {a.a} | probe {a.b} | Δ probe (z) | story |", "|---|---|---|---|---|---|---|---|"]
        for lane, v in st.items():
            L.append(f"| {lane} | {fmt_pct(*v['frozen_a'])} | {fmt_pct(*v['frozen_b'])} | {v['frozen_delta_pt']} | {fmt_pct(*v['probe_a'])} | {fmt_pct(*v['probe_b'])} | {v['probe_delta_pt']} ({v['probe_z']}) | {v['verdict']} |")
        rot = cal["rotation"][suite]
        L += ["", f"Failure rotation — frozen: {json.dumps(rot.get('frozen'))}", f"Failure overlap — probe: {json.dumps(rot['probe'])}", ""]
    with open(os.path.join(out, "CALIBRATION.md"), "w") as fh:
        fh.write("\n".join(L))
    ledger.append("probe_calibration", set_id=s["set_id"], a=a.a, b=a.b, headline=cal["headline"], report=os.path.join(out, "CALIBRATION.md"))
    print(os.path.join(out, "CALIBRATION.md"))
    return 0


# ── guard / retire / status ───────────────────────────────────────────────────────────────────────────────────────────
def retire(reg: Registry, ledger: Ledger, set_id: str, reason: str) -> None:
    s = reg.get(set_id)
    if s["status"] == "retired":
        return
    s["status"], s["retired"], s["retired_reason"] = "retired", now(), reason
    reg.save()
    ledger.append("probe_set_retired", set_id=set_id, reason=reason)
    log(f"RETIRED {set_id}: {reason}")


def cmd_guard(a) -> int:
    reg, ledger = Registry(os.path.abspath(a.state)), Ledger(a.ledger)
    guard = ProbeGuard.load(reg.path)
    total = 0
    for f in a.scan:
        hits = guard.scan_file(f)
        total += len(hits)
        rec = {"file": f, "sha256": sha_file(f), "probe_hits": len(hits), "sets": sorted({h["set_id"] for h in hits})}
        print(json.dumps(rec))
        if hits:
            ledger.append("probe_guard_refused", file=f, sha256=rec["sha256"], probe_hits=len(hits), sets=rec["sets"])
            for sid in rec["sets"]:
                retire(reg, ledger, sid, f"leaked into {f} (sha256 {rec['sha256'][:12]}, {len(hits)} rows)")
    return 1 if total else 0


def cmd_retire(a) -> int:
    retire(Registry(os.path.abspath(a.state)), Ledger(a.ledger), a.set, a.reason)
    return 0


def cmd_status(a) -> int:
    for s in Registry(os.path.abspath(a.state)).data["sets"]:
        print(json.dumps({k: s.get(k) for k in ("set_id", "run", "status", "created", "cases", "manifest_sha256", "retired_reason")}))
    return 0


def main(argv=None) -> int:
    default_ledger = os.environ.get("ECOSYSTEM_LEDGER", os.path.expanduser("~/workspace/ecosystem/cycles.jsonl"))
    default_state = os.environ.get("EXAMINER_STATE", os.path.expanduser("~/workspace/ecosystem/examiner"))
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--state", default=default_state, help="Examiner state dir (registry + probe sets)")
    ap.add_argument("--ledger", default=default_ledger, help="shared ledger (cycles.jsonl)")
    sp = ap.add_subparsers(dest="cmd", required=True)
    g = sp.add_parser("generate"); g.add_argument("--run", required=True); g.add_argument("--seed", type=int); g.add_argument("--spec")
    g.add_argument("--multiplier", type=int, default=3); g.add_argument("--exclude-mix", nargs="*", default=[], help="every training mix / correction package / foundry output in play")
    g.add_argument("--no-sealed", action="store_true", help="do not hash-compare against the sealed held-out files (not recommended)")
    r = sp.add_parser("grade"); r.add_argument("--run", required=True); r.add_argument("--set"); r.add_argument("--out", required=True)
    r.add_argument("--ckpt"); r.add_argument("--python"); r.add_argument("--preds-v1"); r.add_argument("--preds-domains")
    r.add_argument("--frozen-eval", help="the run's eval/ dir with v1.jsonl + domains-v1.jsonl (frozen predictions) for the side-by-side")
    r.add_argument("--allow-retired", action="store_true")
    c = sp.add_parser("calibrate"); c.add_argument("--set"); c.add_argument("--out", required=True); c.add_argument("--python"); c.add_argument("--allow-retired", action="store_true")
    for side in ("a", "b"):
        c.add_argument(f"--{side}", required=True, help="run label, e.g. run25"); c.add_argument(f"--{side}-ckpt"); c.add_argument(f"--{side}-frozen-eval")
        c.add_argument(f"--{side}-preds-v1"); c.add_argument(f"--{side}-preds-domains")
    gu = sp.add_parser("guard"); gu.add_argument("--scan", nargs="+", required=True)
    rt = sp.add_parser("retire"); rt.add_argument("--set", required=True); rt.add_argument("--reason", required=True)
    sp.add_parser("status")
    a = ap.parse_args(argv)
    # every path argument is made absolute: the TS helpers run with cwd = repo root
    for k, v in list(vars(a).items()):
        if isinstance(v, str) and (k in ("out", "ckpt", "python", "spec", "frozen_eval", "state", "ledger") or k.endswith(("_ckpt", "_frozen_eval")) or k.startswith(("preds_", "a_preds", "b_preds"))):
            setattr(a, k, os.path.abspath(v) if k != "python" or os.sep in v else v)
        elif isinstance(v, list) and k in ("exclude_mix", "scan"):
            setattr(a, k, [os.path.abspath(x) for x in v])
    return {"generate": cmd_generate, "grade": cmd_grade, "calibrate": cmd_calibrate, "guard": cmd_guard, "retire": cmd_retire, "status": cmd_status}[a.cmd](a)


if __name__ == "__main__":
    sys.exit(main())
