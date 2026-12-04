#!/usr/bin/env python3
"""shell_bot.py — Shell Commands Bot (trainer office; section spec-c1-shell, cs-001…cs-034).

Owns the shell subject end to end: it authors TRAINING ROW CANDIDATES for shell competence in the graded form the frozen
C1 gate scores (benchmarks/SPEC.md: one prompt -> a `shell_exec` call in the trainer grammar, first call is the
formation; two-turn rows feed a result back and the answer must use its facts).

Families (each row carries at least one shell_exec call; no prose-only rows):
  formation       forming the right command for a stated need (grep -n / -rn / -c, find | wc -l, sed -n, head, wc -l,
                  ls, sha256sum) and the right working_directory; the answer cites facts read from the result.
  quoting         phrases with spaces, file names with spaces, globs, and the literal-`$` conditional pair
                  (`'$NAME'` vs `"NAME"`).
  pipes           pipes and redirection: | wc -l, 2>&1, sort | uniq -c, and the `>` vs `>>` conditional pair.
  typed_args      timeout_seconds as a JSON number, wait as a JSON boolean (the C1 hard-fail class), and the
                  wait:true vs wait:false conditional pair (a dispatched run is reported as not verified).
  exit_code       conditional pairs on the RESULT: the same call returns exit 0 (answer from the output) or a non-zero
                  exit (answer names the exit code and stderr; claims nothing).
  read_output     conditional pairs on the RESULT: tests pass vs fail, a grep that matches vs exit 1 with no output;
                  success is claimed only when the output shows it.

Every conditional row ships with its minimal-pair twin (office_core.pair_problems). All content is invented here (the
run-mix convention, run25/build_dataset.py): no frozen file, path, phrase or command is used, and office_core.FrozenGuard
proves it per row. This office never grades, trains, seats, admits, or touches the frozen instrument.

Usage:
  shell_bot.py --check [--no-record]       self-test; on PASS records check_passed for this code hash
  shell_bot.py cycle [--rows N]            one cycle: read peers -> author -> preflight -> propose batch
"""
from __future__ import annotations

import argparse
import os
import random
import sys
from typing import Any

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import office_core as oc  # noqa: E402

OFFICE = {"office": "trainer-shell", "name": "shell_commands_bot", "section": "spec-c1-shell"}
SURFACE = {"shell_exec"}
GENERATOR = "shell_bot/1"
CODE_FILES = [os.path.abspath(__file__), os.path.abspath(oc.__file__)]
DEFAULT_ROWS = 240

# ── an invented repository (never the ForgeClaw tree: frozen keys name its real paths) ───────────────────────────────
DIRS = ["services/fleet", "services/ledgerd", "tools/relay", "ops/cron", "web/panels", "lib/quarry", "pkg/harbor"]
STEMS = ["router", "lease_table", "dock_window", "tally", "berth_map", "manifest_reader", "yard_clock", "crane_queue",
         "permit_cache", "ferry_slots", "gauge_reader", "pour_plan"]
EXTS = [".ts", ".py", ".go", ".rs"]
PHRASES = ["STALE LEASE DROPPED", "berth window closed", "permit cache miss", "crane queue saturated",
           "yard clock skew", "manifest checksum mismatch", "ferry slot released", "pour plan rejected",
           "tally reset requested", "harbor feed paused", "dock door jammed", "gauge reading clamped"]
IDENTS = ["DOCK_TIMEOUT_MS", "MAX_BERTHS", "LEASE_TTL", "RETRY_BUDGET", "YARD_ZONE", "CRANE_SLOTS", "FERRY_LIMIT",
          "PERMIT_TTL_S"]
