#!/usr/bin/env python3
"""pipe_cli.py: the steering hands' side of the ForgeClaw live-supervision pipe.

The page (src/lib/supervision/pipe.ts) polls `pipe/directives.json` and writes `pipe/step-ledger.json` in a
PRIVATE repository on the operator's account (default `forgeclaw-supervision`). This tool writes the first file
and reads the second, through the GitHub Contents API. It invents no format: directives are written as the
`forgeclaw-steering-directives` v1 document that importSteeringDirectives reads, and the ledger is read as
`forgeclaw-step-ledger` v1.

Only the doctrine's two hands may post: --source owner | regulator. The page refuses anything else anyway.
The token is read from GH_TOKEN (or GITHUB_TOKEN) and is never printed.

  pipe_cli.py turns    --repo OWNER/forgeclaw-supervision            # open turns (the ones a directive can steer)
  pipe_cli.py post     --repo ... --source regulator --turn RUN_ID --note "cite two sources"
  pipe_cli.py post     --repo ... --source owner --turn RUN_ID --halt
  pipe_cli.py readback --repo ... --directive ID                      # the steering event, as the mesh reads it
  pipe_cli.py --check                                                 # offline self-test
"""
from __future__ import annotations

import argparse
import base64
import json
import os
import secrets
import sys
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone

DIRECTIVES_PATH = "pipe/directives.json"
LEDGER_PATH = "pipe/step-ledger.json"
HANDS = ("owner", "regulator")
DEFAULT_TTL_S = 600


def iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def make_directive(source: str, turn: str, note: str | None, halt: bool, ttl_s: int, now: datetime) -> dict:
    if source not in HANDS:
        raise ValueError(f"source must be one of {HANDS}")
    if not turn:
        raise ValueError("a directive is scoped to one turn: give --turn RUN_ID (or '*' for whichever turn is active)")
    if halt == bool(note):
        raise ValueError("give exactly one of --note TEXT or --halt")
    d = {
        "id": f"steer-{int(now.timestamp() * 1000)}-{secrets.token_hex(3)}",
        "turnId": turn,
        "kind": "halt" if halt else "note",
        "source": source,
        "createdAt": iso(now),
        "expiresAt": iso(now + timedelta(seconds=ttl_s)),
    }
    if note:
        d["note"] = note
    return d


def merge_document(existing: dict | None, new: dict, now: datetime) -> dict:
    """Keep unexpired directives already in the file (the page skips ids it has seen), add the new one."""
    kept = []
    for d in (existing or {}).get("directives", []) if isinstance(existing, dict) else []:
        try:
            if datetime.fromisoformat(d["expiresAt"].replace("Z", "+00:00")) > now:
                kept.append(d)
        except (KeyError, ValueError, AttributeError):
            continue
    return {"format": "forgeclaw-steering-directives", "version": 1, "exportedAt": iso(now), "directives": kept + [new]}


class GitHub:
    def __init__(self, repo: str):
        token = os.environ.get("GH_TOKEN") or os.environ.get("GITHUB_TOKEN")
        if not token:
            sys.exit("GH_TOKEN (or GITHUB_TOKEN) is not set")
        self.repo, self.token = repo, token

    def call(self, method: str, path: str, body: dict | None = None):
        req = urllib.request.Request(f"https://api.github.com/repos/{self.repo}/{path}", method=method,
                                     data=json.dumps(body).encode() if body is not None else None,
                                     headers={"Authorization": f"token {self.token}", "Accept": "application/vnd.github+json",
                                              "Content-Type": "application/json", "User-Agent": "forgeclaw-pipe-cli"})
        try:
            with urllib.request.urlopen(req, timeout=30) as res:
                return res.status, json.loads(res.read() or b"null")
        except urllib.error.HTTPError as err:
            return err.code, None

    def private_or_exit(self):
        status, repo = self.call("GET", "")
        if status != 200 or not repo:
            sys.exit(f"cannot read {self.repo}: HTTP {status}")
        if repo.get("private") is not True:
            sys.exit(f"{self.repo} is not private; the pipe refuses it")
        return repo.get("default_branch") or "main"

    def read_json(self, path: str):
        status, body = self.call("GET", f"contents/{path}")
        if status == 404:
            return None, None
        if status != 200:
            sys.exit(f"reading {path}: HTTP {status}")
        return json.loads(base64.b64decode(body["content"]).decode("utf-8")), body["sha"]


