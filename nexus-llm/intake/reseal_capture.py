"""Seal captured records at rest on the harvest machine (owner ruling 2026-12-11).

Records captured before relay #567 (code records) and before the capture-sealing pass (capture events) were harvested
to the training machine in plain text. This seals, in place, exactly what the relay now seals at capture time:

- kind "code" records: every system message's content (the owner's private framework rides there);
- kind "event" records: event.input and event.result (what was typed and what came back).

Same format as the relay and the app: fcenc:v1 (AES-256-GCM over deflate-raw), opened with
.github/scripts/payload_seal.py open_sealed and the payload key. Recoverable: whoever holds the key can open it.

Usage (dry run by default; nothing is written without --write):
    FC_PAYLOAD_KEY=... python3 nexus-llm/intake/reseal_capture.py PATH [PATH ...]
    FC_PAYLOAD_KEY=... FC_OWNER_KEY=... python3 nexus-llm/intake/reseal_capture.py --write PATH [PATH ...]

PATH may be a .json or .jsonl file or a directory (searched recursively for both). Records are found anywhere in the
JSON (a bare record, a list, the relay export's {"records": [...]}). With FC_OWNER_KEY set, each changed record's
"sig" is recomputed exactly as the relay does (HMAC-SHA256 over the sorted-key canonical JSON without "sig"); without
it, a changed record's old signature no longer matches and the record is marked "sig_stale": true.

Keys are read from the environment only and are never printed.
"""

from __future__ import annotations

import argparse
import hashlib
import hmac
import json
import os
import sys
import tempfile
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / ".github" / "scripts"))
from payload_seal import SEALED_PREFIX, seal  # noqa: E402  (shared format: one implementation)

SYSTEM_WITHHELD = "[system prompt withheld: the relay had no usable PAYLOAD_KEY, and it is never stored plain]"
EVENT_FIELDS = ("input", "result")


def canonical(record: dict) -> str:
    """The relay's canonicalRecord: keys sorted at every level, "sig" dropped, JSON.stringify spacing."""

    def norm(v: Any) -> Any:
        if isinstance(v, list):
            return [norm(x) for x in v]
        if isinstance(v, dict):
            return {k: norm(v[k]) for k in sorted(v) if k != "sig"}
        return v

    return json.dumps(norm(record), ensure_ascii=False, separators=(",", ":"))


def _plain(text: Any) -> bool:
    return isinstance(text, str) and bool(text) and not text.startswith(SEALED_PREFIX) and text != SYSTEM_WITHHELD


def reseal_record(record: dict, key: str, owner_key: str | None) -> bool:
    """Seal one record in place. True when anything changed."""
    changed = False
    if record.get("kind") == "code" and isinstance(record.get("messages"), list):
        for m in record["messages"]:
            if isinstance(m, dict) and m.get("role") == "system" and _plain(m.get("content")):
                m["content"] = seal(m["content"], key)
                changed = True
        if changed:
            record["system"] = "sealed"
    elif record.get("kind") == "event" and isinstance(record.get("event"), dict):
        event = record["event"]
        for f in EVENT_FIELDS:
            if _plain(event.get(f)):
                event[f] = seal(event[f], key)
                changed = True
        if changed:
            record["sealed"] = "sealed"
    if changed:
        if owner_key:
            record.pop("sig_stale", None)
            record["sig"] = hmac.new(owner_key.encode(), canonical(record).encode(), hashlib.sha256).hexdigest()
        elif "sig" in record:
            record["sig_stale"] = True
    return changed


def reseal_value(value: Any, key: str, owner_key: str | None) -> int:
    """Walk any JSON value; seal every record found. Returns how many records changed."""
    if isinstance(value, list):
        return sum(reseal_value(v, key, owner_key) for v in value)
    if isinstance(value, dict):
        if value.get("kind") in ("code", "event"):
            return int(reseal_record(value, key, owner_key))
        return sum(reseal_value(v, key, owner_key) for v in value.values())
    return 0


def _files(paths: list[str]) -> list[Path]:
    out: list[Path] = []
    for p in map(Path, paths):
        if p.is_dir():
            out += sorted(x for x in p.rglob("*") if x.suffix in (".json", ".jsonl") and x.is_file())
        elif p.is_file():
            out.append(p)
    return out


def reseal_file(path: Path, key: str, owner_key: str | None, write: bool) -> int:
    text = path.read_text(encoding="utf-8")
    if path.suffix == ".jsonl":
        lines = text.splitlines()
        changed = 0
        out_lines = []
        for line in lines:
            if not line.strip():
                out_lines.append(line)
                continue
            value = json.loads(line)
            n = reseal_value(value, key, owner_key)
            changed += n
            out_lines.append(json.dumps(value, ensure_ascii=False) if n else line)
        new_text = "\n".join(out_lines) + ("\n" if text.endswith("\n") else "")
    else:
        value = json.loads(text)
        changed = reseal_value(value, key, owner_key)
        new_text = json.dumps(value, ensure_ascii=False, indent=2) + "\n"
    if changed and write:
        fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.")
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(new_text)
        os.replace(tmp, path)
    return changed


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("paths", nargs="+")
    parser.add_argument("--write", action="store_true", help="rewrite files in place (default: dry run)")
    args = parser.parse_args(argv)
    key = os.environ.get("FC_PAYLOAD_KEY", "").strip()
    if not key:
        print("FC_PAYLOAD_KEY is not set; nothing was read or changed.", file=sys.stderr)
        return 2
    owner_key = os.environ.get("FC_OWNER_KEY", "").strip() or None
    total = 0
    for path in _files(args.paths):
        n = reseal_file(path, key, owner_key, args.write)
        if n:
            print(f"{'sealed' if args.write else 'would seal'} {n} record(s): {path}")
        total += n
    print(f"{'Sealed' if args.write else 'Dry run: would seal'} {total} record(s)."
          + ("" if owner_key or not total else " FC_OWNER_KEY not set: changed records are marked sig_stale."))
    return 0


if __name__ == "__main__":
    sys.exit(main())