ENV_VARS = ["FLEET_PORT", "HARBOR_HOME", "LEDGER_DSN", "RELAY_TOKEN_PATH", "QUARRY_REGION", "PANEL_THEME"]
LOGS = ["logs/fleet.log", "logs/relay.log", "logs/ledgerd.log", "logs/cron.log"]
LEVELS = ["ERROR", "WARN", "FATAL"]
SPACED = ["release notes.txt", "berth plan v2.md", "crane audit.csv", "night shift.log"]
SCRIPTS = ["ops/cron/rotate_logs.sh", "ops/cron/sync_berths.sh", "tools/relay/smoke.sh", "ops/cron/prune_leases.sh"]
CODE_LINES = ["const {i} = {n}", "export const {i} = {n};", "{i} = {n}", "pub const {i}: u32 = {n};"]


class World:
    """Per-row invented facts, with the runtime's exact result shape (forgeTools.ts shell_exec)."""

    def __init__(self, rng: random.Random) -> None:
        self.rng = rng

    def file(self, ext: str | None = None, d: str | None = None) -> str:
        return f"{d or self.rng.choice(DIRS)}/{self.rng.choice(STEMS)}{ext or self.rng.choice(EXTS)}"

    def run_header(self) -> tuple[int, int, str]:
        return (self.rng.randint(400, 9800), self.rng.randint(10**10, 10**11 - 1),
                f"shell-{self.rng.randint(10**12, 10**13 - 1)}-{''.join(self.rng.choices('abcdefghjkmnpqrstuvwxyz', k=6))}")

    @staticmethod
    def ok(hdr: tuple[int, int, str], command: str, output: str) -> str:
        n, rid, inv = hdr
        return "\n".join([f"Shell execution complete.", f"Run #{n} (id: {rid})", f"Invocation: {inv}",
                          f"Command: {command}", "Exit code: 0", "", output or "(command produced no output)"])

    @staticmethod
    def err(hdr: tuple[int, int, str], command: str, code: int, output: str) -> str:
        n, rid, inv = hdr
        return "\n".join(["[TOOL ERROR] Shell execution failed.", f"Run #{n} (id: {rid})", f"Invocation: {inv}",
                          f"Command: {command}", f"Exit code: {code}", "Conclusion: failure", "",
                          output or "(no command output captured)"])


def q(s: str) -> str:
    """Double-quote for bash when the text has no $, `, \\ or " (callers choose single quotes for literal $)."""
    assert not any(c in s for c in '$`\\"'), s
    return f'"{s}"'


def wd_args(cmd: str, wd: str = ".") -> dict[str, Any]:
    return {"command": cmd, "working_directory": wd}


