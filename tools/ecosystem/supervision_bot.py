#!/usr/bin/env python3
"""supervision_bot.py — ecosystem office #6 (monitor), live mode.

Observe -> judge -> steer between steps -> record with attribution.

Input : the ForgeClaw step-ledger export (`forgeclaw-step-ledger` v1, written by
        src/lib/supervision/stepLedger.ts -> buildStepLedgerExport).
Output: - every observation, judgment, steering action and proposal appended to the shared
          ledger (cycles.jsonl), one JSON object per line, attributed to this office;
        - directives for LIVE turns, in the exact shape src/lib/supervision/steering.ts accepts
          (`--directives-out`, a JSON array).

Judged rules (the owner's): stall, wrong-route-image, research-no-sources, bad-render, search-early.

Steering is confined to the PRE-REGISTERED table below (STEER_REGISTRY). It is frozen in code:
a rules file may only DISABLE a rule or LOWER its thresholds' tolerance; any attempt to add a
steer action, a new rule, or a different directive kind is refused and written to the ledger as a
proposal for the owner. The bot never widens its own rules.

Corrections become training pairs ONLY as proposals (`kind: "correction-pair", status: "proposed"`)
for the standing admission path (Foundry -> guards -> preflight). This bot never trains.

Honest limits:
- A halt applies BETWEEN steps: a step already executing inside a GitHub Actions run finishes on its
  own (cancel + re-dispatch is the next step; see steering.ts header).
- Transport: the app's directive channel is same-origin storage. Delivering --directives-out into a
  running browser is not automated by this file; until a transport lands, it is an operator hand-off.
- A note on a Qwen/Nexus turn is recorded by the app, not delivered (those workflows never read the
  system prompt); the bot still issues it so the ledger shows what was asked.

Usage:
  supervision_bot.py --ledger forgeclaw-step-ledger.json --cycles cycles.jsonl --directives-out directives.json
  supervision_bot.py --check
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from typing import Any

OFFICE = {"role": "bot", "name": "supervision_bot", "office": "6-monitor"}
MODE = "live"

# ── Pre-registered steering (frozen) ────────────────────────────────────────────────────────────
# rule -> the ONLY directive kind the bot may issue for it, on a LIVE turn. Rules absent here are
# judge-and-propose only.
STEER_REGISTRY: dict[str, str] = {
    "stall": "halt-turn",
    "wrong-route-image": "note",
    "research-no-sources": "note",
}
JUDGED_RULES = ("stall", "wrong-route-image", "research-no-sources", "bad-render", "search-early")

DEFAULT_THRESHOLDS = {
    # Healthy time per step, ms. Workflow steps (GitHub Actions) are slow by nature; hosted steps are not.
    "healthy_workflow_step_ms": 10 * 60 * 1000,
    "healthy_hosted_step_ms": 2 * 60 * 1000,
    # "Far past healthy": a step this many times its healthy time with no progress is a stall.
    "stall_factor": 3.0,
    # A search that returned fewer results than this and was not followed by another search stopped early.
    "search_min_results": 3,
    # Directives the bot issues expire this long after issue (and always with their turn).
    "directive_ttl_ms": 15 * 60 * 1000,
}
WORKFLOW_PROVIDERS = {"qwen", "corpus", "nexus", "nexus-intelligence", "deepseek"}
SOURCE_TOOLS = {"deep_research", "web_search", "fetch_url", "browse_url", "read_url"}
SEARCH_TOOLS = {"web_search", "deep_research"}
NOTE_TEXT = {
    "wrong-route-image": "The owner asked for an image. Answer by calling generate_image; do not answer in text.",
    "research-no-sources": "This is a research request and no readable source has been gathered yet. Gather sources "
                           "(deep_research or web_search) before answering; never answer from memory as if sourced.",
}


def registry_fingerprint() -> str:
    blob = json.dumps({"steer": STEER_REGISTRY, "judged": JUDGED_RULES}, sort_keys=True).encode()
    return hashlib.sha256(blob).hexdigest()[:16]


def now_iso(now: datetime) -> str:
    return now.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def parse_ts(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None


# ── Rules file: may only narrow ─────────────────────────────────────────────────────────────────
def load_rules(path: str | None) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Returns (effective config, refused widening attempts)."""
    config = {"enabled": set(JUDGED_RULES), "steer": dict(STEER_REGISTRY), "thresholds": dict(DEFAULT_THRESHOLDS)}
    refused: list[dict[str, Any]] = []
    if not path:
        return config, refused
    with open(path, encoding="utf-8") as fh:
        raw = json.load(fh)
    for rule in raw.get("disable", []):
        config["enabled"].discard(rule)
        config["steer"].pop(rule, None)
    for rule, kind in (raw.get("steer") or {}).items():
        if STEER_REGISTRY.get(rule) != kind:
            refused.append({"attempt": "steer", "rule": rule, "kind": kind,
                            "reason": "not in the pre-registered steering table; the bot never widens its own rules"})
        elif rule not in config["enabled"]:
            refused.append({"attempt": "steer", "rule": rule, "kind": kind, "reason": "rule is disabled"})
    for rule in raw.get("rules", []):
        if rule not in JUDGED_RULES:
            refused.append({"attempt": "rule", "rule": rule, "reason": "unregistered rule"})
    for key, value in (raw.get("thresholds") or {}).items():
        if key not in DEFAULT_THRESHOLDS or not isinstance(value, (int, float)):
            refused.append({"attempt": "threshold", "key": key, "reason": "unknown threshold"})
            continue
        # Narrowing only: stricter supervision means shorter healthy times / a lower stall factor / more results
        # required / shorter directive life. A looser value is a widening and is refused.
        stricter = value >= DEFAULT_THRESHOLDS[key] if key == "search_min_results" else value <= DEFAULT_THRESHOLDS[key]
        if stricter and value > 0:
            config["thresholds"][key] = value
        else:
            refused.append({"attempt": "threshold", "key": key, "value": value, "reason": "would loosen supervision"})
    return config, refused


