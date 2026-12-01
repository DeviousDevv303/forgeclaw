"""Held-Out Probe Bot (the Examiner) — the evaluation-only guard (law 2).

Probe cases are evaluation-only forever. This module is what the mixer, the foundry and any correction-package builder import
to REFUSE them. It is deliberately tiny and stdlib-only so another office can vendor it without the rest of the Examiner.

    from probe_guard import ProbeGuard
    guard = ProbeGuard.load("<state>/probe-registry.json")    # verifies every registered manifest by its sha256
    hits = guard.scan_rows(rows)                              # [] or [{"row": i, "set_id": ..., "match": "prompt"|"case"}]
    if hits: refuse the mix/package/spec

Matching is by sha256 of the normalized prompt and of (normalized prompt + prefix) — the same keys probe_disjoint.py uses, so a
row the Examiner would call a duplicate is a row the guard refuses. Retired sets stay in the registry: a retired probe is still
a probe, and never becomes training data.

CLI:  python probe_guard.py --registry <state>/probe-registry.json --scan <mix.jsonl> [...]   exit 1 on any hit
"""
from __future__ import annotations

import argparse
import json
import os
import sys

from probe_disjoint import case_key, file_sha, normalize, read_rows, sha


class RegistryError(Exception):
    pass


class ProbeGuard:
    def __init__(self, sets: list[dict]):
        self.sets = sets
        self.prompt_keys: dict[str, str] = {}
        self.case_keys: dict[str, str] = {}
        for s in sets:
            for k in s["prompt_keys"]:
                self.prompt_keys[k] = s["set_id"]
            for k in s["case_keys"]:
                self.case_keys[k] = s["set_id"]

    @classmethod
    def load(cls, registry_path: str, verify: bool = True) -> "ProbeGuard":
        if not os.path.exists(registry_path):
            return cls([])
        with open(registry_path, encoding="utf-8") as fh:
            reg = json.load(fh)
        sets = []
        base = os.path.dirname(os.path.abspath(registry_path))
        for s in reg.get("sets", []):
            if not os.path.isabs(s["manifest_path"]):
                s = {**s, "manifest_path": os.path.join(base, s["manifest_path"])}
            if verify:
                mpath = s["manifest_path"]
                if not os.path.exists(mpath):
                    raise RegistryError(f"registered manifest missing: {mpath} (set {s['set_id']}); refusing to guess what it held")
                if file_sha(mpath) != s["manifest_sha256"]:
                    raise RegistryError(f"manifest hash mismatch for set {s['set_id']}: the registered probe set moved")
                with open(mpath, encoding="utf-8") as fh:
                    m = json.load(fh)
                keys_path = os.path.join(os.path.dirname(mpath), m["keys_file"])
                if file_sha(keys_path) != m["keys_sha256"]:
                    raise RegistryError(f"keys file hash mismatch for set {s['set_id']}")
            with open(os.path.join(os.path.dirname(s["manifest_path"]), "probe-keys.json"), encoding="utf-8") as fh:
                keys = json.load(fh)
            sets.append({"set_id": s["set_id"], "status": s["status"], "prompt_keys": keys["prompt_keys"], "case_keys": keys["case_keys"]})
        return cls(sets)

    def match(self, row: dict) -> tuple[str, str] | None:
        p = row.get("prompt")
        if not isinstance(p, str):
            return None
        k = sha(normalize(p))
        if k in self.prompt_keys:
            return self.prompt_keys[k], "prompt"
        if "prefix" in row:
            ck = case_key(p, row.get("prefix") or "")
            if ck in self.case_keys:
                return self.case_keys[ck], "case"
        return None

    def scan_rows(self, rows) -> list[dict]:
        hits = []
        for i, row in enumerate(rows):
            m = self.match(row)
            if m:
                hits.append({"row": i, "id": row.get("id"), "set_id": m[0], "match": m[1]})
        return hits

    def scan_file(self, path: str) -> list[dict]:
        return self.scan_rows(read_rows(path))


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Refuse any row that is a registered probe case (law 2).")
    ap.add_argument("--registry", required=True)
    ap.add_argument("--scan", nargs="+", required=True)
    a = ap.parse_args(argv)
    guard = ProbeGuard.load(a.registry)
    bad = 0
    for path in a.scan:
        hits = guard.scan_file(path)
        print(json.dumps({"file": path, "sha256": file_sha(path), "probe_hits": len(hits), "sets": sorted({h["set_id"] for h in hits})}))
        bad += len(hits)
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