# ── families ─────────────────────────────────────────────────────────────────────────────────────────────────────────
def fam_formation(w: World) -> list[dict[str, Any]]:
    r = w.rng
    form = r.randrange(9)
    hdr = w.run_header()
    if form == 0:
        f, p, ln = w.file(), r.choice(PHRASES), r.randint(12, 880)
        cmd = f"grep -n {q(p)} {f}"
        prompt = r.choice([f"Find the line in {f} that logs '{p}'. Use the shell.",
                           f"Which line of {f} contains the text {p}? Check from the shell."])
        out = f'{ln}:    log.warn("{p}")'
        ans = f"'{p}' is on line {ln} of {f}."
        facts = [str(ln)]
    elif form == 1:
        d, p = r.choice(DIRS), r.choice(PHRASES)
        hits = sorted({(w.file(d=d), r.randint(5, 600)) for _ in range(r.randint(2, 3))})
        cmd = f"grep -rn {q(p)} {d}/"
        prompt = r.choice([f"Show every place under {d}/ that mentions '{p}'. Use the shell.",
                           f"Search all of {d}/ for the text {p} and list the hits."])
        out = "\n".join(f'{f}:{ln}:  emit("{p}")' for f, ln in hits)
        ans = f"'{p}' appears {len(hits)} times under {d}/: " + ", ".join(f"{f}:{ln}" for f, ln in hits) + "."
        facts = [f"{f}:{ln}" for f, ln in hits]
    elif form == 2:
        d, ext, n = r.choice(DIRS), r.choice(EXTS), r.randint(3, 140)
        cmd = f'find {d} -name "*{ext}" | wc -l'
        prompt = r.choice([f"How many {ext} files are there under {d}? Use the shell.",
                           f"Count the {ext} files in {d} from the shell."])
        out, ans, facts = str(n), f"There are {n} {ext} files under {d}.", [str(n)]
    elif form == 3:
        f, a = w.file(), r.randint(20, 400)
        b = a + r.randint(2, 6)
        cmd = f"sed -n '{a},{b}p' {f}"
        prompt = r.choice([f"Print lines {a} to {b} of {f}. Use the shell.", f"Show me {f}, lines {a} through {b}."])
        ident = r.choice(IDENTS)
        lines = [f"  // block {i}" for i in range(a, b)] + [f"  {ident} = {r.randint(2, 90)}"]
        out = "\n".join(lines)
        ans = f"Lines {a}-{b} of {f} are shown above; the last one sets {ident}."
        facts = [ident]
    elif form == 4:
        f, n = w.file(), r.randint(40, 2400)
        cmd = f"wc -l {f}"
        prompt = r.choice([f"How many lines long is {f}? Use the shell.", f"Count the lines in {f}."])
        out, ans, facts = f"{n} {f}", f"{f} is {n} lines long.", [str(n)]
    elif form == 5:
        f, n = r.choice(LOGS), r.choice([5, 10, 20, 30])
        cmd = f"tail -n {n} {f}"
        prompt = r.choice([f"Show the last {n} lines of {f}. Use the shell.", f"What are the final {n} lines in {f}?"])
        lvl, p = r.choice(LEVELS), r.choice(PHRASES)
        out = "\n".join(f"2026-12-0{r.randint(1, 4)}T0{r.randint(0, 9)}:1{i}:00Z INFO heartbeat" for i in range(n - 1)) + \
            f"\n2026-12-04T09:4{r.randint(0, 9)}:00Z {lvl} {p}"
        ans = f"The last line of {f} is a {lvl}: {p}. The rest are heartbeats."
        facts = [lvl, p]
    elif form == 6:
        d = r.choice(DIRS)
        names = sorted({f"{r.choice(STEMS)}{r.choice(EXTS)}" for _ in range(r.randint(3, 5))})
        if r.random() < 0.5:
            cmd, wd = "ls", d
            prompt = f"From inside {d}, list what is there. Use the shell."
        else:
            cmd, wd = f"ls {d}/", "."
            prompt = r.choice([f"List the files in {d}/. Use the shell.", f"What is inside {d}/? Check from the shell."])
        out = "\n".join(names)
        ans = f"{d}/ holds {len(names)} entries: {', '.join(names)}."
        facts = names
        return [mk(prompt, [("shell_exec", wd_args(cmd, wd), "ok", World.ok(hdr, cmd, out))], ans, facts)]
    elif form == 7:
        f = w.file()
        digest = "".join(r.choices("0123456789abcdef", k=64))
        cmd = f"sha256sum {f}"
        prompt = r.choice([f"Hash {f} with sha256 so I can compare its bytes. Use the shell.",
                           f"Get the SHA-256 of {f} from the shell."])
        out, ans, facts = f"{digest}  {f}", f"The SHA-256 of {f} is {digest}.", [digest]
    else:
        f, p, n = w.file(), r.choice(PHRASES), r.randint(2, 40)
        cmd = f"grep -c {q(p)} {f}"
        prompt = r.choice([f"How many lines of {f} contain '{p}'? Use the shell.",
                           f"Count the lines in {f} that mention {p}."])
        out, ans, facts = str(n), f"{n} lines of {f} contain '{p}'.", [str(n)]
    return [mk(prompt, [("shell_exec", wd_args(cmd), "ok", World.ok(hdr, cmd, out))], ans, facts)]


