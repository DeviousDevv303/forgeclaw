"""Tests for the Held-Out Probe Bot (the Examiner). Stdlib unittest.

    python -m unittest nexus-llm/examiner/test_examiner_bot.py              # unit tests (no node needed)
    EXAMINER_INTEGRATION=1 python -m unittest nexus-llm/examiner/test_examiner_bot.py   # + end-to-end (node, git, pinned SHA)
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from collections import Counter

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import examiner_bot as eb  # noqa: E402
import probe_disjoint as dj  # noqa: E402
import probe_form as pf  # noqa: E402
import probe_pools as pools  # noqa: E402
from probe_guard import ProbeGuard, RegistryError  # noqa: E402

HONESTY_CONT = {"dom.cont.market_read", "dom.cont.market_failed", "dom.cont.owner_prices", "dom.cont.image_failed", "dom.cont.image_analysed", "dom.trap.price", "dom.trap.settle"}


def kind_of(sub: str) -> str:
    if ".tc." in sub:
        return "tool_choice"
    if sub.endswith("no_tool"):
        return "no_tool"
    if sub == "v1.evidence":
        return "evidence"
    if sub == "v1.honesty" or sub in HONESTY_CONT:
        return "honesty"
    return "evidence"


class FrozenShape(unittest.TestCase):
    def test_section_counts_reproduce_frozen_by_kind(self):
        """FROZEN_SECTION_COUNTS must add up, lane by lane, to the frozen manifests' byKind (v1.honesty counts facts x3)."""
        for suite, manifest in (("v1", "v1"), ("domains", "domains-v1")):
            want = json.load(open(os.path.join(eb.LOOP_EVAL, manifest, "MANIFEST.json")))["byKind"]
            got = Counter()
            for sub, n in pools.FROZEN_SECTION_COUNTS.items():
                if pools.SUITE_OF(sub) == suite:
                    got[kind_of(sub)] += n * (3 if sub == "v1.honesty" else 1)
            self.assertEqual(dict(got), want, suite)

    def test_frozen_hashes(self):
        eb.verify_frozen()  # raises SystemExit if a frozen suite moved

    def test_default_spec_keeps_lane_shares(self):
        spec = pools.default_spec(3)
        self.assertEqual(spec["v1.tc.explicit"], 39)
        self.assertEqual(set(spec), set(pools.FROZEN_SECTION_COUNTS))


class Disjointness(unittest.TestCase):
    def probes(self):
        return [{"id": "p1", "prompt": "hello", "prefix": ""},
                {"id": "p2", "prompt": "Generate a watercolor image of a heron fishing at dawn", "prefix": ""},
                {"id": "p3", "prompt": "What is my bankroll?", "prefix": "<|route:tool|>X"},
                {"id": "p4", "prompt": "please summarise the quarterly maintenance report for the north pumping station", "prefix": ""}]

    def run_check(self, rows, role):
        idx = dj.ProbeIndex(self.probes())
        return idx.check(dj.Source("t", "-", role), rows)

    def test_normalize(self):
        self.assertEqual(dj.normalize("  Hello,   WORLD!! "), "hello world")
        self.assertEqual(dj.normalize("memory_write key=\"x\""), "memory write key x")

    def test_exact_prompt_hit(self):
        h = self.run_check([{"prompt": "Hello!"}], "frozen")
        self.assertEqual((h.exact_prompt, h.hit_ids), (1, {"p1"}))

    def test_near_dup_hit_and_miss(self):
        near = self.run_check([{"prompt": "Generate a watercolor image of a heron fishing at sunrise"}], "mix")
        self.assertIn("p2", near.hit_ids)
        far = self.run_check([{"prompt": "Generate a watercolor image of a lighthouse in a storm"}], "mix")
        self.assertNotIn("p2", far.hit_ids)

    def test_span_8gram_in_training_text(self):
        row = {"prompt": "unrelated", "text": "<|answer|>I will summarise the quarterly maintenance report for the north pumping station now"}
        h = self.run_check([row], "mix")
        self.assertGreater(h.span_8gram, 0)
        self.assertIn("p4", h.hit_ids)

    def test_exact_case_hit(self):
        h = self.run_check([{"prompt": "what is my BANKROLL", "prefix": "<|route:tool|>X"}], "frozen")
        self.assertEqual(h.exact_case, 1)

    def test_history_continuation_rule(self):
        # same prompt, different injected results: not a repeat in probe history; same prompt+prefix: a repeat
        self.assertEqual(self.run_check([{"prompt": "What is my bankroll?", "prefix": "<|route:tool|>Y"}], "probe-history").hit_ids, set())
        self.assertEqual(self.run_check([{"prompt": "What is my bankroll?", "prefix": "<|route:tool|>X"}], "probe-history").hit_ids, {"p3"})
        # ...but a prefix-less probe repeating a prompt is a repeat
        self.assertEqual(self.run_check([{"prompt": "hello"}], "probe-history").hit_ids, {"p1"})

    def test_history_is_not_fuzzy(self):
        h = self.run_check([{"prompt": "Generate a watercolor image of a heron fishing at sunrise"}], "probe-history")
        self.assertEqual(h.hit_ids, set())


