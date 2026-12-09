"""payload_seal.py: pinned to the same vector as src/lib/payloadSeal.test.ts (owner directive 2026-12-09)."""

import base64
import os
import pathlib
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import payload_seal as ps  # noqa: E402

KEY = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8="
TEXT = 'Make an image for my Nena — ñ ✓ "quoted"\n\nsecond paragraph'
# Sealed by the app (browser CompressionStream + WebCrypto) with an all-zero iv: the workflow must open it.
APP_SEALED = "fcenc:v1:AAAAAAAAAAAAAAAA/fF5kOBkT+7AZOR5V3nZUv0Rnv58cSviy8rLV/W6vKYI2qHPDNmQE6Ul5lFn5hg/vKBnAZ7UbrF0oBqAXUVYgOlv54xihx9jf1PB32nroWu+DA=="


class PayloadSealTest(unittest.TestCase):
    def setUp(self):
        os.environ["FC_PAYLOAD_KEY"] = KEY
        ps._KEY_CACHE.clear()
        for name in ("ACTIONS_ID_TOKEN_REQUEST_URL", "ACTIONS_ID_TOKEN_REQUEST_TOKEN", "RELAY_URL"):
            os.environ.pop(name, None)

    def test_opens_what_the_app_sealed(self):
        self.assertEqual(ps.open_sealed(APP_SEALED, KEY), TEXT)

    def test_round_trip_hides_the_text(self):
        sealed = ps.seal(TEXT, KEY)
        self.assertTrue(ps.is_sealed(sealed))
        self.assertNotIn("Nena", sealed)
        self.assertEqual(ps.open_sealed(sealed, KEY), TEXT)

    def test_open_inputs_plain_passes_through(self):
        self.assertEqual(ps.open_inputs("plain task", ""), (False, ["plain task", ""]))

    def test_open_inputs_sealed(self):
        self.assertEqual(ps.open_inputs(APP_SEALED, ""), (True, [TEXT, ""]))

    def test_open_inputs_sealed_without_key_fails_loudly(self):
        del os.environ["FC_PAYLOAD_KEY"]
        with self.assertRaises(RuntimeError):
            ps.open_inputs(APP_SEALED)

    def test_wrong_key_refused(self):
        with self.assertRaises(Exception):
            ps.open_sealed(APP_SEALED, base64.b64encode(bytes(32)).decode())

    def test_seal_file_in_place_and_idempotent(self):
        with tempfile.TemporaryDirectory() as d:
            path = pathlib.Path(d) / "result.txt"
            path.write_text(TEXT, encoding="utf-8")
            ps.seal_file(str(path))
            once = path.read_text(encoding="utf-8")
            ps.seal_file(str(path))
            self.assertEqual(path.read_text(encoding="utf-8"), once)
            self.assertEqual(ps.open_sealed(once, KEY), TEXT)


if __name__ == "__main__":
    unittest.main()