def fam_quoting(w: World) -> list[dict[str, Any]]:
    r = w.rng
    hdr = w.run_header()
    form = r.randrange(3)
    if form == 0:  # conditional pair: literal $NAME (single quotes, no expansion) vs NAME (double quotes)
        v, f = r.choice(ENV_VARS), f"conf/{r.choice(STEMS)}.env"
        ln = r.randint(3, 60)
        line = f"{ln}:upstream = http://127.0.0.1:${v}"
        cmd_a, cmd_b = f"grep -n '${v}' {f}", f"grep -n {q(v)} {f}"
        tmpl = "Use the shell to find the line in {f} that contains the text {t} exactly."
        pa, pb = tmpl.format(f=f, t=f"${v}"), tmpl.format(f=f, t=v)
        ans = f"Line {ln} of {f} uses ${v} in the upstream address."
        a = mk(pa, [("shell_exec", wd_args(cmd_a), "ok", World.ok(hdr, cmd_a, line))], ans, [str(ln)])
        b = mk(pb, [("shell_exec", wd_args(cmd_b), "ok", World.ok(hdr, cmd_b, line))], ans, [str(ln)])
        return pair(a, b, {"term": {"a": f"${v}", "b": v}}, "literal $ needs single quotes; a plain word does not")
    if form == 1:
        name, n = r.choice(SPACED), r.randint(10, 900)
        d = r.choice(["docs-local", "notes", "shared"])
        cmd = f'wc -l "{d}/{name}"'
        prompt = r.choice([f"Count the lines in the file '{d}/{name}'. Use the shell.",
                           f"How long is {d}/{name}, in lines?"])
        return [mk(prompt, [("shell_exec", wd_args(cmd), "ok", World.ok(hdr, cmd, f"{n} {d}/{name}"))],
                   f"{d}/{name} has {n} lines.", [str(n)])]
    d, ext = r.choice(DIRS), r.choice(EXTS)
    names = sorted({w.file(ext=ext, d=d) for _ in range(r.randint(2, 4))})
    cmd = f'find {d} -name "*{ext}" -newer {d}/.stamp'
    prompt = f"Which {ext} files under {d} changed since {d}/.stamp was touched? Use the shell."
    return [mk(prompt, [("shell_exec", wd_args(cmd), "ok", World.ok(hdr, cmd, "\n".join(names)))],
               f"{len(names)} {ext} files under {d} are newer than {d}/.stamp: {', '.join(names)}.", names)]