# ── Judgment ────────────────────────────────────────────────────────────────────────────────────
def ok_tools(turn: dict[str, Any]) -> list[dict[str, Any]]:
    return [t for s in turn.get("steps", []) for t in s.get("tools", []) if t.get("outcome") == "ok"]


def all_tools(turn: dict[str, Any]) -> list[dict[str, Any]]:
    return [t for s in turn.get("steps", []) for t in s.get("tools", [])]


def result_count(head: str) -> int | None:
    if re.match(r"^\s*No results\b", head, re.I):
        return 0
    m = re.search(r"\b(\d+)\s+(?:results?|sources?)\b", head, re.I)
    return int(m.group(1)) if m else None


def judge_turn(turn: dict[str, Any], live: bool, now: datetime, cfg: dict[str, Any]) -> list[dict[str, Any]]:
    th = cfg["thresholds"]
    enabled = cfg["enabled"]
    found: list[dict[str, Any]] = []
    intent = turn.get("intent") or {}
    steps = turn.get("steps") or []
    oks = ok_tools(turn)

    if "stall" in enabled and live:
        healthy = th["healthy_workflow_step_ms"] if turn.get("provider") in WORKFLOW_PROVIDERS else th["healthy_hosted_step_ms"]
        since = parse_ts(steps[-1]["endedAt"]) if steps else parse_ts(turn.get("startedAt"))
        if since is not None:
            waited = (now - since).total_seconds() * 1000
            if waited > healthy * th["stall_factor"]:
                found.append({"rule": "stall", "evidence": {"waited_ms": int(waited), "healthy_ms": healthy,
                                                             "after_step": len(steps), "last_stop": steps[-1]["stopReason"] if steps else None}})

    if "wrong-route-image" in enabled and intent.get("image"):
        made = any(t["name"] == "generate_image" for t in oks)
        if live:
            # Still running, a text-only step done, no generator call yet: steer before the turn ends in text.
            if steps and not made and not any(t["name"] == "generate_image" for t in all_tools(turn)):
                found.append({"rule": "wrong-route-image", "evidence": {"steps": len(steps), "generate_image_called": False}})
        elif not made or not (turn.get("reply") or {}).get("image"):
            found.append({"rule": "wrong-route-image", "evidence": {"generate_image_ok": made, "reply_image": bool((turn.get("reply") or {}).get("image"))}})

    if "research-no-sources" in enabled and intent.get("research"):
        sourced = any(t["name"] in SOURCE_TOOLS for t in oks)
        if not sourced and (steps or not live):
            found.append({"rule": "research-no-sources", "evidence": {"source_tools_ok": 0, "steps": len(steps)}})

    if "bad-render" in enabled and not live:
        reply = turn.get("reply")
        if turn.get("outcome") in ("completed", "blocked") and reply is not None and (reply.get("empty") or reply.get("chars", 0) == 0):
            found.append({"rule": "bad-render", "evidence": {"reply": reply, "outcome": turn.get("outcome")}})

    if "search-early" in enabled:
        searches = [(i, t) for i, s in enumerate(steps) for t in s.get("tools", []) if t["name"] in SEARCH_TOOLS]
        if searches:
            i, last = searches[-1]
            n = result_count(last.get("head", ""))
            ended = not live or i < len(steps) - 1
            if n is not None and n < th["search_min_results"] and ended:
                found.append({"rule": "search-early", "evidence": {"tool": last["name"], "results": n, "min": th["search_min_results"]}})
    return found


