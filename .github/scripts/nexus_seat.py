"""The seated Nexus checkpoint, read from .github/nexus-runtime/seat.json.

seat_publish.py (nexus-llm/curriculum) writes that file with the checkpoint parts beside it when seat_check.py seats a run,
so the workflows serve whatever is seated without a code change. Each loader still verifies the reassembled parts against
the sha256 recorded here before any generation: a mismatch fails the run, and there is no fallback model.
"""
import json
import pathlib

RUNTIME_DIR = pathlib.Path(__file__).resolve().parents[1] / "nexus-runtime"


def load_seat(runtime_dir=RUNTIME_DIR):
    seat = json.loads((pathlib.Path(runtime_dir) / "seat.json").read_text())
    for key in ("model", "run", "sha256"):
        if not seat.get(key):
            raise ValueError(f"seat.json has no {key}")
    return seat


SEAT = load_seat()
MODEL_NAME = SEAT["model"]
EXPECTED_SHA256 = SEAT["sha256"]
RUN_LABEL = f"Run {SEAT['run']}"


def route(subject=None, seat=None):
    """Per-subject seats (owner ruling 2026-12-09): which checkpoint answers this subject. Mirrors seat_publish.route().

    Returns {model, run, sha256, parts_dir, route, why}. No subject, or a subject nobody holds: the default (root parts)
    answers and `why` says so. A holder listed without stored parts raises: no silent fallback."""
    seat = seat or SEAT
    default = {"model": seat["model"], "run": seat["run"], "sha256": seat["sha256"], "parts_dir": RUNTIME_DIR}
    holder = (seat.get("subjects") or {}).get(subject) if subject else None
    if not holder:
        return {**default, "route": "default", "why": "no subject given" if not subject else f"no seat holder for {subject!r}"}
    if holder["model"] == seat["model"]:
        return {**default, "route": "subject", "why": f"{subject}: held by the default"}
    ck = (seat.get("checkpoints") or {}).get(holder["model"])
    if not ck:
        raise ValueError(f"seat.json: {subject} is held by {holder['model']} but no stored checkpoint is listed for it")
    return {"model": holder["model"], "run": ck["run"], "sha256": ck["sha256"], "parts_dir": RUNTIME_DIR / ck["dir"],
            "route": "subject", "why": f"{subject}: seat holder"}