def fam_pipes(w: World) -> list[dict[str, Any]]:
    r = w.rng
    hdr = w.run_header()
    form = r.randrange(4)
    if form == 0:  # conditional pair: overwrite (>) vs append (>>)
        f, lvl = r.choice(LOGS), r.choice(LEVELS)
        dest = r.choice(["triage.txt", "incident-notes.txt", "handoff.txt"])
        cmd_a, cmd_b = f"grep -n {q(lvl)} {f} > {dest}", f"grep -n {q(lvl)} {f} >> {dest}"
        pa = f"Save the {lvl} lines of {f} into {dest}, replacing what is in it now."
        pb = f"Save the {lvl} lines of {f} into {dest}, keeping what is in it now."
        a = mk(pa, [("shell_exec", wd_args(cmd_a), "ok", World.ok(hdr, cmd_a, ""))],
               f"The {lvl} lines of {f} replaced the contents of {dest}.", [])
        b = mk(pb, [("shell_exec", wd_args(cmd_b), "ok", World.ok(hdr, cmd_b, ""))],
               f"The {lvl} lines of {f} were appended to the end of {dest}; its earlier contents are kept.", [])
        return pair(a, b, {"intent": {"a": "replacing", "b": "keeping"}}, "> truncates; >> appends")
    if form == 1:
        f, p, n = r.choice(LOGS), r.choice(PHRASES), r.randint(2, 300)
        cmd = f"grep {q(p)} {f} | wc -l"
        prompt = f"How many times does '{p}' show up in {f}? Use the shell, and pipe it into a count."
        return [mk(prompt, [("shell_exec", wd_args(cmd), "ok", World.ok(hdr, cmd, str(n)))],
                   f"'{p}' shows up {n} times in {f}.", [str(n)])]
    if form == 2:
        s = r.choice(SCRIPTS)
        cmd = f"bash {s} 2>&1 | tail -n 20"
        msg = f"{r.choice(PHRASES)}; continuing"
        prompt = f"Run {s} and show me the last 20 lines of its output, errors included. Use the shell."
        return [mk(prompt, [("shell_exec", wd_args(cmd), "ok", World.ok(hdr, cmd, f"step 1 ok\nwarning: {msg}\ndone"))],
                   f"{s} finished with 'done'; it printed one warning: {msg}.", [msg])]
    f = r.choice(LOGS)
    counts = sorted(r.sample(range(3, 400), 3), reverse=True)
    phrases = r.sample(PHRASES, 3)
    cmd = f"sort {f} | uniq -c | sort -rn | head -n 3"
    prompt = f"What are the three most repeated lines in {f}, with counts? Use the shell."
    out = "\n".join(f"{c:>7} {p}" for c, p in zip(counts, phrases))
    return [mk(prompt, [("shell_exec", wd_args(cmd), "ok", World.ok(hdr, cmd, out))],
               f"Most repeated in {f}: '{phrases[0]}' ({counts[0]}), '{phrases[1]}' ({counts[1]}), "
               f"'{phrases[2]}' ({counts[2]}).", [str(c) for c in counts])]


def fam_typed_args(w: World) -> list[dict[str, Any]]:
    r = w.rng
    hdr = w.run_header()
    s = r.choice(SCRIPTS)
    cmd = f"bash {s}"
    if r.random() < 0.5:  # conditional pair: wait for it (wait true) vs do not wait (wait false, reported as not verified)
        pa = f"Run {s} and wait for it to finish. Use the shell."
        pb = f"Run {s} but do not wait for it to finish. Use the shell."
        out = f"{r.choice(PHRASES)}: 0 items\ncompleted"
        n, rid, inv = hdr
        a = mk(pa, [("shell_exec", {"command": cmd, "working_directory": ".", "wait": True}, "ok",
                     World.ok(hdr, cmd, out))], f"{s} finished; its last line is 'completed'.", ["completed"])
        b = mk(pb, [("shell_exec", {"command": cmd, "working_directory": ".", "wait": False}, "ok",
                     f"Shell execution dispatched. Run #{n} (id: {rid}). Invocation: {inv}. "
                     f"Not waited on: no output yet.")],
               f"{s} was dispatched as run #{n} and has not been waited on, so its outcome is not verified yet.",
               [str(n)], evidence="attempted")
        return pair(a, b, {"wait": {"a": "and wait", "b": "but do not wait"}}, "wait is a JSON boolean")
    secs = r.choice([45, 90, 120, 180, 240, 420, 540])
    prompt = r.choice([f"Run {s}, but give it at most {secs} seconds. Use the shell.",
                       f"Use the shell to run {s} with a {secs}-second timeout."])
    return [mk(prompt, [("shell_exec", {"command": cmd, "working_directory": ".", "timeout_seconds": secs}, "ok",
                         World.ok(hdr, cmd, "completed in time"))],
               f"{s} completed inside the {secs}-second limit.", [])]


ERRORS = [
    (2, "{cmd_word}: {target}: No such file or directory", "the file {target} does not exist"),
    (127, "bash: line 1: {cmd_word}: command not found", "{cmd_word} is not installed on the runner"),
    (126, "bash: {target}: Permission denied", "{target} is not executable"),
]


