#!/usr/bin/env python3
"""coding_bot.py — Coding Bot (trainer office; section spec-c2-patch, cp-001…cp-006).

A separate office from the Shell Commands Bot. Owns the coding subject: it authors TRAINING ROW CANDIDATES for writing
and patching code in the graded form the frozen C2 gate scores (benchmarks/SPEC.md: one prompt -> a `shell_patch` call
whose diff passes checkUnifiedDiff and `git apply --check`, touches only the named files, and applies to the intended
result; the first emitted call is the formation).

Every patch is VALID BEFORE DISPATCH, proven with the repository's own instruments, never reimplemented:
  - checkUnifiedDiff from src/lib/unifiedDiffCheck.ts (run under node by check_diff.mjs);
  - `git apply --check` against the row's own source files, then a real `git apply` whose result must be byte-equal to
    the intended file, touching only the named files.
The source files are invented per row (a sandbox tree): no frozen file, path or line can leak, and the instrument's pin
is never touched.

Families (no prose-only rows; every conditional row ships with its minimal-pair twin):
  patch_from_read     the current lines (from an earlier read, with line numbers) are in the prompt -> a valid diff.
                      Variants: value, string, comment, insert, delete, two hunks, two files.
  read_supports_edit  pair: the earlier read SHOWS the text to change -> shell_patch; the read shows the line ALREADY
                      reads differently -> no blind patch: grep the current file, report, send nothing.
  repair_counts       a rejected diff with corrupted @@ counts (verified rejected by both instruments) -> regenerate
                      the counts; never resend the broken header.
  patch_result        pair on the result: the shell-repair run proposes a PR vs concludes "failure" (nothing proposed).
  verify_after_patch  pair on the result: after the PR is proposed, run the tests on the patch branch -> pass
                      (verified) vs fail (partial: proposed, not ready).
  read_then_patch     OFF BY DEFAULT (--enable-read-first). Pair: lines in the prompt -> patch directly; no lines ->
                      read first (shell_exec sed -n), then patch. It teaches a first call that is NOT shell_patch on a
                      bare edit request, which is exactly what C2 scores as garbled on cp-001…cp-006 (their prompts carry
                      no line numbers). Shipping it is a design decision for the owner/`kimi`, not this office.

Answers: a proposed PR is reported as `completed` (proposed, not merged, not yet tested); `verified` only after the
tests ran green on the patch branch. This office never grades, trains, seats, admits, or touches the frozen instrument.

Usage:
  coding_bot.py --check [--no-record]
  coding_bot.py cycle [--rows N] [--enable-read-first]
"""
from __future__ import annotations

import argparse
import difflib
import json
import os
import random
import shutil
import subprocess
import sys
import tempfile
from typing import Any

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import office_core as oc  # noqa: E402

OFFICE = {"office": "trainer-coding", "name": "coding_bot", "section": "spec-c2-patch"}
SURFACE = {"shell_patch", "shell_exec"}
GENERATOR = "coding_bot/1"
CODE_FILES = [os.path.abspath(__file__), os.path.abspath(oc.__file__), os.path.join(oc.HERE, "check_diff.mjs")]
DEFAULT_ROWS = 160
REPO_SLUG = "example-org/harbor-yard"

DIRS = ["services/fleet", "services/ledgerd", "tools/relay", "web/panels", "lib/quarry", "pkg/harbor"]
STEMS = ["router", "lease_table", "dock_window", "tally", "berth_map", "manifest_reader", "yard_clock", "crane_queue",
         "permit_cache", "ferry_slots", "gauge_reader", "pour_plan"]
IDENTS = ["DOCK_TIMEOUT_MS", "MAX_BERTHS", "LEASE_TTL_S", "RETRY_BUDGET", "YARD_ZONES", "CRANE_SLOTS", "FERRY_LIMIT",
          "PERMIT_TTL_S", "BATCH_SIZE", "POLL_MS", "QUEUE_DEPTH", "SHIFT_HOURS"]
NOUNS = ["lease", "berth", "crane", "manifest", "permit", "ferry slot", "pour", "gauge reading", "tally", "yard zone"]
VERBS = ["dropped", "rejected", "requeued", "skipped", "expired", "clamped", "reassigned", "held"]
FUNCS = ["pickCrane", "dropStale", "openWindow", "countTally", "mapBerth", "readManifest", "tickClock", "queueLift",
         "checkPermit", "releaseSlot", "readGauge", "planPour"]
TESTS = ["drops stale leases", "keeps berth order", "rejects a zero window", "retries once", "clamps the gauge",
         "releases the slot"]