# ── Ledger I/O ──────────────────────────────────────────────────────────────────────────────────
def read_cycles(path: str) -> list[dict[str, Any]]:
    if not os.path.exists(path):
        return []
    out = []
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if line:
                try:
                    out.append(json.loads(line))
                except json.JSONDecodeError:
                    continue
    return out


def append_cycles(path: str, records: list[dict[str, Any]]) -> None:
    if not records:
        return
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "a", encoding="utf-8") as fh:
        for rec in records:
            fh.write(json.dumps(rec, sort_keys=True, ensure_ascii=False) + "\n")


def load_export(path: str) -> dict[str, Any]:
    with open(path, encoding="utf-8") as fh:
        data = json.load(fh)
    if data.get("format") != "forgeclaw-step-ledger" or data.get("version") != 1:
        raise ValueError("not a forgeclaw-step-ledger v1 export")
    return data


# ── One cycle ───────────────────────────────────────────────────────────────────────────────────
def run_cycle(export: dict[str, Any], cycles_path: str, now: datetime, rules_path: str | None = None) -> dict[str, Any]:
    cfg, refused = load_rules(rules_path)
    prior = read_cycles(cycles_path)
    steered = {(r.get("turnId"), r.get("rule")) for r in prior if r.get("kind") == "steering"}
    proposed = {(r.get("turnId"), r.get("rule")) for r in prior if r.get("kind") in ("correction-pair",)}
    cycle_id = f"sup-{now.strftime('%Y%m%dT%H%M%SZ')}-{hashlib.sha256(json.dumps(export, sort_keys=True).encode()).hexdigest()[:8]}"
    base = {"cycle_id": cycle_id, "office": OFFICE["office"], "actor": OFFICE["name"], "mode": MODE,
            "registry": registry_fingerprint(), "ts": now_iso(now)}
    records: list[dict[str, Any]] = []
    directives: list[dict[str, Any]] = []

    for item in refused:
        records.append({**base, "kind": "proposal", "subject": "rules-widening-refused", **item})

    turns = [(t, True) for t in export.get("live", [])] + [(t, False) for t in export.get("finished", [])]
    records.append({**base, "kind": "observation", "live_turns": len(export.get("live", [])),
                    "finished_turns": len(export.get("finished", [])), "export_at": export.get("exportedAt")})

    for turn, live in turns:
        tid = turn.get("turnId")
        for j in judge_turn(turn, live, now, cfg):
            rule = j["rule"]
            records.append({**base, "kind": "judgment", "turnId": tid, "provider": turn.get("provider"),
                            "live": live, "rule": rule, "evidence": j["evidence"]})
            kind = cfg["steer"].get(rule)
            if live and kind and (tid, rule) not in steered:
                directive = {
                    "id": f"{cycle_id}-{rule}-{tid}"[:160],
                    "turnId": tid,
                    "kind": kind,
                    "attribution": dict(OFFICE),
                    "issuedAt": now_iso(now),
                    "expiresAt": now_iso(now + timedelta(milliseconds=cfg["thresholds"]["directive_ttl_ms"])),
                    "text": NOTE_TEXT.get(rule) if kind == "note" else f"Stalled: {j['evidence']}",
                }
                directives.append(directive)
                steered.add((tid, rule))
                records.append({**base, "kind": "steering", "turnId": tid, "rule": rule, "directive": directive,
                                "status": "issued", "note": "applies between steps only; app records the applied event"})
            elif live and not kind:
                records.append({**base, "kind": "proposal", "turnId": tid, "rule": rule,
                                "subject": "steer-not-registered", "reason": "rule is judge-only; owner decides"})
            if not live and (tid, rule) not in proposed:
                # A correction becomes a training-pair PROPOSAL; admission is Foundry -> guards -> preflight, never here.
                records.append({**base, "kind": "correction-pair", "status": "proposed", "turnId": tid, "rule": rule,
                                "admission_path": "foundry->guards->preflight", "trains": False,
                                "observed": {"provider": turn.get("provider"), "steps": [s.get("stopReason") for s in turn.get("steps", [])],
                                             "outcome": turn.get("outcome")},
                                "expected": NOTE_TEXT.get(rule, rule)})
                proposed.add((tid, rule))

    append_cycles(cycles_path, records)
    return {"cycle_id": cycle_id, "records": records, "directives": directives}