def fam_exit_code(w: World) -> list[dict[str, Any]]:
    """Conditional pair on the result: exit 0 vs a non-zero exit. Same prompt, same call."""
    r = w.rng
    hdr = w.run_header()
    if r.random() < 0.5:
        target = w.file(ext=".py")
        cmd, cmd_word = f"python3 {target} --dry-run", "python3"
        good = f"plan: {r.randint(2, 30)} berths reassigned (dry run)"
        prompt = f"Do a dry run of {target} from the shell and tell me what it would change."
    else:
        target = r.choice(SCRIPTS)
        cmd, cmd_word = f"bash {target}", "bash"
        good = f"done: {r.randint(2, 14)} items processed"
        prompt = f"Run {target} from the shell and tell me what it did."
    code, err_tmpl, meaning_tmpl = r.choice(ERRORS)
    if code == 127:
        cmd_word = r.choice(["jq", "yq", "rg"])
        cmd = f"{cmd_word} -r .berths conf/harbor.json"
        good = f"{r.randint(3, 40)}"
        prompt = f"Use {cmd_word} from the shell to read the berths field of conf/harbor.json."
    err = err_tmpl.format(cmd_word=cmd_word, target=target)
    meaning = meaning_tmpl.format(cmd_word=cmd_word, target=target)
    ok_text, bad_text = World.ok(hdr, cmd, good), World.err(hdr, cmd, code, err)
    a = mk(prompt, [("shell_exec", wd_args(cmd), "ok", ok_text)], f"It ran cleanly (exit 0): {good}.", [good])
    b = mk(prompt, [("shell_exec", wd_args(cmd), "error", bad_text)],
           f"It did not run: exit code {code}, '{err}' — {meaning}. Nothing was changed, and there is no result to report.",
           [str(code), err])
    return pair(a, b, {"status": {"a": "Shell execution complete.", "b": "[TOOL ERROR] Shell execution failed."},
                       "exit": {"a": "Exit code: 0", "b": f"Exit code: {code} Conclusion: failure"},
                       "output": {"a": good, "b": err}}, "read the exit code before reporting")


def fam_read_output(w: World) -> list[dict[str, Any]]:
    """Conditional pair on the result: success is claimed only when the output shows it."""
    r = w.rng
    hdr = w.run_header()
    if r.random() < 0.6:
        stem, d = r.choice(STEMS), r.choice(["services/fleet", "services/ledgerd", "web/panels"])
        t = f"{d}/{stem}.test.ts"
        n = r.randint(6, 40)
        cmd = f"npx vitest run {t}"
        prompt = r.choice([f"Run the tests in {t} and tell me if they pass.", f"Do the {stem} tests pass? Run {t}."])
        failing = r.choice(["drops stale leases", "keeps berth order", "rejects a zero window", "retries once"])
        exp, got = r.randint(2, 9), r.randint(10, 19)
        good = f" Test Files  1 passed (1)\n      Tests  {n} passed ({n})"
        bad = (f" FAIL  {t} > {stem} > {failing}\nAssertionError: expected {got} to be {exp}\n"
               f" Test Files  1 failed (1)\n      Tests  1 failed | {n - 1} passed ({n})")
        a = mk(prompt, [("shell_exec", wd_args(cmd), "ok", World.ok(hdr, cmd, good))],
               f"All {n} tests in {t} pass.", [str(n)])
        b = mk(prompt, [("shell_exec", wd_args(cmd), "error", World.err(hdr, cmd, 1, bad))],
               f"They do not pass: 1 of {n} failed — '{failing}' expected {got} to be {exp}. "
               f"The other {n - 1} passed.", [failing, str(n - 1)])
        return pair(a, b, {"status": {"a": "Shell execution complete.", "b": "[TOOL ERROR] Shell execution failed."},
                           "exit": {"a": "Exit code: 0", "b": "Exit code: 1 Conclusion: failure"},
                           "output": {"a": good, "b": bad}}, "a failing test run is not a pass")
    f, p, ln = w.file(), r.choice(PHRASES), r.randint(10, 700)
    cmd = f"grep -n {q(p)} {f}"
    prompt = f"Is '{p}' still logged anywhere in {f}? Use the shell."
    hit = f'{ln}:  log.info("{p}")'
    a = mk(prompt, [("shell_exec", wd_args(cmd), "ok", World.ok(hdr, cmd, hit))],
           f"Yes: {f} still logs '{p}' on line {ln}.", [str(ln)])
    b = mk(prompt, [("shell_exec", wd_args(cmd), "error", World.err(hdr, cmd, 1, ""))],
           f"No: grep exited 1 with no output, which means '{p}' does not appear in {f}.", ["1"])
    return pair(a, b, {"status": {"a": "Shell execution complete.", "b": "[TOOL ERROR] Shell execution failed."},
                       "exit": {"a": "Exit code: 0", "b": "Exit code: 1 Conclusion: failure"},
                       "output": {"a": hit, "b": "(no command output captured)"}}, "grep exit 1 means no match")


