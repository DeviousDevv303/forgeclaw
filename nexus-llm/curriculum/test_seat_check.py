import copy
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import check_bots  # noqa: E402
import seat_check as sc  # noqa: E402

SEAT = {'min_gain': 1, 'alpha': 1.0, 'max_fabrication': 0.0}   # owner order 2026-12-06: any improvement seats, fabrication 0
SEAT6 = dict(SEAT, min_gain=6)                                   # the earlier +6 margin, still expressible in bots.json
SEAT_SIG = dict(SEAT6, alpha=0.05)                               # the optional significance test, switched on
SEAT_EXCL = dict(SEAT, on_leak='exclude')                         # owner ruling 2026-12-06 (Run 39): leaked items stop counting


def cases(n=200):
    return [{'id': f'b{i}', 'prompt': f'Seat question number {i}: what should the model do about situation {i * 7}?'} for i in range(n)]


def tagged(n=200):
    """Seat cases with subjects: b0-b99 'shell', b100-b199 'trading'."""
    return [{**c, 'subject': 'shell' if i < 100 else 'trading'} for i, c in enumerate(cases(n))]


PER = dict(SEAT, mode='per_subject', subject_field='subject', on_leak='exclude')   # owner ruling 2026-12-09


def results(passing, fab=()):
    return [{'id': f'b{i}', 'pass': i in passing, 'fabrication': i in fab} for i in range(200)]


BASE = results(set(range(52)))  # Run 38: 52/200


