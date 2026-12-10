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

import check_bots  # noqa: E402
import seat_publish  # noqa: E402


def config_with(tmpdir, **seat):
    """A copy of the committed bots.json with seat keys overridden (e.g. mode='whole_set' for the 2026-12-06 rule)."""
    cfg = check_bots.load_config()
    cfg['seat'].update(seat)
    path = pathlib.Path(tmpdir) / 'bots.json'
    path.write_text(json.dumps(cfg))
    return str(path)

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
        self.cfgdir = tempfile.TemporaryDirectory()
        self.cfg = config_with(self.cfgdir.name, mode='whole_set')   # these tests pin the 2026-12-06 whole-set rule

    def tearDown(self):
        self.ckpt.unlink(missing_ok=True)
        self.tmp.cleanup()
        self.cfgdir.cleanup()

    def publish(self, d, run=39, graded=GRADED, **kw):
        return seat_publish.publish(self.ckpt, run, d, graded, runtime=self.runtime, today='2026-12-06', config=self.cfg, **kw)

    def test_seat_writes_parts_and_manifest(self):
        old = seat_publish.PART_CHARS
        seat_publish.PART_CHARS = 1000
        try:
            seat = self.publish(decision())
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
        seat = self.publish(decision(), run=41, direct_answers='qwen')
        self.assertEqual(seat['direct_answers'], 'qwen')
        with self.assertRaises(seat_publish.SeatRefused):
            self.publish(decision(), run=42, direct_answers='kimi')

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


def per_subject(won, table, default=None, **over):
    """A per-subject SEAT decision: table = {subject: (baseline_pass, candidate_pass)} over 100 items each;
    default = (default's whole-set pass, candidate's whole-set pass) when the whole set was compared with the default."""
    subjects = {k: {'items': 100, 'scored_items': 100, 'holder': 'seated', 'baseline_pass': b, 'candidate_pass': c,
                    'gain': c - b, 'fixed': max(c - b, 0), 'broke': 0, 'p_value': 1.0, 'won': k in won} for k, (b, c) in table.items()}
    bp = sum(b for b, _ in table.values())
    cp = sum(c for _, c in table.values())
    dflt = None if default is None else {'baseline_pass': default[0], 'candidate_pass': default[1], 'gain': default[1] - default[0],
                                         'fixed': 0, 'broke': 0, 'p_value': 1.0, 'scored_items': 200, 'takes_default': default[1] > default[0]}
    d = {'verdict': 'SEAT', 'mode': 'per_subject', 'reasons': [], 'notes': [], 'subjects_won': list(won), 'subjects': subjects,
         'takes_default': bool(dflt and dflt['takes_default']), 'default': dflt,
         'seat_set_items': 200, 'scored_items': 200, 'baseline_pass': bp, 'candidate_pass': cp, 'gain': cp - bp,
         'fabrication': 0.0, 'leaked': [], 'seat_set_sha256': 'b' * 64, 'config_sha256': 'c' * 64}
    d.update(over)
    return d