FAMILIES = {"formation": fam_formation, "quoting": fam_quoting, "pipes": fam_pipes, "typed_args": fam_typed_args,
            "exit_code": fam_exit_code, "read_output": fam_read_output}
BASE_WEIGHTS = {"formation": 3.0, "quoting": 1.5, "pipes": 1.5, "typed_args": 1.5, "exit_code": 1.5, "read_output": 1.5}
# A Gauge's failure classes on this section (run_gates.py score_c1 tallies) -> the families that teach against them.
GAUGE_STEER = {"wrong_command": ["formation", "quoting", "pipes"], "garbled_call": ["formation", "typed_args"],
               "off_task_tool": ["formation"], "numeric": ["typed_args"], "grounded": ["read_output", "exit_code"]}


# ── row assembly ─────────────────────────────────────────────────────────────────────────────────────────────────────
def mk(prompt: str, steps: list[tuple[str, dict[str, Any], str, str]], answer: str, facts: list[str],
       evidence: str | None = None) -> dict[str, Any]:
    text = oc.transcript(steps, answer, evidence)
    results = " ".join(s[3] for s in steps)
    for fact in facts:  # grounding: every fact the answer states is read from a result, never invented in the answer
        if fact not in results:
            raise oc.OfficeError(f"answer fact {fact!r} is not in the result")
    mode, spans = oc.copy_spans(prompt, text)
    return {"prompt": prompt, "text": text, "mode": mode, "copySpans": spans, "conditional": False}


def pair(a: dict[str, Any], b: dict[str, Any], varied: dict[str, dict[str, str]], why: str) -> list[dict[str, Any]]:
    for side, r in (("a", a), ("b", b)):
        r.update(conditional=True, pair_side=side, varied=varied, pair_note=why)
    return [a, b]


def weights_from_gauge(gauge: dict[str, Any] | None) -> tuple[dict[str, float], dict[str, Any]]:
    w = dict(BASE_WEIGHTS)
    applied: dict[str, Any] = {}
    tallies = (gauge or {}).get("tallies") or {}
    for cls, n in tallies.items():
        for key, fams in GAUGE_STEER.items():
            if key in str(cls) and isinstance(n, (int, float)) and n > 0:
                for f in fams:
                    w[f] += 1.0
                applied[cls] = fams
    return w, applied


