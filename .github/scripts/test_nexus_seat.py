"""nexus_seat.route(): per-subject seats (owner ruling 2026-12-09, amendment 2026-12-10) as the workflows load them."""
import json
import pathlib
import sys
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import nexus_seat  # noqa: E402

ROOT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'nexus-llm' / 'curriculum'))
import seat_publish  # noqa: E402

SEAT = {'model': 'nexus-run39', 'run': 39, 'sha256': 'a' * 64,
        'subjects': {'shell': {'model': 'nexus-run44', 'run': 44, 'sha256': 'b' * 64},
                     'trading': {'model': 'nexus-run39', 'run': 39, 'sha256': 'a' * 64},
                     'kali': {'model': 'nexus-run41', 'run': 41, 'sha256': 'c' * 64}},
        'checkpoints': {'nexus-run44': {'run': 44, 'sha256': 'b' * 64, 'bytes': 1, 'dir': 'checkpoints/nexus-run44'}}}


class RouteTest(unittest.TestCase):
    def test_subject_holder_loads_its_stored_parts(self):
        r = nexus_seat.route('shell', SEAT)
        self.assertEqual((r['model'], r['sha256'], r['route']), ('nexus-run44', 'b' * 64, 'subject'))
        self.assertEqual(r['parts_dir'], nexus_seat.RUNTIME_DIR / 'checkpoints/nexus-run44')

    def test_default_answers_no_subject_unheld_subject_and_its_own(self):
        for subject, why in ((None, 'no subject given'), ('coding', "no seat holder for 'coding'"), ('trading', 'trading: held by the default')):
            r = nexus_seat.route(subject, SEAT)
            self.assertEqual((r['model'], r['parts_dir'], r['why']), ('nexus-run39', nexus_seat.RUNTIME_DIR, why))

    def test_holder_without_parts_fails_loud(self):
        with self.assertRaises(ValueError):
            nexus_seat.route('kali', SEAT)

    def test_matches_the_publisher_router(self):
        for subject in (None, 'shell', 'trading', 'coding'):
            a, b = nexus_seat.route(subject, SEAT), seat_publish.route(SEAT, subject)
            self.assertEqual((a['model'], a['sha256'], a['route'], a['why']), (b['model'], b['sha256'], b['route'], b['why']))

    def test_committed_manifest_routes_every_subject(self):
        seat = json.loads((nexus_seat.RUNTIME_DIR / 'seat.json').read_text())
        self.assertEqual(nexus_seat.route(None, seat)['model'], seat['model'])
        for subject in seat.get('subjects') or {}:
            self.assertTrue(nexus_seat.route(subject, seat)['parts_dir'].is_dir())


if __name__ == '__main__':
    unittest.main()