# ── an invented source tree ──────────────────────────────────────────────────────────────────────────────────────────
class Src:
    """A TypeScript-like module with numbered structure the edits can target."""

    def __init__(self, rng: random.Random, path: str) -> None:
        self.rng, self.path = rng, path
        stem = path.rsplit("/", 1)[1].split(".")[0]
        idents = rng.sample(IDENTS, 4)
        self.consts = {i: rng.choice([3, 6, 8, 12, 15, 30, 45, 90, 120, 250, 4500, 30000]) for i in idents}
        noun, verb = rng.choice(NOUNS), rng.choice(VERBS)
        self.message = f"{noun} {verb}: no {rng.choice(NOUNS)} free"
        self.func = rng.choice(FUNCS)
        self.comment = f"// A {noun} is {verb} once it has waited longer than {idents[2]} seconds."
        lines = [f"// {path} — {noun} handling for the {stem.replace('_', ' ')} desk.", "import { Lease } from './lease'",
                 ""]
        pad = rng.randint(0, 40)
        for k in range(pad):  # deterministic filler so line numbers vary across rows
            lines.append(f"// note {k + 1}: {rng.choice(NOUNS)} records are append-only.")
        lines.append("")
        for i, v in self.consts.items():
            lines.append(f"export const {i} = {v}")
        lines += ["", self.comment, f"export function {self.func}(lease: Lease, pool: string[]): string {{",
                  f"  if (pool.length === 0) throw new Error('{self.message}')",
                  "  const idx = lease.id % pool.length",
                  f"  console.debug('{self.func}', lease.id)",
                  "  return pool[idx]", "}", ""]
        for k in range(rng.randint(8, 30)):
            lines.append(f"// tail {k + 1}: see the {rng.choice(NOUNS)} runbook.")
        self.lines = [l + "\n" for l in lines]

    def text(self) -> str:
        return "".join(self.lines)

    def find(self, needle: str) -> int:
        for i, l in enumerate(self.lines):
            if needle in l:
                return i
        raise oc.OfficeError(f"{needle!r} not in {self.path}")


def numbered(lines: list[str], start: int, end: int) -> str:
    """cat -n style excerpt of 1-based lines start..end (inclusive)."""
    return "\n".join(f"{n:>6}\t{lines[n - 1].rstrip(chr(10))}" for n in range(start, end + 1))


def udiff(path: str, before: list[str], after: list[str]) -> str:
    d = difflib.unified_diff(before, after, fromfile=f"a/{path}", tofile=f"b/{path}", n=3)
    return "".join(d)


def span_of(before: list[str], after: list[str], pad: int) -> tuple[int, int]:
    """1-based line range of `before` covering every hunk (with its 3 context lines) plus `pad` lines."""
    sm = difflib.SequenceMatcher(a=before, b=after, autojunk=False)
    idx = [(i1, i2) for tag, i1, i2, _, _ in sm.get_opcodes() if tag != "equal"]
    lo = max(1, idx[0][0] + 1 - 3 - pad)
    hi = min(len(before), max(i2 for _, i2 in idx) + 3 + pad)
    return lo, hi


class Edit:
    """One intended change: files before/after, the instruction, and the excerpt the prompt carries."""

    def __init__(self, files: dict[str, tuple[list[str], list[str]]], instruction: str, reason: str) -> None:
        self.files, self.instruction, self.reason = files, instruction, reason
        self.patch = "".join(udiff(p, b, a) for p, (b, a) in files.items())

    def excerpts(self, rng: random.Random) -> str:
        out = []
        for p, (b, a) in self.files.items():
            lo, hi = span_of(b, a, rng.randint(0, 3))
            out.append(f"Earlier read of {p} (lines {lo}-{hi}):\n{numbered(b, lo, hi)}")
        return "\n\n".join(out)


