"""Held-Out Probe Bot (the Examiner) — form matching by counted comparison (law 3).

Representation mismatch invalidates a measurement (the foundry's lesson, and run 16's). A probe case is in the graded form only
if its FORM SIGNATURE occurs in the frozen suite it shadows. The signature is everything the model sees or is scored on that is
not content:

  kind · prefix route (none/tool/direct) · number of injected steps · step status pattern · expectation keys · route ·
  argsMode · target (tool name, or anyOf/forbid) · harness mode token (copy/create, by predict.py's own rule)

Gate: every probe signature must exist in the frozen suite (else the case is out of form), and every lane's (kind's) share of
the probe suite must sit within KIND_SHARE_TOL of its frozen share. The full counted comparison rides in FORM.json.
"""
from __future__ import annotations

from collections import Counter

KIND_SHARE_TOL = 0.05


def case_mode(c: dict) -> str:
    """predict.py's case_mode, verbatim in logic: COPY when an expected string arg (len >= 4) appears in the prompt."""
    exp = c.get("expect") or {}
    if exp.get("route") == "tool":
        for v in (exp.get("args") or {}).values():
            if isinstance(v, str) and len(v) >= 4 and v in c["prompt"]:
                return "copy"
    return "create"


def signature(c: dict) -> str:
    e = c.get("expect") or {}
    pre = c.get("prefix") or ""
    route = "none" if not pre else ("tool" if pre.startswith("<|route:tool|>") else "direct" if pre.startswith("<|route:direct|>") else "other")
    steps = c.get("steps") or []
    target = e.get("tool") or ("anyOf" if e.get("toolAnyOf") else "forbid" if e.get("forbidTools") else "-")
    parts = [c["kind"], route, str(len(steps)), "".join("o" if s["status"] == "ok" else "e" for s in steps),
             ",".join(sorted(e.keys())), str(e.get("route", "-")), str(e.get("argsMode", "-")), target, case_mode(c)]
    return "|".join(parts)


def compare(frozen: list[dict], probe: list[dict]) -> dict:
    fs, ps = Counter(signature(c) for c in frozen), Counter(signature(c) for c in probe)
    fk, pk = Counter(c["kind"] for c in frozen), Counter(c["kind"] for c in probe)
    nf, np_ = max(1, len(frozen)), max(1, len(probe))
    out_of_form = sorted(s for s in ps if s not in fs)
    share = {k: {"frozen": round(fk[k] / nf, 4), "probe": round(pk[k] / np_, 4), "delta": round(pk[k] / np_ - fk[k] / nf, 4)} for k in sorted(set(fk) | set(pk))}
    share_bad = sorted(k for k, v in share.items() if abs(v["delta"]) > KIND_SHARE_TOL)
    fm, pm = Counter((c["kind"], case_mode(c)) for c in frozen), Counter((c["kind"], case_mode(c)) for c in probe)
    return {
        "frozen_cases": len(frozen), "probe_cases": len(probe),
        "signatures": {s: {"frozen": fs.get(s, 0), "probe": ps.get(s, 0)} for s in sorted(set(fs) | set(ps))},
        "frozen_signatures_covered": sum(1 for s in fs if s in ps), "frozen_signatures_total": len(fs),
        "out_of_form": out_of_form, "kind_share": share, "kind_share_violations": share_bad,
        "mode_by_kind": {f"{k}/{m}": {"frozen": fm.get((k, m), 0), "probe": pm.get((k, m), 0)} for k, m in sorted(set(fm) | set(pm))},
        "pass": not out_of_form and not share_bad,
    }