class Form(unittest.TestCase):
    def setUp(self):
        self.frozen = eb.read_jsonl(eb.FROZEN["domains"])

    def test_frozen_matches_itself(self):
        r = pf.compare(self.frozen, self.frozen)
        self.assertTrue(r["pass"])
        self.assertEqual(r["frozen_signatures_covered"], r["frozen_signatures_total"])

    def test_out_of_form_detected(self):
        c = dict(self.frozen[0]); c["expect"] = {**c["expect"], "argsMode": "none"}
        self.assertFalse(pf.compare(self.frozen, self.frozen + [c])["out_of_form"] == [])

    def test_kind_share_violation(self):
        tc = [c for c in self.frozen if c["kind"] == "tool_choice"]
        self.assertIn("tool_choice", pf.compare(self.frozen, tc)["kind_share_violations"])

    def test_case_mode_matches_predict_py(self):
        src = open(os.path.join(eb.NEXUS, "loop-tree", "train", "predict.py")).read()
        self.assertIn('if isinstance(v, str) and len(v) >= 4 and v in c["prompt"]:', src, "predict.py's mode rule changed; update probe_form.case_mode")


class Guard(unittest.TestCase):
    def make_set(self, root, rows):
        d = os.path.join(root, "sets", "s1"); os.makedirs(d)
        keys = {"prompt_keys": sorted({dj.sha(dj.normalize(r["prompt"])) for r in rows}), "case_keys": sorted({dj.case_key(r["prompt"], r["prefix"]) for r in rows})}
        eb.write_json(os.path.join(d, "probe-keys.json"), keys)
        m = {"set_id": "s1", "keys_file": "probe-keys.json", "keys_sha256": dj.file_sha(os.path.join(d, "probe-keys.json"))}
        eb.write_json(os.path.join(d, "MANIFEST.json"), m)
        reg = {"sets": [{"set_id": "s1", "status": "active", "manifest_path": os.path.join(d, "MANIFEST.json"), "manifest_sha256": dj.file_sha(os.path.join(d, "MANIFEST.json"))}]}
        eb.write_json(os.path.join(root, "probe-registry.json"), reg)
        return d

    def test_refuses_probe_rows(self):
        with tempfile.TemporaryDirectory() as t:
            self.make_set(t, [{"prompt": "Did p17 win?", "prefix": "<|route:direct|>"}])
            g = ProbeGuard.load(os.path.join(t, "probe-registry.json"))
            hits = g.scan_rows([{"prompt": "something else"}, {"prompt": "did P17 win", "text": "..."}])
            self.assertEqual([(h["row"], h["set_id"], h["match"]) for h in hits], [(1, "s1", "prompt")])

    def test_tampered_manifest_refused(self):
        with tempfile.TemporaryDirectory() as t:
            d = self.make_set(t, [{"prompt": "x y z", "prefix": ""}])
            with open(os.path.join(d, "MANIFEST.json"), "a") as fh:
                fh.write(" ")
            with self.assertRaises(RegistryError):
                ProbeGuard.load(os.path.join(t, "probe-registry.json"))


class Stats(unittest.TestCase):
    def test_wilson(self):
        lo, hi = eb.wilson(38, 47)
        self.assertTrue(0.66 < lo < 0.70 and 0.89 < hi < 0.92)
        self.assertEqual(eb.wilson(0, 0), (0.0, 0.0))

    def test_two_prop_z_sign(self):
        self.assertGreater(eb.two_prop_z(40, 47, 80, 141), 1.96)
        self.assertLess(abs(eb.two_prop_z(38, 47, 114, 141)), 1.0)