def cmd_post(args) -> int:
    gh = GitHub(args.repo)
    branch = gh.private_or_exit()
    now = datetime.now(timezone.utc)
    d = make_directive(args.source, args.turn, args.note, args.halt, args.ttl, now)
    existing, sha = gh.read_json(DIRECTIVES_PATH)
    doc = merge_document(existing, d, now)
    body = {"message": f"steer {d['kind']} {d['turnId']} by {d['source']}", "branch": branch,
            "content": base64.b64encode(json.dumps(doc, indent=2).encode()).decode()}
    if sha:
        body["sha"] = sha
    status, _ = gh.call("PUT", f"contents/{DIRECTIVES_PATH}", body)
    if status not in (200, 201):
        sys.exit(f"writing directives: HTTP {status}")
    print(json.dumps({"posted": d}, indent=2))
    return 0


def cmd_turns(args) -> int:
    gh = GitHub(args.repo)
    gh.private_or_exit()
    ledger, _ = gh.read_json(LEDGER_PATH)
    if not ledger:
        print("no ledger pushed yet")
        return 1
    for t in ledger.get("turns", []):
        if not t.get("outcome"):
            print(json.dumps({"id": t["id"], "provider": t.get("provider"), "startedAt": t.get("startedAt"), "steps": len(t.get("steps", []))}))
    return 0


def cmd_readback(args) -> int:
    gh = GitHub(args.repo)
    gh.private_or_exit()
    ledger, _ = gh.read_json(LEDGER_PATH)
    if not ledger:
        print("no ledger pushed yet")
        return 1
    pipe = ledger.get("pipe", {})
    hits = [{"turn": t["id"], "provider": t.get("provider"), "outcome": t.get("outcome"), "event": e}
            for t in ledger.get("turns", []) for e in t.get("steering", []) if e.get("directiveId") == args.directive]
    print(json.dumps({"exportedAt": ledger.get("exportedAt"),
                      "imported": [r for r in pipe.get("imported", []) if r.get("id") == args.directive],
                      "refused": [r for r in pipe.get("refused", []) if r.get("id") == args.directive],
                      "steering_events": hits}, indent=2))
    return 0 if hits else 2


def self_test() -> list[str]:
    fails = []
    now = datetime(2026, 12, 2, 12, 0, tzinfo=timezone.utc)
    d = make_directive("regulator", "run-1", "cite sources", False, 600, now)
    if set(d) != {"id", "turnId", "kind", "source", "createdAt", "expiresAt", "note"} or d["kind"] != "note":
        fails.append(f"directive shape: {d}")
    h = make_directive("owner", "*", None, True, 60, now)
    if h["kind"] != "halt" or "note" in h:
        fails.append("halt shape")
    for bad in (("bot", "run-1", "x", False), ("owner", "", "x", False), ("owner", "run-1", None, False), ("owner", "run-1", "x", True)):
        try:
            make_directive(*bad, 600, now)
            fails.append(f"accepted {bad}")
        except ValueError:
            pass
    stale = dict(d, id="stale", expiresAt=iso(now - timedelta(seconds=1)))
    doc = merge_document({"directives": [stale, d]}, h, now)
    if doc["format"] != "forgeclaw-steering-directives" or doc["version"] != 1 or [x["id"] for x in doc["directives"]] != [d["id"], h["id"]]:
        fails.append("merge_document must drop expired directives and keep the envelope format")
    return fails


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--check", action="store_true")
    sub = ap.add_subparsers(dest="cmd")
    for name in ("post", "turns", "readback"):
        p = sub.add_parser(name)
        p.add_argument("--repo", required=True, help="OWNER/forgeclaw-supervision")
        if name == "post":
            p.add_argument("--source", required=True, choices=HANDS)
            p.add_argument("--turn", required=True)
            p.add_argument("--note")
            p.add_argument("--halt", action="store_true")
            p.add_argument("--ttl", type=int, default=DEFAULT_TTL_S)
        if name == "readback":
            p.add_argument("--directive", required=True)
    args = ap.parse_args(argv)
    if args.check:
        fails = self_test()
        for f in fails:
            print(f"FAIL: {f}")
        print(f"pipe_cli --check: {'FAIL' if fails else 'PASS'}")
        return 1 if fails else 0
    if args.cmd == "post":
        return cmd_post(args)
    if args.cmd == "turns":
        return cmd_turns(args)
    if args.cmd == "readback":
        return cmd_readback(args)
    ap.print_help()
    return 1


if __name__ == "__main__":
    sys.exit(main())
