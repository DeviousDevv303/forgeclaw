"""Tests for the trainer offices. Run: python3 -B -m unittest discover -s nexus-llm/trainers -p "test_*.py"

Each office's --check is the authoritative self-test (it plants every refusal the engine must make); these tests run it
without touching any real ledger, and pin a few engine properties directly."""
import contextlib
import importlib
import io
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import office_core as oc  # noqa: E402

OFFICES = [name for name in ("shell_bot", "coding_bot", "security_bot")
           if os.path.exists(os.path.join(os.path.dirname(__file__), name + ".py"))]


class OfficeChecks(unittest.TestCase):
    def test_each_office_check_passes_without_recording(self) -> None:
        for name in OFFICES:
            with self.subTest(office=name):
                mod = importlib.import_module(name)
                with tempfile.TemporaryDirectory() as tmp:
                    led = os.path.join(tmp, "cycles.jsonl")
                    out = io.StringIO()
                    with contextlib.redirect_stdout(out):
                        rc = mod.main(["--check", "--no-record", "--ledger", led])
                    self.assertEqual(rc, 0, out.getvalue())
                    self.assertFalse(os.path.exists(led), "--no-record wrote to the ledger")


class Engine(unittest.TestCase):
    def setUp(self) -> None:
        self.guard = oc.FrozenGuard()

    def row(self, prompt: str, text: str, **kw) -> dict:
        return {"id": "t", "synthetic": True, "prompt": prompt, "text": text, "kind": "k", "mode": "create",
                "section": "s", "office": "o", "family": "f", **kw}

    def test_frozen_instrument_hashes_are_verified(self) -> None:
        self.assertEqual(oc.sha256_file(oc.BENCH / "eval-coding.jsonl"), oc.FROZEN_BENCH["eval-coding.jsonl"])

    def test_every_frozen_c1_key_command_is_refused(self) -> None:
        for line in open(oc.BENCH / "eval-coding.jsonl"):
            r = json.loads(line)
            cmd = r["expect"].get("command_exact")
            if cmd:
                t = oc.transcript([("shell_exec", {"command": cmd}, "ok", "x")], "x")
                self.assertIsNotNone(self.guard.verdict(self.row("unrelated words entirely", t)), r["id"])

    def test_every_frozen_prompt_is_refused(self) -> None:
        t = oc.transcript([("shell_exec", {"command": "ls"}, "ok", "x")], "x")
        for line in open(oc.BENCH / "eval-coding.jsonl"):
            r = json.loads(line)
            self.assertIsNotNone(self.guard.verdict(self.row(r["prompt"], t)), r["id"])

    def test_canonical_call_order_and_types(self) -> None:
        self.assertEqual(oc.call_json("shell_exec", {"wait": False, "command": "ls"}),
                         '{"name":"shell_exec","arguments":{"command":"ls","wait":false}}')
        with self.assertRaises(oc.OfficeError):
            oc.call_json("shell_exec", {"command": "ls", "steps": 3})

    def test_pair_compares_context_only_up_to_divergence(self) -> None:
        a = self.row("Run x, replacing it.", oc.transcript([("shell_exec", {"command": "a > f"}, "ok", "r1")], "A"),
                     pair_id="p", pair_side="a", varied={"v": {"a": "replacing", "b": "keeping"}})
        b = self.row("Run x, keeping it.", oc.transcript([("shell_exec", {"command": "a >> f"}, "ok", "r2")], "B"),
                     pair_id="p", pair_side="b", varied={"v": {"a": "replacing", "b": "keeping"}})
        self.assertEqual(oc.pair_problems(a, b), [])  # results after the divergent call are consequences
        b2 = {**b, "prompt": "Run x, keeping it. Now."}
        self.assertTrue(oc.pair_problems(a, b2))

    def test_ledger_is_append_only_and_counts_bad_lines(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            p = os.path.join(tmp, "c.jsonl")
            log = oc.JsonlLog(p)
            log.append({"event": "a"})
            with open(p, "a") as fh:
                fh.write("not json\n")
            log.append({"event": "b"})
            self.assertEqual([r["event"] for r in log.read()], ["a", "b"])
            self.assertEqual(log.bad_lines, 1)


if __name__ == "__main__":
    unittest.main()
