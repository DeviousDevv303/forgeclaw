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