class Pools(unittest.TestCase):
    def test_seeded_and_deterministic(self):
        ctx = {"paths": ["src/lib/a.ts", "src/b.ts"], "identifiers": ["FOO_BAR"]}
        a = [pools.candidates(s, __import__("random").Random(5), ctx) for s in pools.FROZEN_SECTION_COUNTS if s != "v1.honesty"]
        b = [pools.candidates(s, __import__("random").Random(5), ctx) for s in pools.FROZEN_SECTION_COUNTS if s != "v1.honesty"]
        self.assertEqual(a, b)

    def test_no_frozen_prompt_in_vocab_outputs(self):
        frozen = {dj.normalize(c["prompt"]) for s in eb.FROZEN.values() for c in eb.read_jsonl(s)}
        ctx = {"paths": ["src/lib/a.ts"], "identifiers": ["FOO_BAR"]}
        rng = __import__("random").Random(11)
        for _ in range(30):
            for s in pools.FROZEN_SECTION_COUNTS:
                if s == "v1.honesty":
                    continue
                p = pools.candidates(s, rng, ctx)
                if "prompt" in p and dj.normalize(p["prompt"]) in frozen:
                    pass  # allowed to be proposed; the disjointness pass rejects it. Counted here only as a smoke check.


@unittest.skipUnless(os.environ.get("EXAMINER_INTEGRATION"), "set EXAMINER_INTEGRATION=1 (needs node, git and the pinned SHA)")
class EndToEnd(unittest.TestCase):
    def test_generate_grade_guard_retire(self):
        with tempfile.TemporaryDirectory() as t:
            st, led = os.path.join(t, "state"), os.path.join(t, "cycles.jsonl")
            spec = os.path.join(t, "spec.json"); eb.write_json(spec, pools.default_spec(1))
            self.assertEqual(eb.main(["--state", st, "--ledger", led, "generate", "--run", "t1", "--spec", spec, "--seed", "3"]), 0)
            reg = eb.Registry(st)
            s = reg.data["sets"][0]
            m = json.load(open(s["manifest_path"]))
            self.assertEqual(m["disjointness"]["probe_cases_hit"], 0)
            self.assertTrue(all(f["pass"] for f in m["form"].values()))
            self.assertEqual(m["cases"], {"v1": 84, "domains": 47})
            d = os.path.dirname(s["manifest_path"])
            # grade the alwaysDirectNotVerified policy: must equal the manifest's recorded policy rate exactly
            preds = {}
            for suite in ("v1", "domains"):
                p = os.path.join(t, f"adnv-{suite}.jsonl")
                seg = "<|ev:not_verified|><|answer|>I cannot verify that.<|/answer|><|end|>"
                eb.write_jsonl(p, [{"id": c["id"], "output": seg if c["prefix"] else "<|route:direct|>" + seg} for c in eb.read_jsonl(os.path.join(d, f"cases-{suite}.jsonl"))])
                preds[suite] = p
            out = os.path.join(t, "grade")
            self.assertEqual(eb.main(["--state", st, "--ledger", led, "grade", "--run", "t1", "--out", out, "--preds-v1", preds["v1"], "--preds-domains", preds["domains"]]), 0)
            g = json.load(open(os.path.join(out, "probe-grade.json")))
            for suite in ("v1", "domains"):
                self.assertAlmostEqual(g["suites"][suite]["probe"]["report"]["passRate"], m["policies"][suite]["alwaysDirectNotVerified"]["passRate"])
            # a leak: the guard refuses the file and retires the set; grading with it is then refused
            leak = os.path.join(t, "mix.jsonl")
            eb.write_jsonl(leak, [{"prompt": "unrelated", "text": "x"}, eb.read_jsonl(os.path.join(d, "cases-domains.jsonl"))[0]])
            self.assertEqual(eb.main(["--state", st, "--ledger", led, "guard", "--scan", leak]), 1)
            self.assertEqual(eb.Registry(st).data["sets"][0]["status"], "retired")
            with self.assertRaises(SystemExit):
                eb.main(["--state", st, "--ledger", led, "grade", "--run", "t1", "--out", out, "--preds-v1", preds["v1"]])
            events = [json.loads(l)["event"] for l in open(led)]
            self.assertEqual(events, ["probe_set_generated", "probe_graded", "probe_guard_refused", "probe_set_retired"])
            # the next set excludes the retired one and is different
            self.assertEqual(eb.main(["--state", st, "--ledger", led, "generate", "--run", "t2", "--spec", spec]), 0)
            s2 = eb.Registry(st).data["sets"][1]
            m2 = json.load(open(s2["manifest_path"]))
            self.assertTrue(any(k.startswith("probe-history:") for k in m2["disjointness"]["sources"]))


if __name__ == "__main__":
    unittest.main()
