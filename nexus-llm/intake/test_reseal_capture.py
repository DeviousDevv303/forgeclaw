import base64
import hashlib
import hmac
import importlib.util
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

HAVE_CRYPTO = importlib.util.find_spec("cryptography") is not None
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parents[1] / ".github" / "scripts"))

KEY = base64.b64encode(bytes(range(1, 33))).decode()
SECRET = "PHASE 1 — ASSUMPTIONS (private framework) ñ 漢"


@unittest.skipUnless(HAVE_CRYPTO, "cryptography is not installed")
class ResealCaptureTest(unittest.TestCase):
    def setUp(self):
        import reseal_capture
        from payload_seal import open_sealed
        self.rc = reseal_capture
        self.open = open_sealed

    def records(self):
        code = {"v": 2, "id": "code-1", "kind": "code", "member": "owner", "model": "m",
                "messages": [{"role": "system", "content": SECRET}, {"role": "user", "content": "fix it"}],
                "result": "ok", "ts": "t", "sig": "old"}
        event = {"v": 1, "kind": "event", "id": "c1", "ts": "t", "member": "owner",
                 "event": {"channel": "chat", "input": SECRET, "result": "the answer", "context": "channel=chat"}, "sig": "old"}
        visitor = {"v": 2, "kind": "answer", "task": "visitor task", "result": "x", "sig": "keep"}
        return code, event, visitor

    def test_dry_run_changes_nothing_and_write_seals_jsonl_and_export_json(self):
        code, event, visitor = self.records()
        with tempfile.TemporaryDirectory() as d:
            jl = Path(d, "inbox.jsonl")
            jl.write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in (code, visitor)) + "\n", encoding="utf-8")
            ex = Path(d, "sub", "export.json")
            ex.parent.mkdir()
            ex.write_text(json.dumps({"records": [event], "complete": True}, ensure_ascii=False), encoding="utf-8")
            before = jl.read_text(encoding="utf-8")
            os.environ["FC_PAYLOAD_KEY"] = KEY
            os.environ.pop("FC_OWNER_KEY", None)
            self.assertEqual(self.rc.main([d]), 0)
            self.assertEqual(jl.read_text(encoding="utf-8"), before)
            os.environ["FC_OWNER_KEY"] = "owner-key-test"
            self.assertEqual(self.rc.main(["--write", d]), 0)
            text = jl.read_text(encoding="utf-8") + ex.read_text(encoding="utf-8")
            self.assertNotIn("ASSUMPTIONS", text)
            self.assertNotIn("the answer", text)
            sealed_code, kept_visitor = [json.loads(x) for x in jl.read_text(encoding="utf-8").splitlines()]
            self.assertEqual(self.open(sealed_code["messages"][0]["content"], KEY), SECRET)
            self.assertEqual(sealed_code["messages"][1]["content"], "fix it")
            self.assertEqual(kept_visitor, visitor)
            sealed_event = json.loads(ex.read_text(encoding="utf-8"))["records"][0]
            self.assertEqual(self.open(sealed_event["event"]["input"], KEY), SECRET)
            self.assertEqual(sealed_event["event"]["context"], "channel=chat")
            for r in (sealed_code, sealed_event):
                want = hmac.new(b"owner-key-test", self.rc.canonical(r).encode(), hashlib.sha256).hexdigest()
                self.assertEqual(r["sig"], want)
            # A second pass seals nothing more.
            self.assertEqual(self.rc.reseal_value(sealed_code, KEY, None), 0)

    def test_without_owner_key_changed_records_are_marked_sig_stale(self):
        code, _, _ = self.records()
        self.assertEqual(self.rc.reseal_value(code, KEY, None), 1)
        self.assertTrue(code["sig_stale"])

    def test_refuses_without_payload_key(self):
        os.environ.pop("FC_PAYLOAD_KEY", None)
        self.assertEqual(self.rc.main(["."]), 2)

    def test_canonical_matches_the_relay(self):
        # relay canonicalRecord: JSON.stringify of the record with keys sorted at every level and "sig" dropped.
        self.assertEqual(self.rc.canonical({"b": 1, "sig": "x", "a": {"d": [1, {"f": 2, "e": "ñ"}], "c": None}}),
                         '{"a":{"c":null,"d":[1,{"e":"ñ","f":2}]},"b":1}')


if __name__ == "__main__":
    unittest.main()