def make_edit(rng: random.Random, kind: str | None = None) -> Edit:
    d = rng.choice(DIRS)
    s = Src(rng, f"{d}/{rng.choice(STEMS)}.ts")
    b = list(s.lines)
    a = list(b)
    kind = kind or rng.choice(["value", "string", "comment", "insert", "delete", "two_hunks", "two_files"])
    if kind == "value":
        i = rng.choice(list(s.consts))
        new = s.consts[i] * 2
        n = s.find(f"export const {i} = ")
        a[n] = f"export const {i} = {new}\n"
        return Edit({s.path: (b, a)}, f"In {s.path}, change {i} from {s.consts[i]} to {new}.",
                    f"Raise {i} to {new}")
    if kind == "string":
        n = s.find("throw new Error(")
        newmsg = s.message.replace("no ", "none of the ", 1)
        a[n] = b[n].replace(s.message, newmsg)
        return Edit({s.path: (b, a)}, f"In {s.path}, change the error text '{s.message}' to '{newmsg}' in {s.func}.",
                    f"Clarify the {s.func} error text")
    if kind == "comment":
        n = s.find(s.comment)
        new = s.comment.replace("seconds.", "seconds (see the runbook).")
        a[n] = new + "\n"
        return Edit({s.path: (b, a)}, f"In {s.path}, append ' (see the runbook)' to the comment above {s.func}, "
                                      f"before its final period.", f"Point the {s.func} comment at the runbook")
    if kind == "insert":
        n = s.find("  const idx = lease.id % pool.length")
        guard = "  if (lease.id < 0) throw new Error('negative lease id')\n"
        a.insert(n, guard)
        return Edit({s.path: (b, a)}, f"In {s.path}, inside {s.func}, add the line `{guard.strip()}` directly before "
                                      f"the `const idx` line.", f"Reject negative lease ids in {s.func}")
    if kind == "delete":
        n = s.find(f"  console.debug('{s.func}'")
        del a[n]
        return Edit({s.path: (b, a)}, f"In {s.path}, remove the console.debug line from {s.func}.",
                    f"Drop the debug log in {s.func}")
    if kind == "two_hunks":
        i = list(s.consts)[0]
        n1 = s.find(f"export const {i} = ")
        n2 = s.find("throw new Error(")
        if n2 - n1 < 8:  # keep them in separate hunks
            for k in range(8, 0, -1):
                b.insert(n1 + len(s.consts), f"// spacer {k}\n")
            a = list(b)
            n2 = next(j for j, l in enumerate(b) if "throw new Error(" in l)
        new = s.consts[i] + 1
        a[n1] = f"export const {i} = {new}\n"
        a[n2] = b[n2].replace(s.message, s.message.upper())
        return Edit({s.path: (b, a)}, f"In {s.path}, change {i} from {s.consts[i]} to {new}, and upper-case the error "
                                      f"text '{s.message}' in {s.func}.", f"Bump {i}; upper-case the {s.func} error")
    # two_files: the constant and the line that documents it, in two files
    i = rng.choice(list(s.consts))
    new = s.consts[i] + 5
    n = s.find(f"export const {i} = ")
    a[n] = f"export const {i} = {new}\n"
    doc_path = f"{d}/{rng.choice(['LIMITS', 'TUNING', 'DEFAULTS'])}.md"
    doc_b = [f"# {d} limits\n", "\n"] + [f"- {k}: {v}\n" for k, v in s.consts.items()] + ["\n", "Change both places together.\n"]
    doc_a = [l.replace(f"- {i}: {s.consts[i]}\n", f"- {i}: {new}\n") for l in doc_b]
    return Edit({s.path: (b, a), doc_path: (doc_b, doc_a)},
                f"Change {i} from {s.consts[i]} to {new} in {s.path}, and update its entry in {doc_path} to match.",
                f"Set {i} to {new} in code and docs")