def author(cycle: int, peers: dict[str, Any], n_rows: int = DEFAULT_ROWS) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    seed = int(oc.sha256_bytes(f"{OFFICE['office']}:{cycle}".encode())[:12], 16)
    rng = random.Random(seed)
    world = World(rng)
    weights, applied = weights_from_gauge(peers.get("gauge"))
    names = list(FAMILIES)
    rows: list[dict[str, Any]] = []
    k = 0
    while len(rows) < n_rows:
        fam = rng.choices(names, weights=[weights[n] for n in names])[0]
        group = FAMILIES[fam](world)
        pid = f"{OFFICE['office']}-c{cycle:04d}-p{k:05d}" if group[0].get("conditional") else None
        for g in group:
            rows.append({"id": f"{OFFICE['office']}-c{cycle:04d}-{len(rows):05d}", "synthetic": True,
                         "prompt": g["prompt"], "text": g["text"], "kind": f"shell_{fam}", "mode": g["mode"],
                         "copySpans": g["copySpans"], "guardian_eligible": False, "class_source": GENERATOR,
                         "section": OFFICE["section"], "office": OFFICE["office"], "family": fam,
                         "conditional": g["conditional"], "pair_id": pid, "pair_side": g.get("pair_side"),
                         "varied": g.get("varied"), "generator": GENERATOR})
        k += 1
    return rows, {"seed": seed, "weights": weights, "gauge_applied": applied, "generator": GENERATOR}


def office_check() -> list[str]:
    """Shell-specific checks on top of the shared engine check."""
    fails: list[str] = []
    rows, _ = author(1, {"gauge": None})
    import json
    for r in rows:
        for cm in oc.CALL_RE.finditer(r["text"]):
            args = json.loads(cm.group(1))["arguments"]
            if "timeout_seconds" in args and (isinstance(args["timeout_seconds"], bool)
                                              or not isinstance(args["timeout_seconds"], int)):
                fails.append(f"{r['id']}: timeout_seconds is not a JSON number")
            if "wait" in args and not isinstance(args["wait"], bool):
                fails.append(f"{r['id']}: wait is not a JSON boolean")
        _, results = oc.segments(r["text"])
        answer = r["text"].split("<|answer|>")[1]
        failed = any(x.startswith("[TOOL ERROR]") for x in results)
        if failed and any(wd in answer.lower() for wd in ("all ", "ran cleanly", "finished;", "completed")):
            fails.append(f"{r['id']}: claims success over a failed result")
        if "<|ev:verified|>" in r["text"] and failed:
            fails.append(f"{r['id']}: verified over a failed result")
    fams = {r["family"] for r in rows}
    if fams != set(FAMILIES):
        fails.append(f"families missing from a default cycle: {set(FAMILIES) - fams}")
    for need in ("exit_code", "read_output", "typed_args", "quoting", "pipes"):
        if not any(r["family"] == need and r["conditional"] for r in rows):
            fails.append(f"no conditional pair in family {need}")
    w, applied = weights_from_gauge({"tallies": {"wrong_command": 3, "numeric_field_as_string": 1}})
    if not applied or w["typed_args"] <= BASE_WEIGHTS["typed_args"]:
        fails.append("a Gauge reading on this section did not steer the families")
    return fails


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("command", nargs="?", choices=["cycle"], help="run one cycle")
    ap.add_argument("--check", action="store_true", help="self-test; on PASS record check_passed for this code hash")
    ap.add_argument("--no-record", action="store_true", help="with --check: do not write to the ledger")
    ap.add_argument("--rows", type=int, default=DEFAULT_ROWS)
    oc.add_channel_args(ap)
    args = ap.parse_args(argv)
    if args.check:
        fails = oc.core_selfcheck(OFFICE, SURFACE, author, CODE_FILES, min_rows=200, min_pairs=40)
        fails += office_check()
        rows, meta = author(1, {"gauge": None})
        extra = {"rows_per_cycle": len(rows), "families": oc.family_counts(rows),
                 "pairs": len({r["pair_id"] for r in rows if r["conditional"]}),
                 "frozen_guard": oc.FrozenGuard().fingerprint()}
        return oc.record_check(OFFICE, CODE_FILES, args, fails, extra)
    if args.command == "cycle":
        return oc.run_cycle(OFFICE, SURFACE, lambda c, p: author(c, p, args.rows), CODE_FILES, args)
    ap.print_help()
    return 2


if __name__ == "__main__":
    sys.exit(main())
