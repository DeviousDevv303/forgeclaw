import copy
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import check_bots as cb  # noqa: E402


class CheckBotsTest(unittest.TestCase):
    def setUp(self):
        self.cfg = cb.load_config()

    def errs(self, cfg):
        return cb.validate(cfg)

    def test_committed_config_is_valid(self):
        self.assertEqual(self.errs(self.cfg), [])

    def test_contexts_read_from_trainer(self):
        ctx = cb.preset_contexts()
        self.assertEqual(ctx['small-copy-ind'], 640)
        self.assertEqual(ctx['nexus-30m'], 640)  # the bigger preset buys capacity only, not context
        self.assertEqual(ctx['small-copy-ind-2k'], 2048)

    def test_guard_off_is_allowed_and_labelled(self):
        cfg = copy.deepcopy(self.cfg)
        cfg['exam_guard']['enabled'] = False
        self.assertEqual(self.errs(cfg), [])
        self.assertTrue(cb.plan_mix(cfg)['trained_on_exam'])
        cfg['exam_guard']['enabled'] = True
        self.assertFalse(cb.plan_mix(cfg)['trained_on_exam'])

    def test_guard_must_be_boolean(self):
        cfg = copy.deepcopy(self.cfg)
        cfg['exam_guard']['enabled'] = 'off'
        self.assertTrue(any('exam_guard.enabled' in e for e in self.errs(cfg)))

    def test_missing_exam_file_rejected(self):
        cfg = copy.deepcopy(self.cfg)
        cfg['exam_guard']['frozen_exams'].append('loop-tree/eval/nope.jsonl')
        self.assertTrue(any('nope.jsonl' in e for e in self.errs(cfg)))

    def test_long_max_tokens_is_not_a_rejection(self):
        cfg = copy.deepcopy(self.cfg)
        cfg['bots']['coding']['max_tokens'] = 933
        self.assertEqual(self.errs(cfg), [])
        notes = cb.warnings(cfg)
        self.assertTrue(any('bots.coding' in n and 'split into pieces' in n for n in notes))

    def test_weights_must_sum_to_one(self):
        cfg = copy.deepcopy(self.cfg)
        cfg['bots']['shell']['mix_weight'] = 0.3
        self.assertTrue(any('add up to 1.0' in e for e in self.errs(cfg)))

    def test_disabled_bot_weight_ignored(self):
        cfg = copy.deepcopy(self.cfg)
        cfg['bots']['image_advisor']['enabled'] = False
        cfg['bots']['context']['mix_weight'] += cfg['bots']['image_advisor']['mix_weight']
        self.assertEqual(self.errs(cfg), [])
        self.assertNotIn('image_advisor', cb.plan_mix(cfg)['weights'])

    def test_typo_key_rejected(self):
        cfg = copy.deepcopy(self.cfg)
        cfg['bots']['shell']['mix_wieght'] = 0.2
        self.assertTrue(any('unknown keys' in e for e in self.errs(cfg)))

    def test_unknown_preset_rejected(self):
        cfg = copy.deepcopy(self.cfg)
        cfg['trainer']['preset'] = 'huge'
        self.assertTrue(any('trainer.preset' in e for e in self.errs(cfg)))

    def budget(self, n=60000):
        cfg = copy.deepcopy(self.cfg)
        cfg['trainer']['total_rows'] = n
        return cfg

    def test_default_is_full_pool_no_row_cap(self):
        self.assertIsNone(self.cfg['trainer']['total_rows'])
        plan = cb.plan_mix(self.cfg, ['coding'])
        self.assertEqual(plan['mode'], 'full_pool')
        self.assertIsNone(plan['bots'])
        # Each weight is reported rounded to 6 places, so the sum can drift by up to half a unit per bot (22 bots on
        # 2026-12-06: 1.000005, which places=5 rejected). This bound is exact for that rounding, not a loosening.
        self.assertAlmostEqual(sum(plan['weights'].values()), 1.0, delta=len(plan['weights']) * 5e-7)

    def test_bad_budget_rejected(self):
        self.assertTrue(any('total_rows' in e for e in self.errs(self.budget(0))))
        self.assertEqual(self.errs(self.budget()), [])

    def test_plan_adds_up_exactly(self):
        cfg = self.budget()
        for failed in ([], ['coding'], ['shell', 'coding', 'context']):
            plan = cb.plan_mix(cfg, failed)
            self.assertEqual(plan['base'] + sum(plan['bots'].values()), cfg['trainer']['total_rows'])

    def test_failed_lane_gets_more_rows(self):
        before = cb.plan_mix(self.budget())['bots']['coding']
        after = cb.plan_mix(self.budget(), ['coding'])['bots']['coding']
        self.assertGreater(after, before)

    def test_no_cap_by_default(self):
        self.assertIsNone(self.cfg['steering']['max_bot_weight'])
        cfg = copy.deepcopy(self.cfg)
        others = [n for n in cfg['bots'] if n != 'shell']
        for n in others:
            cfg['bots'][n]['mix_weight'] = 0.35 / len(others)
        cfg['bots']['shell']['mix_weight'] = 0.65
        self.assertEqual(self.errs(cfg), [])

    def test_long_rows_point_to_long_preset(self):
        cfg = copy.deepcopy(self.cfg)
        cfg['bots']['coding']['max_tokens'] = 933
        self.assertTrue(any('small-copy-ind-1k' in n for n in cb.warnings(cfg)))
        cfg['trainer']['preset'] = 'small-copy-ind-1k'
        self.assertEqual(cb.warnings(cfg), [])
        cfg['bots']['coding']['max_tokens'] = 2000
        cfg['trainer']['preset'] = 'small-copy-ind-2k'
        self.assertEqual(cb.warnings(cfg), [])

    def test_cap_holds_under_boost(self):
        cfg = copy.deepcopy(self.cfg)
        cfg['trainer']['schedule'] = 'mix'   # the cap shapes the combined mix; a rotation turn takes turn_share by design
        cfg['steering']['max_bot_weight'] = 0.35
        cfg['steering']['failed_lane_boost'] = 3
        plan = cb.plan_mix(cfg, ['shell'])
        self.assertLessEqual(plan['weights']['shell'], cfg['steering']['max_bot_weight'] + 1e-6)
        # Each weight is reported rounded to 6 places, so the sum can drift by up to half a unit per bot (22 bots on
        # 2026-12-06: 1.000005, which places=5 rejected). This bound is exact for that rounding, not a loosening.
        self.assertAlmostEqual(sum(plan['weights'].values()), 1.0, delta=len(plan['weights']) * 5e-7)

    def test_unknown_failed_lane_reported(self):
        self.assertEqual(cb.plan_mix(self.cfg, ['no_such_lane'])['unknown_failed'], ['no_such_lane'])

    def test_cli_exit_codes(self):
        self.assertEqual(cb.main([]), 0)
        self.assertEqual(cb.main(['--plan', '--failed', 'coding']), 0)


if __name__ == '__main__':
    unittest.main()