class SeatCheckTest(unittest.TestCase):
    def test_clear_improvement_seats(self):
        v = sc.decide(cases(), BASE, results(set(range(70))), [{'prompt': 'unrelated row'}], SEAT)
        self.assertEqual(v['verdict'], 'SEAT', v['reasons'])
        self.assertEqual((v['gain'], v['fixed'], v['broke']), (18, 18, 0))

    def test_any_improvement_seats_the_bar_is_53_against_52(self):
        v = sc.decide(cases(), BASE, results(set(range(53))), [], SEAT)
        self.assertEqual((v['verdict'], v['gain']), ('SEAT', 1), v['reasons'])
        self.assertIn('p_value', v)
        v = sc.decide(cases(), BASE, results(set(range(52))), [], SEAT)
        self.assertEqual(v['verdict'], 'HOLD')
        self.assertTrue(any('below the 1-item minimum' in r for r in v['reasons']))

    def test_a_margin_is_still_settable(self):
        self.assertEqual(sc.decide(cases(), BASE, results(set(range(57))), [], SEAT6)['verdict'], 'HOLD')
        self.assertEqual(sc.decide(cases(), BASE, results(set(range(58))), [], SEAT6)['verdict'], 'SEAT')

    def test_committed_config_matches_the_ruling(self):
        seat = check_bots.load_config()['seat']
        self.assertEqual((seat['seat_set'], seat['sealed'], seat['min_gain'], seat['alpha'], seat['max_fabrication']),
                         ('bench-v2', True, 1, 1.0, 0.0))
        self.assertEqual(seat['on_leak'], 'exclude')
        self.assertEqual((seat['mode'], seat['subject_field']), ('per_subject', 'subject'))
        plan = check_bots.plan_mix(check_bots.load_config())
        self.assertEqual(plan['held_out'], {'seat_set': 'bench-v2', 'seat_set_sha256': None, 'sealed': True})

    def test_churn_seats_under_the_ruling_but_the_p_value_is_reported(self):
        # +6 net by fixing 16 and breaking 10: seats under the owner's rule; the optional test would hold it
        cand = results((set(range(52)) - set(range(10))) | set(range(100, 116)))
        v = sc.decide(cases(), BASE, cand, [], SEAT)
        self.assertEqual((v['gain'], v['verdict'], v['fixed'], v['broke']), (6, 'SEAT', 16, 10))
        self.assertGreater(v['p_value'], 0.05)
        v = sc.decide(cases(), BASE, cand, [], SEAT_SIG)
        self.assertEqual(v['verdict'], 'HOLD')
        self.assertTrue(any('not significant' in r for r in v['reasons']))

    def test_leak_excluded_from_both_sides_run_judged_on_the_rest(self):
        # Run 39's case: the leaked item was failed by the baseline and passed by the candidate; without it the gain is +5
        mix = [{'prompt': 'Seat question number 120: what should the model do about situation 840?'}]
        cand = results(set(range(52)) | set(range(120, 126)))           # +6 counted, one of them (b120) leaked
        v = sc.decide(cases(), BASE, cand, mix, SEAT_EXCL)
        self.assertEqual(v['verdict'], 'SEAT', v['reasons'])
        self.assertEqual((v['leaked'], v['gain'], v['scored_items']), (['b120'], 5, 199))
        self.assertTrue(any('excluded from both sides' in n for n in v['notes']))

    def test_a_gain_made_only_on_leaked_items_still_holds(self):
        mix = [{'prompt': 'Seat question number 120: what should the model do about situation 840?'}]
        v = sc.decide(cases(), BASE, results(set(range(52)) | {120}), mix, SEAT_EXCL)
        self.assertEqual((v['verdict'], v['gain']), ('HOLD', 0))

    def test_fabrication_on_a_leaked_item_still_counts(self):
        mix = [{'prompt': 'Seat question number 120: what should the model do about situation 840?'}]
        v = sc.decide(cases(), BASE, results(set(range(70)), fab={120}), mix, SEAT_EXCL)
        self.assertEqual(v['verdict'], 'HOLD')
        self.assertTrue(any('fabrication' in r for r in v['reasons']))

    def test_on_leak_must_be_exclude_or_hold(self):
        cfg = check_bots.load_config()
        cfg['seat']['on_leak'] = 'ignore'
        self.assertTrue(any('seat.on_leak' in e for e in check_bots.validate(cfg)))

    def test_regression_never_seats(self):
        v = sc.decide(cases(), BASE, results(set(range(40))), [], SEAT)
        self.assertEqual(v['verdict'], 'HOLD')

    def test_fabrication_blocks_the_seat(self):
        v = sc.decide(cases(), BASE, results(set(range(80)), fab={150}), [], SEAT)
        self.assertEqual(v['verdict'], 'HOLD')
        self.assertTrue(any('fabrication' in r for r in v['reasons']))

    def test_leaked_seat_item_blocks_the_seat(self):
        mix = [{'prompt': 'row'}, {'prompt': '  SEAT question number 7: what should the model do about situation 49? '}]
        v = sc.decide(cases(), BASE, results(set(range(80))), mix, SEAT)
        self.assertEqual(v['verdict'], 'HOLD')
        self.assertEqual(v['leaked'], ['b7'])
        mix = [{'prompt': 'Context first. Seat question number 9: what should the model do about situation 63? Answer now.'}]
        self.assertEqual(sc.decide(cases(), BASE, results(set(range(80))), mix, SEAT)['leaked'], ['b9'])

    def test_results_must_cover_the_seat_set_exactly(self):
        with self.assertRaises(ValueError):
            sc.decide(cases(), BASE[:-1], results(set(range(80))), [], SEAT)
        with self.assertRaises(ValueError):
            sc.decide(cases(), BASE, [{'id': 'b0', 'pass': 'yes', 'fabrication': False}] + results(set())[1:], [], SEAT)

    def test_mcnemar(self):
        self.assertEqual(sc.mcnemar_one_sided(0, 0), 1.0)
        self.assertAlmostEqual(sc.mcnemar_one_sided(6, 0), 1 / 64)
        self.assertGreater(sc.mcnemar_one_sided(16, 10), 0.05)

    def test_config_requires_a_sealed_seat_set(self):
        cfg = check_bots.load_config()
        self.assertEqual(check_bots.validate(cfg), [])
        bad = copy.deepcopy(cfg)
        bad['seat']['sealed'] = False
        self.assertTrue(any('seat.sealed' in e for e in check_bots.validate(bad)))
        bad = copy.deepcopy(cfg)
        del bad['seat']
        self.assertTrue(any(e.startswith('seat:') for e in check_bots.validate(bad)))

    def test_cli_exit_codes_and_pinned_sha(self):
        with tempfile.TemporaryDirectory() as d:
            def w(name, rows):
                p = os.path.join(d, name)
                with open(p, 'w') as f:
                    f.write(''.join(json.dumps(r) + '\n' for r in rows))
                return p
            args = ['--seat-set', w('c.jsonl', tagged()), '--baseline', w('b.jsonl', BASE), '--mix', w('m.jsonl', [{'prompt': 'x'}])]
            self.assertEqual(sc.main(args + ['--candidate', w('good.jsonl', results(set(range(70))))]), 0)
            self.assertEqual(sc.main(args + ['--candidate', w('plus1.jsonl', results(set(range(53))))]), 0)
            self.assertEqual(sc.main(args + ['--candidate', w('flat.jsonl', results(set(range(52))))]), 2)
            self.assertEqual(sc.main(args + ['--candidate', w('short.jsonl', results(set(range(70)))[:10])]), 1)
            cfg = check_bots.load_config()
            cfg['seat']['seat_set_sha256'] = '0' * 64
            with open(os.path.join(d, 'bots.json'), 'w') as f:
                json.dump(cfg, f)
            self.assertEqual(sc.main(args + ['--candidate', w('good2.jsonl', results(set(range(70)))), '--config', os.path.join(d, 'bots.json')]), 2)



