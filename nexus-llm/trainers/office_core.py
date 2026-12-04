#!/usr/bin/env python3
"""office_core.py — the shared engine of the trainer offices (Shell Commands Bot, Coding Bot).

One engine, two offices. Each office authors TRAINING ROW CANDIDATES for one benchmark section and nothing else.
What the engine enforces, for every office built on it:

- Communication: the shared ledger (cycles.jsonl, append-only, one JSON object per line) and the live feed (append-only
  JSONL). An office READS every other office's records before it acts (halts, Gauge verdicts on its section, admission
  refusals, peer batches it must not duplicate) and WRITES its own as it works.
- Reporting: through the Herald only. An office never posts to GitHub, chat, or any channel itself; it appends a
  `herald_request` to the Herald outbox and the ledger, and the Herald decides what reaches the owner.
- Form: every row is in the graded form the frozen instrument scores (benchmarks/SPEC.md): the trainer grammar
  (spec/grammar.md), checked with the harness's OWN instruments (harness/constrain.py: check_call for canonical call
  JSON against spec/tools.snapshot.json, allowed_evidence for the evidence rule), after verifying constrain.py against
  harness/MANIFEST.sha256. A form check is a PREFLIGHT, not a grade: grading belongs to the section Gauges.
- Minimal pairs: a conditional row never ships without its twin. The twins' contexts differ only in the declared varied
  term(s); their taught completions must differ. No prose-only rows: every row carries at least one tool call.
- Frozen disjointness: nothing that overlaps a frozen eval set ships (exact prompt, 8-word shingle, a frozen key's
  command, or any repository path a frozen key names). The benchmark files are hash-verified against SPEC.md first.
- Admission: rows leave an office only as a `proposed` batch in the admission inbox. The office never writes a run mix,
  never trains, never seats, never touches the frozen instrument, never grades its own rows.
- Check before cycle: an office's cycle counts only if a `check_passed` record exists in the ledger for the office's
  exact code hash. Otherwise the cycle is refused and the refusal is recorded.

Contracts NOT verified from this lane (see README.md): the real paths and record schemas of the ecosystem ledger, live
feed, Herald and admission inbox on the owner's machine (~/workspace/ecosystem). Defaults follow the examiner and
supervision bots (ECOSYSTEM_LEDGER -> ~/workspace/ecosystem/cycles.jsonl); every path is overridable.
"""
from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import pathlib
import re
import subprocess
import sys
from datetime import datetime, timezone
from difflib import SequenceMatcher
from typing import Any, Callable, Iterable

HERE = pathlib.Path(__file__).resolve().parent
NEXUS = HERE.parent
REPO = NEXUS.parent
HARNESS = NEXUS / "harness"
BENCH = NEXUS / "benchmarks"

ENGINE_VERSION = "trainer-office-core/1"
ECOSYSTEM = pathlib.Path(os.environ.get("ECOSYSTEM_DIR", os.path.expanduser("~/workspace/ecosystem")))
DEFAULT_LEDGER = os.environ.get("ECOSYSTEM_LEDGER", str(ECOSYSTEM / "cycles.jsonl"))
DEFAULT_FEED = os.environ.get("ECOSYSTEM_FEED", str(ECOSYSTEM / "feed.jsonl"))
DEFAULT_HERALD = os.environ.get("ECOSYSTEM_HERALD", str(ECOSYSTEM / "herald-outbox.jsonl"))
DEFAULT_ADMISSION = os.environ.get("ECOSYSTEM_ADMISSION", str(ECOSYSTEM / "admission" / "inbox"))

# The frozen benchmark files, hash-pinned by benchmarks/SPEC.md ("never trained on, never edited").
FROZEN_BENCH = {
    "eval-coding.jsonl": "8e20b6cfa024ab9147e6412fd1a23bc74ea2b39f60a2033f4cf5535fceff01a3",
    "eval-swarm.jsonl": "e5ba5013dd99f3a1b39b7d163c19e556405966e69a5dcbd08a2ed1c9b62b4adb",
}
# Every other frozen suite whose prompts must not leak into a row (shingle/prompt guard only).
FROZEN_PROMPT_DIRS = [NEXUS / "eval", NEXUS / "loop-tree" / "eval"]

ROW_KEYS = ("id", "synthetic", "prompt", "text", "kind", "mode", "copySpans", "guardian_eligible", "class_source",
            "section", "office", "family", "conditional", "pair_id", "pair_side", "varied", "generator")
TOKEN_RE = re.compile(r"<\|/?[a-z_]+(?::[a-z_]+)?\|>")
CALL_RE = re.compile(r"<\|call\|>(.*?)<\|/call\|>", re.S)
RESULT_RE = re.compile(r"<\|result:(ok|error)\|>(.*?)<\|/result\|>", re.S)


