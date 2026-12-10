"""Slow-runner fallback for FLUX.2 klein (owner-approved 2026-11-30): CPU check, phase timeout,
SDXL-Turbo fallback, and honest labelling in the metadata and inside the PNG."""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import generate_image as g  # noqa: E402

FAST_CPU = "model name\t: Intel(R) Xeon(R) Platinum 8488C\nflags\t\t: fpu sse avx2 avx512f avx512_bf16 amx_bf16\n"
SLOW_CPU = "model name\t: AMD EPYC 7763 64-Core Processor\nflags\t\t: fpu sse avx2\n"


class CpuTests(unittest.TestCase):
    def test_parse_detects_native_bf16(self):
        self.assertEqual(g.parse_cpuinfo(FAST_CPU), {"model": "Intel(R) Xeon(R) Platinum 8488C", "bf16": True, "flags_known": True})

    def test_parse_detects_missing_bf16(self):
        cpu = g.parse_cpuinfo(SLOW_CPU)
        self.assertEqual((cpu["model"], cpu["bf16"]), ("AMD EPYC 7763 64-Core Processor", False))

    def test_precheck_reason_only_when_flags_prove_no_bf16(self):
        self.assertIsNone(g.klein_precheck_reason(g.parse_cpuinfo(FAST_CPU)))
        self.assertIn("no native bfloat16", g.klein_precheck_reason(g.parse_cpuinfo(SLOW_CPU)))
        self.assertIsNone(g.klein_precheck_reason(g.parse_cpuinfo("")))  # unknown: the timeout guards it


class MainFallbackTests(unittest.TestCase):
    def run_main(self, cpu_text, klein_effect):
        from PIL import Image
        drawn = Image.new("RGB", (512, 512), "black")
        env = {"PROMPT": "a lighthouse", "STYLE": "realistic", "WIDTH": "512", "HEIGHT": "512",
               "MODEL": "flux2-klein-4b", "INVOCATION_ID": "sd-test"}
        with tempfile.TemporaryDirectory() as d, mock.patch.dict(os.environ, env, clear=False), \
                mock.patch.object(g, "read_cpu_profile", return_value=g.parse_cpuinfo(cpu_text)), \
                mock.patch.object(g, "_generate_klein_staged", side_effect=klein_effect) as klein, \
                mock.patch.object(g, "_generate_staged", return_value=drawn) as staged, \
                mock.patch.object(sys, "argv", ["generate_image.py"]):
            cwd = os.getcwd()
            os.chdir(d)
            try:
                g.main()
                meta = json.loads(Path("generation_meta.json").read_text())
                text = Path("generation_metadata.txt").read_text()
                png = Image.open("generated_512x512.png")
                png_text = dict(png.text)
            finally:
                os.chdir(cwd)
        return meta, text, png_text, klein, staged

    # Owner directive 2026-12-10: klein only. A runner that cannot run klein fails fast and the app
    # re-dispatches; Stable Diffusion never draws in klein's place.
    def test_slow_cpu_fails_fast_without_drawing_stable_diffusion(self):
        with self.assertRaises(SystemExit) as stop:
            self.run_main(SLOW_CPU, AssertionError("klein must not run"))
        self.assertIn("KLEIN_RUNNER_UNSUITABLE", str(stop.exception))
        self.assertIn("no native bfloat16", str(stop.exception))

    def test_phase_timeout_fails_fast_without_drawing_stable_diffusion(self):
        with mock.patch.object(g, "_generate_staged") as staged:
            with self.assertRaises(SystemExit) as stop:
                self.run_main(FAST_CPU, subprocess.TimeoutExpired(cmd="encode", timeout=g.KLEIN_PHASE_TIMEOUT_S))
        self.assertIn("exceeded", str(stop.exception))
        staged.assert_not_called()

    def test_healthy_runner_keeps_klein_and_says_so(self):
        from PIL import Image
        meta, text, png_text, klein, staged = self.run_main(FAST_CPU, lambda spec, phase_timeout_s=None: Image.new("RGB", (512, 512)))
        staged.assert_not_called()
        self.assertEqual((meta["model"], meta["requested_model"], meta["fallback_reason"]), ("flux2-klein-4b", "flux2-klein-4b", None))
        self.assertEqual(png_text["forgeclaw:model"], "flux2-klein-4b")
        self.assertNotIn("forgeclaw:fallback-reason", png_text)
        self.assertNotIn("Fallback:", text)
        self.assertTrue(meta["cpu_bf16"])


if __name__ == "__main__":
    unittest.main()