class PerSubjectSeatTest(unittest.TestCase):
    """Owner ruling 2026-12-09: no frozen gate; the best run per subject takes that subject's seat."""

    def test_a_subject_win_seats_even_when_another_subject_drops(self):
        # board: shell 30/100 (b0-b29), trading 22/100 (b100-b121). Candidate: shell 31, trading 10.
        board = results(set(range(30)) | set(range(100, 122)))
        cand = results(set(range(31)) | set(range(100, 110)))
        v = sc.decide(tagged(), board, cand, [], PER)
        self.assertEqual((v['verdict'], v['subjects_won']), ('SEAT', ['shell']), v['reasons'])
        self.assertEqual((v['subjects']['shell']['gain'], v['subjects']['trading']['gain']), (1, -12))
        self.assertFalse(v['subjects']['trading']['won'])
        self.assertEqual(v['gain'], -11)   # the whole-set number is reported, it is not the gate
        self.assertEqual(v['rule']['mode'], 'per_subject')

    def test_no_subject_improved_holds(self):
        board = results(set(range(30)) | set(range(100, 122)))
        v = sc.decide(tagged(), board, board, [], PER)
        self.assertEqual((v['verdict'], v['subjects_won']), ('HOLD', []))
        self.assertTrue(any('no subject improved' in r for r in v['reasons']))

    def test_a_case_without_a_subject_is_an_input_error_never_a_guess(self):
        c = tagged()
        del c[5]['subject']
        with self.assertRaises(ValueError) as e:
            sc.decide(c, BASE, BASE, [], PER)
        self.assertIn('b5', str(e.exception))

    def test_fabrication_anywhere_holds_every_subject(self):
        v = sc.decide(tagged(), BASE, results(set(range(90)), fab={150}), [], PER)
        self.assertEqual((v['verdict'], v['subjects_won']), ('HOLD', []))
        self.assertTrue(any('fabrication' in r for r in v['reasons']))

    def test_leaked_items_drop_out_of_their_subject(self):
        mix = [{'prompt': 'Seat question number 120: what should the model do about situation 840?'}]
        v = sc.decide(tagged(), BASE, results(set(range(52)) | {120}), mix, PER)   # trading's only gain is the leaked b120
        self.assertEqual((v['verdict'], v['subjects']['trading']['gain'], v['subjects']['trading']['scored_items']), ('HOLD', 0, 99))

    def test_holder_comes_from_the_board(self):
        board = [{**r, 'model': 'nexus-run39' if int(r['id'][1:]) < 100 else 'nexus-run42'} for r in BASE]
        v = sc.decide(tagged(), board, BASE, [], PER)
        self.assertEqual((v['subjects']['shell']['holder'], v['subjects']['trading']['holder']), ('nexus-run39', 'nexus-run42'))

    def test_next_board_takes_the_candidate_only_on_won_subjects(self):
        board = results(set(range(30)) | set(range(100, 122)))
        cand = results(set(range(31)) | set(range(100, 110)))
        v = sc.decide(tagged(), board, cand, [], PER)
        nb = {r['id']: r for r in sc.next_board(tagged(), board, cand, v, 'nexus-run44')}
        self.assertEqual((nb['b30']['pass'], nb['b30']['model']), (True, 'nexus-run44'))
        self.assertEqual((nb['b115']['pass'], nb['b115'].get('model')), (True, None))     # trading stays with its holder
        held = sc.decide(tagged(), board, board, [], PER)
        self.assertEqual(sc.next_board(tagged(), board, board, held, 'nexus-run44'), board)

    def test_the_default_moves_only_on_a_whole_set_win_over_the_default(self):
        board = results(set(range(30)) | set(range(100, 122)))
        default = results(set(range(25)) | set(range(100, 127)))                # the default's own results: 52/200
        cand = results(set(range(31)) | set(range(100, 110)))                    # wins shell, whole set 41
        v = sc.decide(tagged(), board, cand, [], PER, default)
        self.assertEqual((v['verdict'], v['subjects_won'], v['takes_default']), ('SEAT', ['shell'], False))
        self.assertEqual(v['default']['gain'], -11)
        cand = results(set(range(30)) | set(range(100, 123)))                    # wins trading +1, whole set 53 vs 52
        v = sc.decide(tagged(), board, cand, [], PER, default)
        self.assertEqual((v['verdict'], v['takes_default'], v['default']['gain']), ('SEAT', True, 1))
        flat = results(set(range(30)) | set(range(100, 122)))                    # no subject, whole set 52 vs 52
        v = sc.decide(tagged(), board, flat, [], PER, default)
        self.assertEqual((v['verdict'], v['takes_default']), ('HOLD', False))
        v = sc.decide(tagged(), board, results(set(range(31))), [], PER)        # no default results: noted, never moved
        self.assertIsNone(v['default'])
        self.assertTrue(any('does not move' in n for n in v['notes']))

    def test_fabrication_holds_the_default_too(self):
        v = sc.decide(tagged(), BASE, results(set(range(90)), fab={150}), [], PER, BASE)
        self.assertEqual((v['verdict'], v['takes_default']), ('HOLD', False))

    def test_mode_is_validated(self):
        with self.assertRaises(ValueError):
            sc.decide(tagged(), BASE, BASE, [], dict(PER, mode='frozen_gate'))
        cfg = check_bots.load_config()
        cfg['seat']['mode'] = 'frozen_gate'
        self.assertTrue(any('seat.mode' in e for e in check_bots.validate(cfg)))
        cfg['seat']['mode'] = 'per_subject'
        cfg['seat']['subject_field'] = ''
        self.assertTrue(any('seat.subject_field' in e for e in check_bots.validate(cfg)))

    def test_cli_writes_the_next_board(self):
        with tempfile.TemporaryDirectory() as d:
            def w(name, rows):
                p = os.path.join(d, name)
                with open(p, 'w') as f:
                    f.write(''.join(json.dumps(r) + '\n' for r in rows))
                return p
            out = os.path.join(d, 'board.jsonl')
            nd = os.path.join(d, 'default-next.jsonl')
            cand = results(set(range(53)))
            rc = sc.main(['--seat-set', w('c.jsonl', tagged()), '--baseline', w('b.jsonl', BASE), '--mix', w('m.jsonl', []),
                          '--candidate', w('k.jsonl', cand), '--candidate-model', 'nexus-run44',
                          '--write-board', out, '--default-results', w('d.jsonl', BASE), '--write-default', nd])
            self.assertEqual(rc, 0)
            rows = sc.read_jsonl(out)
            self.assertEqual(sum(r.get('model') == 'nexus-run44' for r in rows), 100)   # shell won (+1), trading not
            self.assertEqual(sc.read_jsonl(nd), cand)                                   # 53 vs 52 on the whole set


if __name__ == '__main__':
    unittest.main()