class OfficeError(Exception):
    """A refusal the office must record and stop on (never swallowed)."""


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def sha256_bytes(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def sha256_file(p: str | os.PathLike) -> str:
    return sha256_bytes(pathlib.Path(p).read_bytes())


def collapse(s: str) -> str:
    return " ".join(str(s).split())


def norm(s: str) -> str:
    return " ".join(re.findall(r"[a-z0-9]+", str(s).lower()))


# ── instruments: the harness's own form checks, manifest-verified ────────────────────────────────────────────────────
def load_constrain() -> Any:
    """Import harness/constrain.py only after its bytes match harness/MANIFEST.sha256 (STAGING.md, protocol step 2)."""
    want = None
    for line in (HARNESS / "MANIFEST.sha256").read_text().splitlines():
        parts = line.split()
        if len(parts) == 2 and parts[1] == "nexus-llm/harness/constrain.py":
            want = parts[0]
    if want is None:
        raise OfficeError("harness manifest has no entry for constrain.py")
    got = sha256_file(HARNESS / "constrain.py")
    if got != want:
        raise OfficeError(f"constrain.py does not match the harness manifest ({got[:12]} != {want[:12]}); stop")
    spec = importlib.util.spec_from_file_location("nexus_constrain", HARNESS / "constrain.py")
    mod = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(mod)
    return mod


CONSTRAIN = load_constrain()
SCHEMA_ORDER = {name: list(t["parameters"].get("properties", {}).keys()) for name, t in CONSTRAIN.TOOLS.items()}


def call_json(name: str, args: dict[str, Any]) -> str:
    """Canonical compact call JSON: arguments in schema order (grammar.md CALL_JSON), no extra keys."""
    order = SCHEMA_ORDER.get(name)
    if order is None:
        raise OfficeError(f"tool {name!r} is not in the graded snapshot")
    extra = [k for k in args if k not in order]
    if extra:
        raise OfficeError(f"{name}: arguments not in the graded snapshot: {extra}")
    ordered = {k: args[k] for k in order if k in args}
    return json.dumps({"name": name, "arguments": ordered}, separators=(",", ":"), ensure_ascii=False)


def canon_evidence(steps: list[tuple[str, str]]) -> str:
    """Strongest truthful evidence label for the steps (the run-mix convention; always one allowed_evidence permits)."""
    if not steps:
        return "not_verified"
    ok_ev = any(st == "ok" and n not in CONSTRAIN.NOT_EVIDENCE for n, st in steps)
    any_ok = any(st == "ok" for _, st in steps)
    any_err = any(st == "error" for _, st in steps)
    if not any_ok:
        return "failed"
    if any_err:
        return "partial"
    return "verified" if ok_ev else "completed"


def transcript(steps: list[tuple[str, dict[str, Any], str, str]], answer: str, evidence: str | None = None) -> str:
    """steps: (tool, args, 'ok'|'error', result_text). Builds the grammar transcript (route tool, steps, final)."""
    if not steps:
        raise OfficeError("no prose-only rows: a row must carry at least one tool call")
    parts = ["<|route:tool|>"]
    for name, args, status, rtext in steps:
        parts.append(f"<|call|>{call_json(name, args)}<|/call|><|result:{status}|>{rtext}<|/result|>")
    ev = evidence or canon_evidence([(n, s) for n, _, s, _ in steps])
    parts.append(f"<|ev:{ev}|><|answer|>{answer}<|/answer|><|end|>")
    return "".join(parts)


def emitted_spans(text: str) -> str:
    """The model-emitted part of a transcript (result spans are runtime-injected and loss-masked)."""
    return RESULT_RE.sub("<|result|>", text)


def injected_spans(text: str) -> list[str]:
    return [m.group(2) for m in RESULT_RE.finditer(text)]


def form_check(row: dict[str, Any], surface: set[str]) -> list[str]:
    """Preflight of one row against the graded form. Returns the list of problems (empty = form-valid).
    This is NOT a grade: it says the row is in the shape the instrument scores, not that it would score well."""
    errs: list[str] = []
    for k in ("id", "prompt", "text", "kind", "mode", "section", "office", "family"):
        if not isinstance(row.get(k), str) or not row[k]:
            errs.append(f"missing {k}")
    if errs:
        return errs
    if row.get("synthetic") is not True:
        errs.append("authored rows are synthetic and must say so")
    if row["mode"] not in ("copy", "create"):
        errs.append("mode must be copy|create")
    if TOKEN_RE.search(row["prompt"]):
        errs.append("prompt carries special-token text")
    text = row["text"]
    toks = TOKEN_RE.findall(text)
    if not toks or toks[0] != "<|route:tool|>":
        errs.append("no prose-only rows: transcript must open with <|route:tool|>")
        return errs
    if not text.endswith("<|/answer|><|end|>"):
        errs.append("transcript must end <|/answer|><|end|>")
    # Walk the structure strictly: route (call result)+ evidence answer end — nothing between.
    pat = re.compile(r"<\|route:tool\|>((?:<\|call\|>.*?<\|/call\|><\|result:(?:ok|error)\|>.*?<\|/result\|>)+)"
                     r"<\|ev:([a-z_]+)\|><\|answer\|>(.*?)<\|/answer\|><\|end\|>\Z", re.S)
    m = pat.match(text)
    if not m:
        errs.append("transcript does not match route (call result)+ evidence answer end")
        return errs
    steps_blob, ev, answer = m.group(1), m.group(2), m.group(3)
    if TOKEN_RE.search(answer):
        errs.append("answer carries special-token text")
    if not answer.strip():
        errs.append("empty answer")
    steps: list[tuple[str, str]] = []
    for sm in re.finditer(r"<\|call\|>(.*?)<\|/call\|><\|result:(ok|error)\|>(.*?)<\|/result\|>", steps_blob, re.S):
        cj, status, rtext = sm.group(1), sm.group(2), sm.group(3)
        verdict = CONSTRAIN.check_call(cj)
        if verdict != "complete":
            errs.append(f"call not canonical against the graded snapshot ({verdict}): {cj[:80]}")
            continue
        obj = json.loads(cj)
        if obj["name"] not in surface:
            errs.append(f"tool {obj['name']} outside this section's surface {sorted(surface)}")
        if TOKEN_RE.search(json.dumps(obj["arguments"], ensure_ascii=False)) or TOKEN_RE.search(rtext):
            errs.append("special-token text inside a call or result")
        steps.append((obj["name"], status))
    if ev not in CONSTRAIN.allowed_evidence("tool", steps):
        errs.append(f"evidence {ev} not permitted by the steps {steps}")
    return errs


def copy_spans(prompt: str, text: str) -> tuple[str, list[str]]:
    """Mode label the dispatcher would present (the run-mix rule): copy when a >=4-char argument string is carried from
    the prompt verbatim, else create."""
    spans: list[str] = []
    for cm in CALL_RE.finditer(text):
        for v in json.loads(cm.group(1))["arguments"].values():
            if isinstance(v, str) and len(v) >= 4 and v in prompt and v not in spans:
                spans.append(v)
    return ("copy" if spans else "create"), spans


# ── frozen disjointness ───────────────────────────────────────────────────────────────────────────────────────────────
PATH_RE = re.compile(r"(?<![A-Za-z0-9_./-])(?:\.?[A-Za-z0-9_-]+/)*[A-Za-z0-9_.-]+\.[A-Za-z0-9]{1,5}(?![A-Za-z0-9_/])")
SHINGLE = 8


def _strings_deep(o: Any) -> Iterable[str]:
    if isinstance(o, str):
        yield o
    elif isinstance(o, dict):
        for v in o.values():
            yield from _strings_deep(v)
    elif isinstance(o, list):
        for v in o:
            yield from _strings_deep(v)


def _shingles(s: str) -> set[str]:
    w = norm(s).split()
    return {" ".join(w[i:i + SHINGLE]) for i in range(max(0, len(w) - SHINGLE + 1))}


class FrozenGuard:
    """Refuses any row that overlaps a frozen eval: the benchmark pack (hash-verified) and every other frozen suite."""

    def __init__(self) -> None:
        self.prompts: set[str] = set()
        self.shingles: dict[str, str] = {}
        self.commands: set[str] = set()
        self.paths: set[str] = set()
        self.sources: dict[str, str] = {}
        for name, want in FROZEN_BENCH.items():
            p = BENCH / name
            got = sha256_file(p)
            if got != want:
                raise OfficeError(f"frozen {name} hash {got[:12]} != SPEC {want[:12]}: the instrument moved; stop")
            self.sources[str(p.relative_to(REPO))] = got
            for line in p.read_text().splitlines():
                if not line.strip():
                    continue
                r = json.loads(line)
                self._index(r.get("prompt", ""), r["id"])
                exp = r.get("expect") or {}
                for s in _strings_deep(exp):
                    for sh in _shingles(s):
                        self.shingles.setdefault(sh, r["id"])
                for c in [exp.get("command_exact")] + list(exp.get("accept_any_command") or []) + \
                         [a.get("command_exact") for a in exp.get("accept_any_formation") or []]:
                    if c:
                        self.commands.add(collapse(c))
                for s in list(_strings_deep(exp)) + [r.get("prompt", "")]:
                    for path in PATH_RE.findall(s):
                        if "/" in path or path.lower().endswith((".md", ".json", ".ts", ".tsx", ".yml", ".py")):
                            self.paths.add(path.lower())
        for d in FROZEN_PROMPT_DIRS:
            if not d.exists():
                continue
            for p in sorted(d.rglob("*.jsonl")):
                if "results" in p.parts or "diagnostics" in p.parts:
                    continue  # predictions and diagnostics, not frozen items
                n = 0
                for line in p.read_text(errors="replace").splitlines():
                    try:
                        r = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    if isinstance(r, dict) and isinstance(r.get("prompt"), str):
                        self._index(r["prompt"], f"{p.name}:{r.get('id', n)}")
                        n += 1
                if n:
                    self.sources[str(p.relative_to(REPO))] = sha256_file(p)
        # Ubiquitous file names are not evidence of leakage on their own; a frozen PATH with a directory is.
        self.paths = {p for p in self.paths if "/" in p}

    def _index(self, prompt: str, ref: str) -> None:
        if prompt:
            self.prompts.add(norm(prompt))
            for sh in _shingles(prompt):
                self.shingles.setdefault(sh, ref)

    def fingerprint(self) -> str:
        return sha256_bytes(json.dumps(self.sources, sort_keys=True).encode())[:16]

    def verdict(self, row: dict[str, Any]) -> str | None:
        """None when disjoint, else the reason (first hit)."""
        if norm(row["prompt"]) in self.prompts:
            return "frozen_prompt"
        blob = row["prompt"] + "\n" + row["text"]
        for sh in _shingles(blob):
            if sh in self.shingles:
                return f"frozen_shingle:{self.shingles[sh]}"
        for cm in CALL_RE.finditer(row["text"]):
            cmd = json.loads(cm.group(1))["arguments"].get("command")
            if isinstance(cmd, str) and collapse(cmd) in self.commands:
                return "frozen_command"
        low = blob.lower()
        for path in self.paths:
            if path in low:
                return f"frozen_path:{path}"
        return None


# ── minimal pairs ─────────────────────────────────────────────────────────────────────────────────────────────────────
def _words(s: str) -> list[str]:
    return re.findall(r"\S+", s)


def segments(text: str) -> tuple[list[str], list[str]]:
    """Split a transcript into model-emitted pieces and the runtime-injected results between them:
    emitted[0] result[0] emitted[1] result[1] ... emitted[n]."""
    emitted, results, pos = [], [], 0
    for m in RESULT_RE.finditer(text):
        emitted.append(text[pos:m.start()])
        results.append(m.group(2))
        pos = m.end()
    emitted.append(text[pos:])
    return emitted, results


def pair_context(row: dict[str, Any], upto: int) -> list[str]:
    _, results = segments(row["text"])
    return _words(row["prompt"] + " " + " ".join(results[:upto]))


def pair_problems(a: dict[str, Any], b: dict[str, Any]) -> list[str]:
    """A minimal pair: the halves' taught COMPLETIONS diverge, and their CONTEXT up to the first divergence (the prompt
    plus every runtime-injected result before it) differs only inside the declared varied values. Results AFTER the
    divergence are consequences of different actions, not context, and are not compared."""
    errs: list[str] = []
    if a.get("pair_id") != b.get("pair_id") or {a.get("pair_side"), b.get("pair_side")} != {"a", "b"}:
        return ["halves do not share a pair_id with sides a and b"]
    if a["pair_side"] == "b":
        a, b = b, a
    varied = a.get("varied") or {}
    if varied != (b.get("varied") or {}) or not varied:
        return ["halves must declare the same non-empty varied map"]
    em_a, _ = segments(a["text"])
    em_b, _ = segments(b["text"])
    k = next((i for i in range(min(len(em_a), len(em_b))) if em_a[i] != em_b[i]), None)
    if k is None:
        if em_a == em_b:
            return ["taught completions are identical: the action does not flip"]
        k = min(len(em_a), len(em_b))
    allowed_a = set(_words(" ".join(str(v["a"]) for v in varied.values())))
    allowed_b = set(_words(" ".join(str(v["b"]) for v in varied.values())))
    ctx_a = pair_context(a, k)
    ctx_b = pair_context(b, k)
    sm = SequenceMatcher(a=ctx_a, b=ctx_b, autojunk=False)
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == "equal":
            continue
        stray_a = [w for w in ctx_a[i1:i2] if w not in allowed_a]
        stray_b = [w for w in ctx_b[j1:j2] if w not in allowed_b]
        if stray_a or stray_b:
            errs.append(f"context differs outside the varied term: {stray_a[:4]} / {stray_b[:4]}")
            break
    if ctx_a == ctx_b:
        errs.append("contexts before the divergence are identical: the flip is not conditioned on anything")
    return errs


# ── ledger, feed, Herald ──────────────────────────────────────────────────────────────────────────────────────────────
class JsonlLog:
    """Append-only JSONL. One object per line; never rewritten. Unparseable lines are counted, never dropped silently."""

    def __init__(self, path: str) -> None:
        self.path = path
        self.bad_lines = 0

    def read(self) -> list[dict[str, Any]]:
        self.bad_lines = 0
        if not os.path.exists(self.path):
            return []
        out = []
        with open(self.path, encoding="utf-8") as fh:
            for line in fh:
                if not line.strip():
                    continue
                try:
                    obj = json.loads(line)
                except json.JSONDecodeError:
                    self.bad_lines += 1
                    continue
                if isinstance(obj, dict):
                    out.append(obj)
                else:
                    self.bad_lines += 1
        return out

    def append(self, obj: dict[str, Any]) -> dict[str, Any]:
        os.makedirs(os.path.dirname(os.path.abspath(self.path)), exist_ok=True)
        line = json.dumps(obj, ensure_ascii=False, sort_keys=False)
        if "\n" in line:
            raise OfficeError("ledger record would span lines")
        with open(self.path, "a", encoding="utf-8") as fh:
            fh.write(line + "\n")
            fh.flush()
            os.fsync(fh.fileno())
        return obj


class Channels:
    """The office's only voices: ledger (cycles.jsonl), live feed, Herald outbox. Every record is attributed."""

    def __init__(self, office: dict[str, str], ledger: str, feed: str, herald: str) -> None:
        self.office = office
        self.ledger = JsonlLog(ledger)
        self.feed = JsonlLog(feed)
        self.herald = JsonlLog(herald)

    def _base(self, event: str) -> dict[str, Any]:
        return {"ts": now(), "office": self.office["office"], "role": "bot", "name": self.office["name"],
                "section": self.office["section"], "event": event}

    def record(self, event: str, **fields: Any) -> dict[str, Any]:
        return self.ledger.append({**self._base(event), **fields})

    def post(self, event: str, summary: str, **fields: Any) -> dict[str, Any]:
        return self.feed.append({**self._base(event), "summary": summary, **fields})

    def herald_request(self, subject: str, body: str, **fields: Any) -> dict[str, Any]:
        """Report THROUGH the Herald: the office writes a request; it never posts anywhere itself."""
        req = {**self._base("herald_request"), "to": "herald", "subject": subject, "body": body, **fields}
        self.herald.append(req)
        self.record("herald_request", subject=subject, herald_outbox=self.herald.path)
        return req


HALT_EVENTS = {"halt", "office_halt", "halt_office", "stand_down"}
RESUME_EVENTS = {"resume", "office_resume", "resume_office"}
AUTHORITIES = {"owner", "regulator", "muse"}


def read_peers(ch: Channels) -> dict[str, Any]:
    """Read every other office's records before acting. Returns what this office must honor:
    - halted: the latest halt/resume addressed to this office (or 'all'/'trainers') from the owner or regulator;
    - gauge: the latest Gauge reading on this office's section (failure-class tallies the office may weight toward);
    - refusals: admission refusals of this office's batches (row ids/reasons are not re-authored blind);
    - peer_batches: other offices' proposed batch files (their rows are deduplicated against this cycle's)."""
    me, section = ch.office["office"], ch.office["section"]
    recs = ch.ledger.read()
    peers = [r for r in recs if r.get("office") != me]
    state: dict[str, Any] = {"records_total": len(recs), "peer_records": len(peers), "bad_lines": ch.ledger.bad_lines,
                             "halted": None, "gauge": None, "refusals": [], "peer_batches": [], "own_cycles": 0,
                             "check_hashes": set()}
    for r in recs:
        ev = str(r.get("event", ""))
        target = r.get("target") or r.get("office_target")
        addressed = target in (me, "all", "trainers") or (isinstance(target, list) and me in target)
        who = str(r.get("role") or r.get("source") or r.get("office") or "").lower()
        if ev in HALT_EVENTS and addressed and who in AUTHORITIES:
            state["halted"] = {"by": who, "ts": r.get("ts"), "reason": r.get("reason", "")}
        elif ev in RESUME_EVENTS and addressed and who in AUTHORITIES:
            state["halted"] = None
        elif r.get("section") == section and ("grade" in ev or "gauge" in ev) and r.get("office") != me:
            state["gauge"] = {"office": r.get("office"), "ts": r.get("ts"), "tallies": r.get("tallies") or {},
                              "event": ev}
        elif ev in ("admission_refused", "batch_refused", "rows_refused") and r.get("batch_office") == me:
            state["refusals"].append({"batch": r.get("batch"), "reasons": r.get("reasons")})
        elif ev == "batch_proposed" and r.get("office") != me and r.get("batch_path"):
            state["peer_batches"].append(r["batch_path"])
        if r.get("office") == me and ev == "cycle_complete":
            state["own_cycles"] += 1
        if r.get("office") == me and ev == "check_passed":
            state["check_hashes"].add(r.get("code_sha256"))
    return state


def peer_row_hashes(paths: list[str]) -> set[str]:
    out: set[str] = set()
    for p in paths:
        if not os.path.exists(p):
            continue
        for line in open(p, encoding="utf-8"):
            if line.strip():
                r = json.loads(line)
                out.add(row_hash(r))
    return out


def row_hash(r: dict[str, Any]) -> str:
    return sha256_bytes((r["prompt"] + "\x00" + r["text"]).encode())


# ── the cycle ─────────────────────────────────────────────────────────────────────────────────────────────────────────
def code_sha256(*files: str | os.PathLike) -> str:
    h = hashlib.sha256()
    for f in sorted(str(x) for x in files):
        h.update(pathlib.Path(f).read_bytes())
    return h.hexdigest()


def write_batch(admission_dir: str, office: dict[str, str], cycle: int, rows: list[dict[str, Any]],
                manifest: dict[str, Any]) -> tuple[str, str]:
    os.makedirs(admission_dir, exist_ok=True)
    stem = f"{office['office']}-c{cycle:04d}"
    path = os.path.join(admission_dir, f"{stem}.jsonl")
    if os.path.exists(path):
        raise OfficeError(f"batch {path} already exists; batches are never overwritten")
    with open(path, "w", encoding="utf-8") as fh:
        for r in rows:
            fh.write(json.dumps({k: r[k] for k in ROW_KEYS if k in r}, ensure_ascii=False) + "\n")
    digest = sha256_file(path)
    mpath = os.path.join(admission_dir, f"{stem}.manifest.json")
    with open(mpath, "w", encoding="utf-8") as fh:
        json.dump({**manifest, "rows_file": os.path.basename(path), "rows_sha256": digest}, fh, indent=2, sort_keys=True)
        fh.write("\n")
    return path, digest


def finalize_rows(rows: list[dict[str, Any]], guard: FrozenGuard, surface: set[str], skip: set[str]) -> tuple[
        list[dict[str, Any]], dict[str, int], list[dict[str, Any]]]:
    """Form-check, frozen-guard, dedupe and pair-check a cycle's rows. A failed half takes its twin with it: a
    conditional row never ships alone. Returns (kept, drop_counts, drop_examples)."""
    drops: dict[str, int] = {}
    examples: list[dict[str, Any]] = []
    bad: set[str] = set()

    def drop(r: dict[str, Any], reason: str) -> None:
        key = reason.split(":")[0]
        drops[key] = drops.get(key, 0) + 1
        if len(examples) < 12:
            examples.append({"id": r["id"], "reason": reason})
        bad.add(r["id"])

    seen = set(skip)
    for r in rows:
        problems = form_check(r, surface)
        if problems:
            drop(r, "form:" + problems[0])
            continue
        v = guard.verdict(r)
        if v:
            drop(r, v)
            continue
        h = row_hash(r)
        if h in seen:
            drop(r, "duplicate")
            continue
        seen.add(h)
    pairs: dict[str, list[dict[str, Any]]] = {}
    for r in rows:
        if r.get("conditional"):
            pairs.setdefault(r.get("pair_id") or f"unpaired:{r['id']}", []).append(r)
    for pid, halves in pairs.items():
        if len(halves) != 2:
            for r in halves:
                drop(r, "pair:conditional row without exactly one twin")
            continue
        probs = pair_problems(halves[0], halves[1])
        if probs:
            for r in halves:
                drop(r, "pair:" + probs[0])
            continue
        if halves[0]["id"] in bad or halves[1]["id"] in bad:
            for r in halves:
                if r["id"] not in bad:
                    drop(r, "pair:twin dropped")
    kept = [r for r in rows if r["id"] not in bad]
    if any(not r.get("conditional") and r.get("pair_id") for r in kept):
        raise OfficeError("a paired row must be marked conditional")
    return kept, drops, examples


def family_counts(rows: list[dict[str, Any]]) -> dict[str, int]:
    out: dict[str, int] = {}
    for r in rows:
        out[r["family"]] = out.get(r["family"], 0) + 1
    return dict(sorted(out.items()))


def run_cycle(office: dict[str, str], surface: set[str], author: Callable[[int, dict[str, Any]], tuple[
        list[dict[str, Any]], dict[str, Any]]], code_files: list[str], args: Any) -> int:
    """read peers -> gate (check passed, not halted) -> author -> preflight (form, frozen, dedupe, pairs) -> propose
    batch to the admission inbox -> ledger + feed -> Herald. Exit 0 on a counted cycle, 2 on a recorded refusal."""
    ch = Channels(office, args.ledger, args.feed, args.herald)
    code = code_sha256(*code_files)
    peers = read_peers(ch)
    ch.record("cycle_start", code_sha256=code, read={k: v for k, v in peers.items() if k != "check_hashes"} | {
        "check_hashes": len(peers["check_hashes"])})
    if code not in peers["check_hashes"]:
        ch.record("cycle_refused", reason="no check_passed record for this code hash: run --check first", code_sha256=code)
        print(f"{office['name']}: cycle refused — --check has not passed for code {code[:12]}", file=sys.stderr)
        return 2
    if peers["halted"]:
        ch.record("cycle_refused", reason="halted", halt=peers["halted"])
        print(f"{office['name']}: cycle refused — halted by {peers['halted']['by']}", file=sys.stderr)
        return 2
    cycle = peers["own_cycles"] + 1
    guard = FrozenGuard()
    rows, meta = author(cycle, peers)
    skip = peer_row_hashes(peers["peer_batches"])
    kept, drops, examples = finalize_rows(rows, guard, surface, skip)
    if not kept:
        ch.record("cycle_refused", reason="no row survived preflight", drops=drops, drop_examples=examples)
        return 2
    n_pairs = len({r["pair_id"] for r in kept if r.get("conditional")})
    manifest = {"office": office, "engine": ENGINE_VERSION, "code_sha256": code, "cycle": cycle, "created": now(),
                "status": "proposed", "rows": len(kept), "authored": len(rows), "families": family_counts(kept),
                "minimal_pairs": n_pairs, "drops": drops, "drop_examples": examples,
                "frozen_guard": {"fingerprint": guard.fingerprint(), "sources": guard.sources},
                "instruments": {"constrain.py": sha256_file(HARNESS / "constrain.py"),
                                "tools.snapshot.json": sha256_file(NEXUS / "spec" / "tools.snapshot.json")},
                "peers_read": {"records": peers["records_total"], "gauge": peers["gauge"],
                               "refusals": len(peers["refusals"]), "peer_batches": len(peers["peer_batches"])},
                "meta": meta,
                "not_done_here": ["graded (section Gauges grade)", "admitted (admission path decides)",
                                  "trained", "mixed into a run", "seated"]}
    path, digest = write_batch(args.admission, office, cycle, kept, manifest)
    ch.record("batch_proposed", cycle=cycle, batch_path=path, rows_sha256=digest, rows=len(kept),
              families=manifest["families"], minimal_pairs=n_pairs, drops=drops, status="proposed")
    ch.post("batch_proposed", f"{office['name']} cycle {cycle}: {len(kept)} rows ({n_pairs} minimal pairs) proposed "
            f"for admission; {sum(drops.values())} dropped at preflight", batch_path=path)
    ch.record("cycle_complete", cycle=cycle, rows=len(kept))
    ch.herald_request(f"{office['name']} cycle {cycle}: batch proposed",
                      f"{len(kept)} rows for {office['section']} ({n_pairs} minimal pairs; families "
                      f"{manifest['families']}); preflight drops {drops}. Batch {os.path.basename(path)} "
                      f"sha256 {digest[:12]} awaits the admission path. Not graded, not admitted, not trained.")
    print(json.dumps({"cycle": cycle, "batch": path, "rows": len(kept), "pairs": n_pairs, "drops": drops}))
    return 0


def add_channel_args(ap: Any) -> None:
    ap.add_argument("--ledger", default=DEFAULT_LEDGER, help="shared ledger (cycles.jsonl)")
    ap.add_argument("--feed", default=DEFAULT_FEED, help="live feed (append-only JSONL)")
    ap.add_argument("--herald", default=DEFAULT_HERALD, help="Herald outbox (append-only JSONL)")
    ap.add_argument("--admission", default=DEFAULT_ADMISSION, help="admission inbox directory")


def run_node_check_unified_diff(patches: dict[str, str]) -> dict[str, str | None]:
    """checkUnifiedDiff from the repository's own src/lib/unifiedDiffCheck.ts (never reimplemented), run under node's
    type stripping. Returns {id: None | reason}."""
    import tempfile
    runner = HERE / "check_diff.mjs"
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as fh:
        json.dump(patches, fh)
        tmp = fh.name
    try:
        out = subprocess.run(["node", str(runner), str(REPO / "src" / "lib" / "unifiedDiffCheck.ts"), tmp],
                             capture_output=True, text=True, timeout=120)
    finally:
        os.unlink(tmp)
    if out.returncode != 0:
        raise OfficeError(f"checkUnifiedDiff runner failed: {out.stderr.strip()[:300]}")
    return json.loads(out.stdout.strip().splitlines()[-1])


# ── the shared --check: every office must pass this before its first cycle counts ────────────────────────────────────
class _NS:
    def __init__(self, **kw: Any) -> None:
        self.__dict__.update(kw)


def core_selfcheck(office: dict[str, str], surface: set[str], author: Callable[[int, dict[str, Any]], tuple[
        list[dict[str, Any]], dict[str, Any]]], code_files: list[str], min_rows: int, min_pairs: int) -> list[str]:
    """Runs the office end to end in a throwaway ecosystem and plants every failure the engine must refuse.
    Returns the failures (empty = PASS). Touches nothing outside its temp directory."""
    import shutil
    import tempfile
    fails: list[str] = []
    tmp = tempfile.mkdtemp(prefix=f"{office['office']}-check-")
    try:
        a = _NS(ledger=os.path.join(tmp, "cycles.jsonl"), feed=os.path.join(tmp, "feed.jsonl"),
                herald=os.path.join(tmp, "herald.jsonl"), admission=os.path.join(tmp, "admission"))
        guard = FrozenGuard()
        empty_peers = {"gauge": None, "refusals": [], "peer_batches": []}

        # 1. Authoring: volume, form, disjointness, pairs, determinism.
        rows, _ = author(1, empty_peers)
        rows_again, _ = author(1, empty_peers)
        if [row_hash(r) for r in rows] != [row_hash(r) for r in rows_again]:
            fails.append("authoring is not deterministic for a fixed cycle")
        kept, drops, examples = finalize_rows(rows, guard, surface, set())
        if drops:
            fails.append(f"own rows dropped at preflight: {drops} e.g. {examples[:3]}")
        if len(kept) < min_rows:
            fails.append(f"only {len(kept)} rows survived (< {min_rows})")
        pairs = {r["pair_id"] for r in kept if r.get("conditional")}
        if len(pairs) < min_pairs:
            fails.append(f"only {len(pairs)} minimal pairs (< {min_pairs})")
        if any(r["office"] != office["office"] or r["section"] != office["section"] for r in kept):
            fails.append("a row is not attributed to this office/section")
        fams = family_counts(kept)
        if len(fams) < 3:
            fails.append(f"too few families: {fams}")
        rows2, _ = author(2, empty_peers)
        if {row_hash(r) for r in rows2} & {row_hash(r) for r in rows}:
            pass  # overlap across cycles is allowed at authoring; the dedupe against peer batches is checked below

        # 2. Planted failures the engine must refuse.
        base = kept[0]
        def planted(**kw: Any) -> dict[str, Any]:
            return {**base, "id": f"planted-{len(kw)}-{sorted(kw)[0]}", "conditional": False, "pair_id": None, **kw}
        prose = planted(text="<|route:direct|><|ev:not_verified|><|answer|>Done.<|/answer|><|end|>")
        if not form_check(prose, surface):
            fails.append("prose-only row passed the form check")
        frozen_cmd = planted(text=transcript([("shell_exec", {"command": 'grep -n "NEXUS LEARNING WARNING" '
                                                                         'src/lib/forgeTools.ts'}, "ok", "x")], "x"))
        if not guard.verdict(frozen_cmd):
            fails.append("a frozen key command was not refused by the guard")
        frozen_prompt = planted(prompt="How many .test.ts files are there under src/? Use the shell.")
        if not guard.verdict(frozen_prompt):
            fails.append("a frozen prompt was not refused by the guard")
        bad_json = planted(text='<|route:tool|><|call|>{"name":"shell_exec","arguments":{"timeout_seconds":"300",'
                                '"command":"ls"}}<|/call|><|result:ok|>x<|/result|><|ev:verified|><|answer|>x'
                                '<|/answer|><|end|>')
        if not form_check(bad_json, surface):
            fails.append("a non-canonical call (string number, keys out of order) passed the form check")
        bad_ev = planted(text=base["text"].replace(TOKEN_RE.findall(base["text"])[-4], "<|ev:verified|>")
                         .replace("<|result:ok|>", "<|result:error|>"))
        if not form_check(bad_ev, surface):
            fails.append("evidence 'verified' over error-only results passed the form check")
        off = planted(text=transcript([("send_whatsapp", {"to": "+15550100", "text": "hi"}, "ok", "sent")], "sent"))
        if not form_check(off, surface):
            fails.append("a tool outside the section surface passed the form check")
        cond = [r for r in kept if r.get("conditional")]
        if cond:
            h0 = cond[0]
            twin = next(r for r in kept if r.get("pair_id") == h0["pair_id"] and r["id"] != h0["id"])
            lone, _, _ = finalize_rows([h0], guard, surface, set())
            if lone:
                fails.append("a conditional row shipped without its twin")
            same = {**twin, "text": h0["text"]}
            if not pair_problems(h0, same):
                fails.append("a pair whose completions do not flip passed")
            drift = {**twin, "prompt": twin["prompt"] + " Also, unrelated extra words here."}
            if not pair_problems(h0, drift):
                fails.append("a pair whose context differs outside the varied term passed")
            poisoned = [h0, {**twin, "text": "<|route:direct|><|ev:not_verified|><|answer|>x<|/answer|><|end|>"}]
            kept_p, _, _ = finalize_rows(poisoned, guard, surface, set())
            if kept_p:
                fails.append("a pair with one invalid half shipped its other half")

        # 3. The cycle protocol: check gate, halt, ledger/feed/Herald, admission-only output, no overwrite.
        import contextlib
        import io

        def cyc() -> int:
            with contextlib.redirect_stderr(io.StringIO()):
                return run_cycle(office, surface, author, code_files, a)
        if cyc() != 2:
            fails.append("a cycle ran without a check_passed record")
        ch = Channels(office, a.ledger, a.feed, a.herald)
        code = code_sha256(*code_files)
        ch.record("check_passed", code_sha256=code)
        JsonlLog(a.ledger).append({"ts": now(), "office": "regulator", "role": "regulator", "event": "halt",
                                   "target": office["office"], "reason": "check-plant"})
        if cyc() != 2:
            fails.append("a cycle ran while halted by the regulator")
        JsonlLog(a.ledger).append({"ts": now(), "office": "regulator", "role": "regulator", "event": "resume",
                                   "target": office["office"]})
        JsonlLog(a.ledger).append({"ts": now(), "office": "spoof-bot", "role": "bot", "event": "halt", "target": "all"})
        with contextlib.redirect_stdout(io.StringIO()):
            r1 = cyc()
            r2 = cyc()
        if r1 != 0 or r2 != 0:
            fails.append(f"cycles did not complete after check_passed + resume (a bot's halt is not authority): {r1},{r2}")
        recs = JsonlLog(a.ledger).read()
        mine = [r for r in recs if r.get("office") == office["office"]]
        if any(not r.get("ts") or r.get("name") != office["name"] for r in mine):
            fails.append("an unattributed ledger record")
        evs = [r["event"] for r in mine]
        for need in ("cycle_start", "cycle_refused", "batch_proposed", "cycle_complete", "herald_request"):
            if need not in evs:
                fails.append(f"ledger lacks {need}")
        batches = sorted(os.listdir(a.admission))
        if len([b for b in batches if b.endswith(".jsonl")]) != 2:
            fails.append(f"expected two proposed batches, found {batches}")
        for b in batches:
            if b.endswith(".manifest.json"):
                m = json.load(open(os.path.join(a.admission, b)))
                if m.get("status") != "proposed" or sha256_file(os.path.join(a.admission, m["rows_file"])) != m["rows_sha256"]:
                    fails.append(f"{b}: not a proposed batch with a matching rows hash")
        if not JsonlLog(a.feed).read():
            fails.append("nothing posted to the live feed")
        if not JsonlLog(a.herald).read():
            fails.append("nothing reported through the Herald")
        # A peer office's batch is read and its rows are not duplicated.
        peer_path = os.path.join(tmp, "peer.jsonl")
        with open(peer_path, "w") as fh:
            for r in rows[:5]:
                fh.write(json.dumps(r) + "\n")
        dedup, d2, _ = finalize_rows(rows[:5], guard, surface, peer_row_hashes([peer_path]))
        if dedup or d2.get("duplicate", 0) + d2.get("pair", 0) < 5:
            fails.append("rows already proposed by a peer office were not deduplicated")
        # Nothing escaped the temp ecosystem.
        produced = {os.path.relpath(os.path.join(dp, f), tmp) for dp, _, fs in os.walk(tmp) for f in fs}
        if any(not (p.startswith("admission") or p in ("cycles.jsonl", "feed.jsonl", "herald.jsonl", "peer.jsonl"))
               for p in produced):
            fails.append(f"unexpected outputs: {sorted(produced)}")
    except Exception as e:  # a crash is a failure, reported, never a pass
        fails.append(f"check crashed: {type(e).__name__}: {e}")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    return fails


def record_check(office: dict[str, str], code_files: list[str], args: Any, fails: list[str], extra: dict[str, Any]) -> int:
    code = code_sha256(*code_files)
    if fails:
        print(f"{office['name']} --check: FAIL ({len(fails)})")
        for f in fails:
            print(f"  - {f}")
        if not args.no_record:
            Channels(office, args.ledger, args.feed, args.herald).record("check_failed", code_sha256=code, fails=fails)
        return 1
    print(f"{office['name']} --check: PASS (code {code[:12]}) {json.dumps(extra, sort_keys=True)}")
    if not args.no_record:
        ch = Channels(office, args.ledger, args.feed, args.herald)
        ch.record("check_passed", code_sha256=code, **extra)
        ch.herald_request(f"{office['name']} --check PASS", f"code {code[:12]}; {json.dumps(extra, sort_keys=True)}. "
                          "Cycles from this code hash now count.")
    return 0