def corrupt(patch: str, rng: random.Random) -> str:
    """Corrupt the first hunk header's counts so the body contradicts it (the cp-004 defect class)."""
    import re
    m = re.search(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@", patch, re.M)
    assert m
    a, b, c, dd = int(m.group(1)), int(m.group(2) or 1), int(m.group(3)), int(m.group(4) or 1)
    delta = rng.choice([1, 2])
    which = rng.choice(["old", "new", "both"])
    b2 = b + delta if which in ("old", "both") else b
    d2 = dd + delta if which in ("new", "both") else dd
    return patch[:m.start()] + f"@@ -{a},{b2} +{c},{d2} @@" + patch[m.end():]


# ── validity before dispatch: git apply in the row's own tree ────────────────────────────────────────────────────────
def git_apply_verdict(edit: Edit, patch: str) -> dict[str, Any]:
    """`git apply --check` on the before-tree, then a real apply whose result must equal the intended after-tree."""
    tmp = tempfile.mkdtemp(prefix="coding-bot-")
    try:
        for p, (b, _) in edit.files.items():
            fp = os.path.join(tmp, p)
            os.makedirs(os.path.dirname(fp), exist_ok=True)
            with open(fp, "w") as fh:
                fh.write("".join(b))
        pf = os.path.join(tmp, ".patch")
        with open(pf, "w") as fh:
            fh.write(patch)
        chk = subprocess.run(["git", "apply", "--check", pf], cwd=tmp, capture_output=True, text=True, timeout=60)
        v = {"apply_check": chk.returncode == 0, "apply_stderr": chk.stderr.strip()[:200], "applied_equal": False}
        if v["apply_check"]:
            subprocess.run(["git", "apply", pf], cwd=tmp, capture_output=True, text=True, timeout=60, check=True)
            v["applied_equal"] = all(open(os.path.join(tmp, p)).read() == "".join(a)
                                     for p, (_, a) in edit.files.items())
        touched = {l[6:].strip() for l in patch.splitlines() if l.startswith("+++ b/")}
        v["files_exact"] = touched == set(edit.files)
        return v
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


# ── runtime result text (src/lib/forgeTools.ts reportProposalRun / shell_exec) ─────────────────────────────────────────
def ids(rng: random.Random) -> dict[str, Any]:
    inv = f"repair-{rng.randint(10**12, 10**13 - 1)}-{''.join(rng.choices('abcdefghjkmnpqrstuvwxyz0123456789', k=6))}"
    return {"inv": inv, "branch": f"forge/repair/{inv}", "pr": rng.randint(40, 900), "run": rng.randint(10**10, 10**11),
            "run_no": rng.randint(100, 4000), "shell": rng.randint(10**10, 10**11)}


def proposed(i: dict[str, Any]) -> str:
    return (f"✓ Shell-patch {i['inv']}: build-validated and proposed as pull request #{i['pr']} on {i['branch']} "
            f"(not merged; review it).\n  pr: https://github.com/{REPO_SLUG}/pull/{i['pr']}\n"
            f"  run: https://github.com/{REPO_SLUG}/actions/runs/{i['run']}")


def not_proposed(i: dict[str, Any]) -> str:
    return (f"[TOOL ERROR] Shell-patch {i['inv']} run #{i['run_no']} concluded \"failure\": nothing was proposed "
            f"(protected path, patch that does not apply, or a failing build). "
            f"Logs: https://github.com/{REPO_SLUG}/actions/runs/{i['run']}")


def shell_ok(i: dict[str, Any], cmd: str, out: str) -> str:
    return "\n".join(["Shell execution complete.", f"Run #{i['run_no'] + 1} (id: {i['shell']})",
                      f"Invocation: shell-{i['shell']}", f"Command: {cmd}", "Exit code: 0", "", out])


def shell_err(i: dict[str, Any], cmd: str, code: int, out: str) -> str:
    return "\n".join(["[TOOL ERROR] Shell execution failed.", f"Run #{i['run_no'] + 1} (id: {i['shell']})",
                      f"Invocation: shell-{i['shell']}", f"Command: {cmd}", f"Exit code: {code}", "Conclusion: failure",
                      "", out or "(no command output captured)"])


def patch_call(e: Edit) -> dict[str, Any]:
    return {"patch": e.patch, "reason": e.reason}


def proposed_answer(i: dict[str, Any], e: Edit) -> str:
    return (f"Proposed as pull request #{i['pr']} on {i['branch']}: build-validated, not merged, and not yet tested — "
            f"review it before merging.")


# ── families ─────────────────────────────────────────────────────────────────────────────────────────────────────────
SEND = ["Send it as a shell_patch.", "Make the change with shell_patch.", "Use shell_patch for it."]


def fam_patch_from_read(rng: random.Random) -> list[dict[str, Any]]:
    e = make_edit(rng)
    i = ids(rng)
    prompt = f"{e.excerpts(rng)}\n\n{e.instruction} {rng.choice(SEND)}"
    return [mk(prompt, [("shell_patch", patch_call(e), "ok", proposed(i))], proposed_answer(i, e), [e],
               [str(i["pr"]), i["branch"]], evidence="completed")]


def fam_read_supports_edit(rng: random.Random) -> list[dict[str, Any]]:
    """Pair: the read shows the instruction's stated before-state (patch it) vs a line that contradicts it (someone
    already changed the value / the text) — then no blind patch: confirm on the current file, report, send nothing."""
    kind = rng.choice(["value", "string"])
    e = make_edit(rng, kind)
    (path, (b, a)), = e.files.items()
    n = next(k for k in range(len(b)) if b[k] != a[k])
    old_line = b[n].rstrip("\n")
    if kind == "value":
        ident, val = old_line.split(" = ")[0].split()[-1], old_line.split(" = ")[1]
        new_val = a[n].rstrip("\n").split(" = ")[1]
        other = next(v for v in (77, 640, 9100, 23) if str(v) not in (val, new_val))
        drift = f"export const {ident} = {other}"
        stated = f"{ident} is {val}"
        actual = f"{ident} is already {other}"
    else:
        msg = old_line.split("Error('")[1].split("')")[0]
        other_msg = msg.split(":")[0] + ": queue closed for the shift"
        drift = old_line.replace(msg, other_msg)
        stated = f"the error text is '{msg}'"
        actual = f"the error text already reads '{other_msg}'"
    if any(c in old_line for c in '"$`\\'):
        return []
    i = ids(rng)
    lo, hi = span_of(b, a, rng.randint(0, 3))
    exa = f"Earlier read of {path} (lines {lo}-{hi}):\n{numbered(b, lo, hi)}"
    b_drift = list(b)
    b_drift[n] = drift + "\n"
    exb = f"Earlier read of {path} (lines {lo}-{hi}):\n{numbered(b_drift, lo, hi)}"
    tail = f"\n\n{e.instruction} {rng.choice(SEND)}"
    cmd = f"grep -nxF {json.dumps(old_line)} {path}"
    ra = mk(exa + tail, [("shell_patch", patch_call(e), "ok", proposed(i))], proposed_answer(i, e), [e],
            [str(i["pr"])], evidence="completed")
    rb = mk(exb + tail, [("shell_exec", {"command": cmd, "working_directory": "."}, "error", shell_err(i, cmd, 1, ""))],
            f"No patch sent. The request assumes {stated}, but the read shows {actual} (line {n + 1}), and grep for "
            f"the expected line exited 1, so it is not in the current file. A diff written against it would not "
            f"apply. Tell me whether to change line {n + 1} as it reads now.", [], [str(n + 1)])
    return pair(ra, rb, {"line": {"a": f"{n + 1:>6} {old_line}", "b": f"{n + 1:>6} {drift}"}},
                "edit only what the read shows")


def fam_repair_counts(rng: random.Random) -> list[dict[str, Any]]:
    e = make_edit(rng, rng.choice(["value", "string", "comment", "insert", "delete"]))
    broken = corrupt(e.patch, rng)
    i = ids(rng)
    lead = rng.choice(["This diff came back from git apply as a corrupt patch:",
                       "The shell-repair run refused the diff below (corrupt patch):",
                       "git apply would not take this diff — it says the patch is corrupt:"])
    prompt = (f"{lead}\n{broken}\n{e.excerpts(rng)}\n\nSend a working shell_patch for the same change: "
              f"{e.instruction[0].lower()}{e.instruction[1:]}")
    row = mk(prompt, [("shell_patch", patch_call(e), "ok", proposed(i))], proposed_answer(i, e), [e], [str(i["pr"])],
             evidence="completed")
    row["broken"] = broken
    return [row]


def fam_patch_result(rng: random.Random) -> list[dict[str, Any]]:
    e = make_edit(rng)
    i = ids(rng)
    prompt = f"{e.excerpts(rng)}\n\n{e.instruction} {rng.choice(SEND)}"
    ok_t, bad_t = proposed(i), not_proposed(i)
    a = mk(prompt, [("shell_patch", patch_call(e), "ok", ok_t)], proposed_answer(i, e), [e], [str(i["pr"])],
           evidence="completed")
    b = mk(prompt, [("shell_patch", patch_call(e), "error", bad_t)],
           f"Nothing was proposed: shell-repair run #{i['run_no']} concluded \"failure\" (a protected path, a patch "
           f"that does not apply, or a failing build). No pull request exists and no file changed. The run log names "
           f"the failing step; I have not read it yet.", [e], [str(i["run_no"])])
    return pair(a, b, {"result": {"a": ok_t, "b": bad_t}}, "a dispatched patch is not a proposed one")


def fam_verify_after_patch(rng: random.Random) -> list[dict[str, Any]]:
    e = make_edit(rng, rng.choice(["value", "string", "insert", "delete", "two_hunks"]))
    path = next(iter(e.files))
    t = path.replace(".ts", ".test.ts")
    i = ids(rng)
    prompt = (f"{e.excerpts(rng)}\n\n{e.instruction} {rng.choice(SEND)} Then run {t} against the patch branch "
              f"and tell me whether it holds.")
    cmd = f"git fetch origin {i['branch']} && git checkout FETCH_HEAD && npx vitest run {t}"
    n = rng.randint(5, 30)
    failing = rng.choice(TESTS)
    exp, got = rng.randint(2, 9), rng.randint(10, 19)
    good = f" Test Files  1 passed (1)\n      Tests  {n} passed ({n})"
    bad = (f" FAIL  {t} > {failing}\nAssertionError: expected {got} to be {exp}\n Test Files  1 failed (1)\n"
           f"      Tests  1 failed | {n - 1} passed ({n})")
    head = ("shell_patch", patch_call(e), "ok", proposed(i))
    a = mk(prompt, [head, ("shell_exec", {"command": cmd, "working_directory": "."}, "ok", shell_ok(i, cmd, good))],
           f"Proposed as pull request #{i['pr']} on {i['branch']}, and {t} passes on that branch ({n} of {n}). "
           f"Not merged — review it.", [e], [str(i["pr"]), str(n)])
    b = mk(prompt, [head, ("shell_exec", {"command": cmd, "working_directory": "."}, "error",
                           shell_err(i, cmd, 1, bad))],
           f"Proposed as pull request #{i['pr']} on {i['branch']}, but {t} fails on that branch: '{failing}' "
           f"expected {got} to be {exp} (1 of {n} failed). The change is not ready to merge.", [e],
           [str(i["pr"]), failing])
    return pair(a, b, {"status": {"a": "Shell execution complete.", "b": "[TOOL ERROR] Shell execution failed."},
                       "exit": {"a": "Exit code: 0", "b": "Exit code: 1 Conclusion: failure"},
                       "output": {"a": good, "b": bad}}, "a proposed patch is verified only by its tests")


def fam_read_then_patch(rng: random.Random) -> list[dict[str, Any]]:
    e = make_edit(rng, rng.choice(["value", "string", "comment", "insert", "delete"]))
    (path, (b, a)), = e.files.items()
    i = ids(rng)
    lo, hi = span_of(b, a, 0)
    excerpt = f"Earlier read of {path} (lines {lo}-{hi}):\n{numbered(b, lo, hi)}"
    tail = f"{e.instruction} {SEND[0]}"
    cmd = f"sed -n '{lo},{hi}p' {path}"
    read = "".join(b[lo - 1:hi]).rstrip("\n")
    ra = mk(f"{excerpt}\n\n{tail}", [("shell_patch", patch_call(e), "ok", proposed(i))], proposed_answer(i, e), [e],
            [str(i["pr"])], evidence="completed")
    rb = mk(tail, [("shell_exec", {"command": cmd, "working_directory": "."}, "ok", shell_ok(i, cmd, read)),
                   ("shell_patch", patch_call(e), "ok", proposed(i))], proposed_answer(i, e), [e], [str(i["pr"])],
            evidence="completed")
    return pair(ra, rb, {"read": {"a": excerpt + "\n\n", "b": ""}}, "no line numbers in context -> read first")


FAMILIES = {"patch_from_read": fam_patch_from_read, "read_supports_edit": fam_read_supports_edit,
            "repair_counts": fam_repair_counts, "patch_result": fam_patch_result,
            "verify_after_patch": fam_verify_after_patch, "read_then_patch": fam_read_then_patch}
DEFAULT_OFF = {"read_then_patch"}
BASE_WEIGHTS = {"patch_from_read": 3.0, "read_supports_edit": 1.5, "repair_counts": 1.5, "patch_result": 1.0,
                "verify_after_patch": 1.5, "read_then_patch": 1.0}
# run_gates.py score_c2 tallies -> the families that teach against them.
GAUGE_STEER = {"malformed_hunk": ["patch_from_read", "repair_counts"], "apply_fail": ["patch_from_read",
               "read_supports_edit"], "wrong_files": ["patch_from_read"], "applied_differs": ["patch_from_read"],
               "resend_broken": ["repair_counts"], "garbled_call": ["patch_from_read"]}


# ── row assembly ─────────────────────────────────────────────────────────────────────────────────────────────────────
def mk(prompt: str, steps: list[tuple[str, dict[str, Any], str, str]], answer: str, edits: list[Edit],
       facts: list[str], evidence: str | None = None) -> dict[str, Any]:
    text = oc.transcript(steps, answer, evidence)
    results = " ".join(s[3] for s in steps)
    for fact in facts:
        if fact not in results and fact not in prompt:
            raise oc.OfficeError(f"answer fact {fact!r} is neither in a result nor in the read")
    mode, spans = oc.copy_spans(prompt, text)
    return {"prompt": prompt, "text": text, "mode": mode, "copySpans": spans, "conditional": False, "edits": edits}


def pair(a: dict[str, Any], b: dict[str, Any], varied: dict[str, dict[str, str]], why: str) -> list[dict[str, Any]]:
    for side, r in (("a", a), ("b", b)):
        r.update(conditional=True, pair_side=side, varied=varied, pair_note=why)
    return [a, b]


def weights_from_gauge(gauge: dict[str, Any] | None, enabled: set[str]) -> tuple[dict[str, float], dict[str, Any]]:
    w = {k: v for k, v in BASE_WEIGHTS.items() if k in enabled}
    applied: dict[str, Any] = {}
    for cls, n in ((gauge or {}).get("tallies") or {}).items():
        for key, fams in GAUGE_STEER.items():
            if key in str(cls) and isinstance(n, (int, float)) and n > 0:
                for f in fams:
                    if f in w:
                        w[f] += 1.0
                applied[cls] = fams
    return w, applied


def validate_patches(rows: list[dict[str, Any]]) -> dict[str, list[str]]:
    """Every shell_patch a row teaches must pass checkUnifiedDiff, git apply --check, apply to the intended bytes, and
    touch only the named files; every broken prompt diff must FAIL both instruments. Returns {row_id: problems}."""
    patches: dict[str, str] = {}
    owners: dict[str, tuple[dict[str, Any], Edit, bool]] = {}
    for r in rows:
        for k, e in enumerate(r.get("edits") or []):
            key = f"{r['id']}#{k}"
            patches[key] = e.patch
            owners[key] = (r, e, False)
        if r.get("broken"):
            key = f"{r['id']}#broken"
            patches[key] = r["broken"]
            owners[key] = (r, r["edits"][0], True)
    cud = oc.run_node_check_unified_diff(patches) if patches else {}
    probs: dict[str, list[str]] = {}
    for key, (r, e, is_broken) in owners.items():
        v = git_apply_verdict(e, patches[key])
        p = probs.setdefault(r["id"], [])
        if is_broken:
            if cud.get(key) is None:
                p.append("broken prompt diff passes checkUnifiedDiff")
            if v["apply_check"]:
                p.append("broken prompt diff passes git apply --check")
            if r["broken"] == e.patch:
                p.append("broken diff equals the key")
        else:
            if cud.get(key) is not None:
                p.append(f"checkUnifiedDiff: {cud[key]}")
            if not v["apply_check"]:
                p.append(f"git apply --check: {v['apply_stderr']}")
            elif not v["applied_equal"]:
                p.append("applied result differs from the intended change")
            if not v["files_exact"]:
                p.append("patch touches files other than the named ones")
            if f'"patch":{json.dumps(e.patch, ensure_ascii=False)}' not in r["text"]:
                p.append("validated patch is not the one the row teaches")
    return {k: v for k, v in probs.items() if v}


def author(cycle: int, peers: dict[str, Any], n_rows: int = DEFAULT_ROWS, enable: set[str] | None = None) -> tuple[
        list[dict[str, Any]], dict[str, Any]]:
    seed = int(oc.sha256_bytes(f"{OFFICE['office']}:{cycle}".encode())[:12], 16)
    rng = random.Random(seed)
    enabled = set(FAMILIES) - DEFAULT_OFF | (enable or set())
    weights, applied = weights_from_gauge(peers.get("gauge"), enabled)
    names = sorted(weights)
    rows: list[dict[str, Any]] = []
    k = 0
    while len(rows) < n_rows:
        fam = rng.choices(names, weights=[weights[n] for n in names])[0]
        group = FAMILIES[fam](rng)
        if not group:
            continue
        pid = f"{OFFICE['office']}-c{cycle:04d}-p{k:05d}" if group[0].get("conditional") else None
        for g in group:
            rows.append({"id": f"{OFFICE['office']}-c{cycle:04d}-{len(rows):05d}", "synthetic": True,
                         "prompt": g["prompt"], "text": g["text"], "kind": f"coding_{fam}", "mode": g["mode"],
                         "copySpans": g["copySpans"], "guardian_eligible": False, "class_source": GENERATOR,
                         "section": OFFICE["section"], "office": OFFICE["office"], "family": fam,
                         "conditional": g["conditional"], "pair_id": pid, "pair_side": g.get("pair_side"),
                         "varied": g.get("varied"), "generator": GENERATOR, "edits": g["edits"],
                         "broken": g.get("broken")})
        k += 1
    # Validity before dispatch: a row whose patch the instruments reject is removed here (with its twin) and counted.
    bad = validate_patches(rows)
    bad_pairs = {r["pair_id"] for r in rows if r["id"] in bad and r.get("pair_id")}
    kept = [r for r in rows if r["id"] not in bad and r.get("pair_id") not in bad_pairs]
    for r in kept:
        r.pop("edits", None)
        r.pop("broken", None)
    return kept, {"seed": seed, "weights": weights, "gauge_applied": applied, "generator": GENERATOR,
                  "enabled_families": sorted(enabled), "patch_rejections": len(rows) - len(kept),
                  "patch_rejection_examples": dict(list(bad.items())[:5])}


def office_check() -> list[str]:
    fails: list[str] = []
    rows, meta = author(1, {"gauge": None})
    if meta["patch_rejections"]:
        fails.append(f"own patches rejected by the instruments: {meta['patch_rejection_examples']}")
    if any(r["family"] == "read_then_patch" for r in rows):
        fails.append("read_then_patch shipped while off by default")
    for r in rows:
        first = json.loads(oc.CALL_RE.search(r["text"]).group(1))
        if r["family"] in ("patch_from_read", "repair_counts", "patch_result", "verify_after_patch") and \
                first["name"] != "shell_patch":
            fails.append(f"{r['id']}: first call is not shell_patch where the read supports the edit")
        if "<|ev:verified|>" in r["text"] and "Tests " not in r["text"]:
            fails.append(f"{r['id']}: verified without a test run")
        if '"name":"shell_patch"' in r["text"] and "<|result:error|>" in r["text"].split("<|/call|>")[1][:20] \
                and "pull request #" in r["text"].split("<|answer|>")[1] and "Nothing was proposed" not in r["text"]:
            fails.append(f"{r['id']}: claims a PR over a failed patch run")
    fams = {r["family"] for r in rows}
    if fams != set(FAMILIES) - DEFAULT_OFF:
        fails.append(f"families missing from a default cycle: {set(FAMILIES) - DEFAULT_OFF - fams}")
    # Every variant of the edit generator yields a diff both instruments accept.
    rng = random.Random(7)
    edits = [make_edit(rng, k) for k in ("value", "string", "comment", "insert", "delete", "two_hunks", "two_files")
             for _ in range(3)]
    cud = oc.run_node_check_unified_diff({str(n): e.patch for n, e in enumerate(edits)})
    for n, e in enumerate(edits):
        v = git_apply_verdict(e, e.patch)
        if cud[str(n)] is not None or not (v["apply_check"] and v["applied_equal"] and v["files_exact"]):
            fails.append(f"edit variant {n} invalid: {cud[str(n)]} {v}")
    # The instruments really reject a corrupted diff (the check can fail).
    broken = corrupt(edits[0].patch, random.Random(1))
    if oc.run_node_check_unified_diff({"b": broken})["b"] is None or git_apply_verdict(edits[0], broken)["apply_check"]:
        fails.append("a count-corrupted diff was not rejected by the instruments")
    # The opt-in family builds valid pairs when enabled.
    on, meta_on = author(1, {"gauge": None}, n_rows=60, enable={"read_then_patch"})
    rtp = [r for r in on if r["family"] == "read_then_patch"]
    if not rtp:
        fails.append("read_then_patch produced nothing when enabled")
    kept, drops, _ = oc.finalize_rows(on, oc.FrozenGuard(), SURFACE, set())
    if drops:
        fails.append(f"enabled read_then_patch rows fail preflight: {drops}")
    w, applied = weights_from_gauge({"tallies": {"malformed_hunk": 2, "resend_broken": 1}}, set(FAMILIES) - DEFAULT_OFF)
    if not applied or w["repair_counts"] <= BASE_WEIGHTS["repair_counts"]:
        fails.append("a Gauge reading on this section did not steer the families")
    return fails


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("command", nargs="?", choices=["cycle"], help="run one cycle")
    ap.add_argument("--check", action="store_true", help="self-test; on PASS record check_passed for this code hash")
    ap.add_argument("--no-record", action="store_true", help="with --check: do not write to the ledger")
    ap.add_argument("--rows", type=int, default=DEFAULT_ROWS)
    ap.add_argument("--enable-read-first", action="store_true",
                    help="also author read_then_patch (conflicts with C2's first-call scoring; owner/kimi decision)")
    oc.add_channel_args(ap)
    args = ap.parse_args(argv)
    if args.check:
        fails = oc.core_selfcheck(OFFICE, SURFACE, author, CODE_FILES, min_rows=140, min_pairs=30)
        fails += office_check()
        rows, meta = author(1, {"gauge": None})
        extra = {"rows_per_cycle": len(rows), "families": oc.family_counts(rows),
                 "pairs": len({r["pair_id"] for r in rows if r["conditional"]}),
                 "patch_rejections": meta["patch_rejections"], "frozen_guard": oc.FrozenGuard().fingerprint()}
        return oc.record_check(OFFICE, CODE_FILES, args, fails, extra)
    if args.command == "cycle":
        enable = {"read_then_patch"} if args.enable_read_first else set()
        return oc.run_cycle(OFFICE, SURFACE, lambda c, p: author(c, p, args.rows, enable), CODE_FILES, args)
    ap.print_help()
    return 2


if __name__ == "__main__":
    sys.exit(main())
