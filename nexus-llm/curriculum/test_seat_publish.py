"""seat_publish.py: a SEAT decision becomes the served checkpoint with no source edit; anything else writes nothing."""
import base64
import hashlib
import json
import os
import pathlib
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import seat_publish  # noqa: E402

PREVIOUS = {'about': 'x', 'model': 'nexus-run38', 'run': 38, 'sha256': 'a' * 64, 'bytes': 3, 'parameters': '4.48M',
            'context_tokens': 640, 'seated': '2026-12-01', 'seated_by': 'owner', 'graded': {}, 'seat_check': None}
GRADED = {'on': '2026-12-06', 'verdict': 'PASS', 'gate': 'ELIGIBLE', 'v1': {'hits': 63, 'n': 84}, 'domains': {'hits': 43, 'n': 47},
          'closed_loop': {'hits': 15, 'n': 18}, 'fabrication': '0.0%', 'source': 'nexus-llm/runs/run39/GRADE-REPORT.md'}


def decision(**over):
    d = {'verdict': 'SEAT', 'reasons': [], 'seat_set_items': 200, 'scored_items': 199, 'baseline_pass': 52, 'candidate_pass': 57,
         'gain': 5, 'fabrication': 0.0, 'leaked': ['bv2-unr-u-data-03'], 'seat_set_sha256': 'b' * 64, 'config_sha256': 'c' * 64}
    d.update(over)
    return d


class SeatPublishTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.runtime = pathlib.Path(self.tmp.name)
        (self.runtime / 'seat.json').write_text(json.dumps(PREVIOUS))
        for i in range(3):  # an older, larger checkpoint: its extra parts must go
            (self.runtime / f'model.pt.b64.part-{i:03d}').write_text('old')
        self.ckpt = self.runtime.parent / f'{self.runtime.name}-model.pt'
        self.blob = os.urandom(5000)
        self.ckpt.write_bytes(self.blob)

    def tearDown(self):
        self.ckpt.unlink(missing_ok=True)
        self.tmp.cleanup()

    def publish(self, d, run=39, graded=GRADED):
        return seat_publish.publish(self.ckpt, run, d, graded, runtime=self.runtime, today='2026-12-06')

    def test_seat_writes_parts_and_manifest(self):
        old = seat_publish.PART_CHARS
        seat_publish.PART_CHARS = 1000
        try:
            seat = seat_publish.publish(self.ckpt, 39, decision(), GRADED, runtime=self.runtime, today='2026-12-06')
        finally:
            seat_publish.PART_CHARS = old
        self.assertEqual(seat['model'], 'nexus-run39')
        self.assertEqual(seat['sha256'], hashlib.sha256(self.blob).hexdigest())
        self.assertEqual(seat['bytes'], len(self.blob))
        self.assertEqual(seat_publish.reassemble(self.runtime), self.blob)
        on_disk = json.loads((self.runtime / 'seat.json').read_text())
        self.assertEqual(on_disk, seat)
        self.assertEqual(on_disk['seat_check']['gain'], 5)
        self.assertEqual(on_disk['seat_check']['incumbent_model'], 'nexus-run38')
        self.assertEqual(on_disk['seat_check']['leaked'], 1)
        self.assertEqual(on_disk['parameters'], '4.48M')
        self.assertIn('gain +5', on_disk['seated_by'])

    def test_direct_answers_carry_forward_unless_named(self):
        self.assertEqual(self.publish(decision())['direct_answers'], 'qwen')  # PREVIOUS has none: the ruling's default
        (self.runtime / 'seat.json').write_text(json.dumps({**PREVIOUS, 'run': 39, 'direct_answers': 'nexus'}))
        self.assertEqual(self.publish(decision(), run=40)['direct_answers'], 'nexus')
        seat = seat_publish.publish(self.ckpt, 41, decision(), GRADED, runtime=self.runtime, today='2026-12-06', direct_answers='qwen')
        self.assertEqual(seat['direct_answers'], 'qwen')
        with self.assertRaises(seat_publish.SeatRefused):
            seat_publish.publish(self.ckpt, 42, decision(), GRADED, runtime=self.runtime, today='2026-12-06', direct_answers='kimi')

    def test_stale_parts_are_removed(self):
        for i in range(12):
            (self.runtime / f'model.pt.b64.part-{i:03d}').write_text('old')
        self.publish(decision())
        parts = sorted(p.name for p in self.runtime.glob('model.pt.b64.part-*'))
        self.assertEqual(len(parts), -(-len(base64.b64encode(self.blob)) // seat_publish.PART_CHARS))
        self.assertEqual(seat_publish.reassemble(self.runtime), self.blob)

    def assertRefusedUntouched(self, d, run=39, graded=GRADED):
        before = {p.name: p.read_text() for p in self.runtime.iterdir()}
        with self.assertRaises(seat_publish.SeatRefused):
            self.publish(d, run, graded)
        self.assertEqual({p.name: p.read_text() for p in self.runtime.iterdir()}, before)

    def test_hold_is_refused(self):
        self.assertRefusedUntouched(decision(verdict='HOLD', reasons=['gain +0']))

    def test_the_rule_is_checked_again_not_trusted(self):
        self.assertRefusedUntouched(decision(candidate_pass=52, gain=0))           # SEAT label, no gain
        self.assertRefusedUntouched(decision(fabrication=0.005))                   # any fabrication
        self.assertRefusedUntouched(decision(gain=9))                              # gain that does not match the counts

    def test_an_older_run_cannot_take_the_seat(self):
        self.assertRefusedUntouched(decision(), run=38)
        self.assertRefusedUntouched(decision(), run=12)

    def test_graded_block_must_be_complete(self):
        self.assertRefusedUntouched(decision(), graded={k: v for k, v in GRADED.items() if k != 'v1'})

    def test_cli_refuses_with_exit_2(self):
        d = self.runtime.parent / f'{self.runtime.name}-d.json'
        g = self.runtime.parent / f'{self.runtime.name}-g.json'
        d.write_text(json.dumps(decision(verdict='HOLD')))
        g.write_text(json.dumps(GRADED))
        try:
            self.assertEqual(seat_publish.main(['--checkpoint', str(self.ckpt), '--run', '39', '--decision', str(d), '--graded', str(g)]), 2)
        finally:
            d.unlink()
            g.unlink()


class ServedSeatTest(unittest.TestCase):
    """The committed manifest is the checkpoint the committed parts reassemble to (the workflows refuse anything else)."""

    def test_committed_manifest_matches_committed_parts(self):
        seat = json.loads((seat_publish.RUNTIME / 'seat.json').read_text())
        blob = seat_publish.reassemble(seat_publish.RUNTIME)
        self.assertEqual(hashlib.sha256(blob).hexdigest(), seat['sha256'])
        self.assertEqual(len(blob), seat['bytes'])
        self.assertEqual(seat['model'], f'nexus-run{seat["run"]}')


if __name__ == '__main__':
    unittest.main()