# ── --check ─────────────────────────────────────────────────────────────────────────────────────
def _self_test() -> list[str]:
    fails: list[str] = []
    now = datetime(2026, 12, 2, 12, 0, tzinfo=timezone.utc)

    def iso(minutes_ago: float) -> str:
        return now_iso(now - timedelta(minutes=minutes_ago))

    def step(i: int, stop: str, ended_min_ago: float, tools: list[tuple[str, str, str]] = ()) -> dict[str, Any]:
        return {"index": i, "stopReason": stop, "startedAt": iso(ended_min_ago + 1), "endedAt": iso(ended_min_ago),
                "durationMs": 60000, "tools": [{"name": n, "outcome": o, "head": h} for n, o, h in tools]}

    export = {
        "format": "forgeclaw-step-ledger", "version": 1, "exportedAt": now_iso(now), "origin": "check",
        "live": [
            {"turnId": "stalled", "provider": "nexus-intelligence", "model": "m", "intent": {"image": False, "research": False},
             "startedAt": iso(60), "steps": [step(0, "nexus-tool-call", 45)], "steering": []},
            {"turnId": "img-text", "provider": "anthropic", "model": "m", "intent": {"image": True, "research": False},
             "startedAt": iso(1), "steps": [step(0, "model-step", 0.5)], "steering": []},
            {"turnId": "research-live", "provider": "qwen", "model": "m", "intent": {"image": False, "research": True},
             "startedAt": iso(2), "steps": [step(0, "deterministic-deep-research", 1, [("deep_research", "error", "[TOOL ERROR] none")])], "steering": []},
            {"turnId": "healthy", "provider": "qwen", "model": "m", "intent": {"image": False, "research": True},
             "startedAt": iso(2), "steps": [step(0, "deterministic-deep-research", 1, [("deep_research", "ok", "✓ 6 sources")])], "steering": []},
        ],
        "finished": [
            {"turnId": "empty", "provider": "anthropic", "model": "m", "intent": {"image": False, "research": False},
             "startedAt": iso(30), "endedAt": iso(29), "outcome": "completed", "steps": [step(0, "model-step", 29)],
             "steering": [], "reply": {"chars": 16, "image": False, "empty": True}},
            {"turnId": "short-search", "provider": "qwen", "model": "m", "intent": {"image": False, "research": True},
             "startedAt": iso(30), "endedAt": iso(29), "outcome": "completed",
             "steps": [step(0, "deterministic-research-web-fallback", 29, [("web_search", "ok", "✓ 1 results for x")]), step(1, "qwen-synthesis-complete", 29)],
             "steering": [], "reply": {"chars": 400, "image": False, "empty": False}},
        ],
    }
    with tempfile.TemporaryDirectory() as tmp:
        cycles = os.path.join(tmp, "cycles.jsonl")
        out = run_cycle(export, cycles, now)
        recs = out["records"]
        judged = {(r["turnId"], r["rule"]) for r in recs if r["kind"] == "judgment"}
        want = {("stalled", "stall"), ("img-text", "wrong-route-image"), ("research-live", "research-no-sources"),
                ("empty", "bad-render"), ("short-search", "search-early")}
        if not want <= judged:
            fails.append(f"missing judgments: {sorted(want - judged)}")
        if any(t == "healthy" for t, _ in judged):
            fails.append("healthy turn was judged")
        kinds = {(d["turnId"], d["kind"]) for d in out["directives"]}
        if kinds != {("stalled", "halt-turn"), ("img-text", "note"), ("research-live", "note")}:
            fails.append(f"unexpected directives: {sorted(kinds)}")
        for d in out["directives"]:
            if d["attribution"] != OFFICE or not d["turnId"] or not d.get("expiresAt") or not d.get("text"):
                fails.append(f"directive missing attribution/scope/expiry: {d['id']}")
        if any(d["turnId"] in ("empty", "short-search") for d in out["directives"]):
            fails.append("steered a finished turn")
        pairs = [r for r in recs if r["kind"] == "correction-pair"]
        if {p["turnId"] for p in pairs} != {"empty", "short-search"} or any(p["trains"] or p["status"] != "proposed" for p in pairs):
            fails.append("correction pairs must be proposals for finished turns only and never train")
        if any(r.get("actor") != OFFICE["name"] or r.get("office") != OFFICE["office"] for r in recs):
            fails.append("unattributed ledger record")
        on_disk = read_cycles(cycles)
        if len(on_disk) != len(recs):
            fails.append("ledger did not persist every record")
        # Idempotent: a second cycle over the same export does not re-steer or re-propose.
        again = run_cycle(export, cycles, now + timedelta(seconds=30))
        if again["directives"] or any(r["kind"] == "correction-pair" for r in again["records"]):
            fails.append("second cycle re-steered or re-proposed")

        # Never widens its own rules.
        rules = os.path.join(tmp, "rules.json")
        with open(rules, "w", encoding="utf-8") as fh:
            json.dump({"steer": {"bad-render": "halt-turn", "stall": "note"}, "rules": ["delete-everything"],
                       "thresholds": {"stall_factor": 50, "healthy_hosted_step_ms": 1000}, "disable": ["search-early"]}, fh)
        cfg, refused = load_rules(rules)
        if cfg["steer"] != {k: v for k, v in STEER_REGISTRY.items()}:
            fails.append("rules file changed the steering table")
        if cfg["thresholds"]["stall_factor"] != DEFAULT_THRESHOLDS["stall_factor"]:
            fails.append("rules file loosened stall_factor")
        if cfg["thresholds"]["healthy_hosted_step_ms"] != 1000:
            fails.append("rules file could not tighten a threshold")
        if "search-early" in cfg["enabled"]:
            fails.append("rules file could not disable a rule")
        if len(refused) != 4:
            fails.append(f"expected 4 refused widenings, got {len(refused)}")
        out3 = run_cycle(export, os.path.join(tmp, "c3.jsonl"), now, rules)
        if sum(1 for r in out3["records"] if r.get("subject") == "rules-widening-refused") != 4:
            fails.append("refused widenings were not written to the ledger")

        # Malformed export is refused, not guessed at.
        bad = os.path.join(tmp, "bad.json")
        with open(bad, "w", encoding="utf-8") as fh:
            json.dump({"format": "something-else"}, fh)
        try:
            load_export(bad)
            fails.append("accepted a non-ledger export")
        except ValueError:
            pass
    return fails


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--check", action="store_true", help="run the self-test and exit")
    ap.add_argument("--ledger", help="forgeclaw-step-ledger.json export")
    ap.add_argument("--cycles", default="cycles.jsonl", help="shared ledger (append-only JSONL)")
    ap.add_argument("--directives-out", help="write issued directives (steering.ts shape) to this JSON file")
    ap.add_argument("--rules", help="optional rules file; may only narrow the pre-registered rules")
    ap.add_argument("--now", help="ISO time override (for replays)")
    args = ap.parse_args(argv)

    if args.check:
        fails = _self_test()
        if fails:
            for f in fails:
                print(f"FAIL: {f}")
            print(f"supervision_bot --check: FAIL ({len(fails)})")
            return 1
        print(f"supervision_bot --check: PASS (registry {registry_fingerprint()})")
        return 0

    if not args.ledger:
        ap.error("--ledger is required (or --check)")
    now = parse_ts(args.now) if args.now else datetime.now(timezone.utc)
    if now is None:
        ap.error("--now is not an ISO time")
    out = run_cycle(load_export(args.ledger), args.cycles, now, args.rules)
    if args.directives_out:
        with open(args.directives_out, "w", encoding="utf-8") as fh:
            json.dump(out["directives"], fh, indent=2, ensure_ascii=False)
    counts: dict[str, int] = {}
    for r in out["records"]:
        counts[r["kind"]] = counts.get(r["kind"], 0) + 1
    print(json.dumps({"cycle_id": out["cycle_id"], "records": counts, "directives": len(out["directives"])}, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