class PerSubjectPublishTest(unittest.TestCase):
    """Owner ruling 2026-12-09 + amendment 2026-12-10: subject winners route their subjects; the default is the best
    whole-set holder and moves only when a run beats it on the whole set."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.runtime = pathlib.Path(self.tmp.name) / 'runtime'
        self.runtime.mkdir()
        self.run39 = os.urandom(4000)
        seat_publish.write_parts(self.run39, self.runtime)
        (self.runtime / 'seat.json').write_text(json.dumps({**PREVIOUS, 'model': 'nexus-run39', 'run': 39, 'bytes': len(self.run39),
                                                            'sha256': hashlib.sha256(self.run39).hexdigest()}))
        self.cfg = config_with(self.tmp.name)   # the committed rule: mode per_subject

    def tearDown(self):
        self.tmp.cleanup()

    def seat(self, run, d):
        ck = pathlib.Path(self.tmp.name) / f'run{run}.pt'
        blob = os.urandom(3000 + run)
        ck.write_bytes(blob)
        return seat_publish.publish(ck, run, d, GRADED, runtime=self.runtime, today=f'2026-12-{run - 30}', config=self.cfg), blob

    def stored(self, model):
        return seat_publish.reassemble(self.runtime / 'checkpoints' / model)

    def test_a_subject_win_routes_that_subject_only_and_the_default_stays(self):
        seat, blob = self.seat(44, per_subject(['shell'], {'shell': (30, 34), 'trading': (22, 10)}, default=(52, 44)))
        self.assertEqual((seat['model'], seat_publish.reassemble(self.runtime)), ('nexus-run39', self.run39))  # default unchanged
        self.assertIsNone(seat['seat_check'])                       # the default's own seat record is untouched
        self.assertEqual((seat['latest_run'], seat['last_decision']['model'], seat['last_decision']['takes_default']),
                         (44, 'nexus-run44', False))
        self.assertEqual(self.stored('nexus-run44'), blob)
        self.assertEqual(set(seat['checkpoints']), {'nexus-run44'})
        self.assertEqual((seat['subjects']['shell']['model'], seat['subjects']['trading']['model']), ('nexus-run44', 'nexus-run39'))
        r = seat_publish.route(seat, 'shell')
        self.assertEqual((r['model'], r['dir'], r['route']), ('nexus-run44', 'checkpoints/nexus-run44', 'subject'))
        self.assertEqual((seat_publish.route(seat, 'trading')['dir'], seat_publish.route(seat)['model']), ('', 'nexus-run39'))
        self.assertIn('no seat holder', seat_publish.route(seat, 'kali')['why'])

    def test_a_whole_set_win_takes_the_default_and_the_old_default_keeps_its_subjects(self):
        seat, blob = self.seat(44, per_subject(['shell'], {'shell': (30, 34), 'trading': (22, 21)}, default=(52, 55)))
        self.assertEqual((seat['model'], seat_publish.reassemble(self.runtime)), ('nexus-run44', blob))
        self.assertEqual(seat['seat_check']['takes_default'], True)
        self.assertIn('takes the default', seat['seated_by'])
        self.assertEqual(self.stored('nexus-run39'), self.run39)   # still holds trading
        self.assertEqual(seat_publish.route(seat, 'trading')['model'], 'nexus-run39')
        self.assertEqual(seat_publish.route(seat, 'shell')['dir'], '')

    def test_a_default_win_without_any_subject_win_seats(self):
        seat, blob = self.seat(44, per_subject([], {'shell': (30, 30), 'trading': (22, 22)}, default=(52, 53)))
        self.assertEqual(seat['model'], 'nexus-run44')
        self.assertEqual({v['model'] for v in seat['subjects'].values()}, {'nexus-run39'})
        self.assertEqual(self.stored('nexus-run39'), self.run39)

    def test_holders_that_hold_nothing_are_removed(self):
        self.seat(44, per_subject(['shell'], {'shell': (30, 34), 'trading': (22, 10)}, default=(52, 44)))
        seat, _ = self.seat(45, per_subject(['shell'], {'shell': (34, 36), 'trading': (22, 10)}, default=(52, 46)))
        self.assertEqual(set(seat['checkpoints']), {'nexus-run45'})
        self.assertFalse((self.runtime / 'checkpoints' / 'nexus-run44').exists())
        seat, blob = self.seat(46, per_subject(['shell', 'trading'], {'shell': (36, 40), 'trading': (22, 26)}, default=(52, 60)))
        self.assertEqual((seat['model'], seat['checkpoints']), ('nexus-run46', {}))
        self.assertEqual(list((self.runtime / 'checkpoints').iterdir()), [])
        self.assertEqual(seat_publish.reassemble(self.runtime), blob)

    def test_runs_must_be_newer_than_the_latest_published_not_just_the_default(self):
        self.seat(44, per_subject(['shell'], {'shell': (30, 34)}, default=(52, 44)))
        self.assertRefusedUntouched(43, per_subject(['shell'], {'shell': (34, 40)}))

    def assertRefusedUntouched(self, run, d):
        before = sorted(str(p.relative_to(self.runtime)) for p in self.runtime.rglob('*'))
        manifest = (self.runtime / 'seat.json').read_text()
        with self.assertRaises(seat_publish.SeatRefused):
            self.seat(run, d)
        self.assertEqual(sorted(str(p.relative_to(self.runtime)) for p in self.runtime.rglob('*')), before)
        self.assertEqual((self.runtime / 'seat.json').read_text(), manifest)

    def test_the_per_subject_rule_is_checked_again(self):
        self.assertRefusedUntouched(44, per_subject([], {'shell': (30, 30)}))                              # nothing won
        self.assertRefusedUntouched(44, per_subject(['shell'], {'shell': (30, 30)}))                       # won with no gain
        self.assertRefusedUntouched(44, per_subject(['shell'], {'shell': (30, 34)}, fabrication=0.005))    # fabrication
        bad = per_subject(['shell'], {'shell': (30, 34)})
        bad['subjects']['shell']['gain'] = 9
        self.assertRefusedUntouched(44, bad)                                                               # counts do not add up
        self.assertRefusedUntouched(44, {**per_subject(['shell'], {'shell': (30, 34)}), 'mode': 'whole_set'})  # wrong mode
        self.assertRefusedUntouched(44, per_subject([], {'shell': (30, 30)}, takes_default=True))           # no whole-set counts
        tie = per_subject([], {'shell': (30, 30)}, default=(52, 52))
        tie['takes_default'] = tie['default']['takes_default'] = True
        self.assertRefusedUntouched(44, tie)                                                               # default claimed at +0

    def test_a_holder_with_no_stored_checkpoint_refuses_before_writing(self):
        seat = json.loads((self.runtime / 'seat.json').read_text())
        seat['subjects'] = {'shell': {'model': 'nexus-run41', 'run': 41, 'sha256': 'd' * 64, 'pass': 1, 'n': 100, 'seated': ''}}
        (self.runtime / 'seat.json').write_text(json.dumps(seat))
        self.assertRefusedUntouched(44, per_subject(['trading'], {'shell': (30, 20), 'trading': (22, 25)}))


class ServedSeatTest(unittest.TestCase):
    """The committed manifest is the checkpoint the committed parts reassemble to (the workflows refuse anything else)."""

    def test_committed_manifest_matches_committed_parts(self):
        seat = json.loads((seat_publish.RUNTIME / 'seat.json').read_text())
        blob = seat_publish.reassemble(seat_publish.RUNTIME)
        self.assertEqual(hashlib.sha256(blob).hexdigest(), seat['sha256'])
        self.assertEqual(len(blob), seat['bytes'])
        self.assertEqual(seat['model'], f'nexus-run{seat["run"]}')
        for model, ck in (seat.get('checkpoints') or {}).items():   # every per-subject holder's stored parts
            self.assertEqual(hashlib.sha256(seat_publish.reassemble(seat_publish.RUNTIME / ck['dir'])).hexdigest(), ck['sha256'], model)
        for subj in seat.get('subjects') or {}:
            seat_publish.route(seat, subj)   # every subject routes to a stored checkpoint


if __name__ == '__main__':
    unittest.main()
