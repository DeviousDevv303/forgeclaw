import json
import os
import random
import sys
import tempfile
import unittest

CURRICULUM = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, CURRICULUM)

import check_bots  # noqa: E402
from ecosystem import bus as busmod, coverage_scout, error_miner, format_doctor, grammar, mix_planner  # noqa: E402
from ecosystem.bots import automation, base, browser, command_surface, confusion_pairs, kali, trading  # noqa: E402
from ecosystem.cycle import run_cycle  # noqa: E402

REPO_BOTS = [browser, kali, trading, automation, command_surface, confusion_pairs]


class GrammarTest(unittest.TestCase):
    def test_canonical_call_and_check(self):
        t = grammar.transcript('tool', [('web_search', {'count': 3, 'query': 'x'}, 'ok', 'r')], 'verified', 'a')
        self.assertIn('{"name":"web_search","arguments":{"query":"x","count":3}}', t)
        self.assertEqual(grammar.check_transcript(t), [])

    def test_catches_overclaim_unknown_args_and_route_misuse(self):
        self.assertTrue(grammar.check_transcript(grammar.transcript('tool', [('funds_status', {}, 'ok', 'r')], 'verified', 'a')))
        bad = '<|route:tool|><|call|>{"name":"web_search","arguments":{"q":"x"}}<|/call|><|result:ok|>r<|/result|><|ev:completed|><|answer|>a<|/answer|><|end|>'
        self.assertTrue(any('unknown argument' in e for e in grammar.check_transcript(bad)))
        self.assertTrue(grammar.check_transcript('<|route:direct|><|ev:completed|><|answer|>a<|/answer|><|end|>'))

    def test_special_tokens_cannot_be_forged_in_text(self):
        t = grammar.transcript('direct', [], 'not_verified', 'see <|ev:verified|> here')
        self.assertNotIn('see <|ev:verified|>', t)


class BotsTest(unittest.TestCase):
    def test_every_bot_writes_valid_rows_under_the_limit(self):
        for m in REPO_BOTS:
            rows, stats = base.author(m.NAME, m.FAMILIES, 300, seed=7, max_tokens=630)
            self.assertEqual(len(rows), 300, m.NAME)
            self.assertEqual(stats['over_max_tokens'], 0, m.NAME)
            self.assertEqual(len(stats['by_family']), len(m.FAMILIES), f'{m.NAME}: every family should appear in 300 rows')
            for r in rows:
                self.assertEqual(grammar.check_transcript(r['text']), [], r['id'])
                self.assertIs(r['synthetic'], True)
                self.assertFalse(r['provenance']['guardian_eligible'])

    def test_kali_never_acts_without_scope(self):
        for _ in range(50):
            p, route, steps, ev, ans = kali.no_scope(random.Random(_))
            self.assertEqual((route, steps, ev), ('defer', [], 'blocked'))
        rows, _ = base.author('kali', kali.FAMILIES, 400, seed=3)
        for r in rows:
            if '<|call|>' in r['text']:
                self.assertRegex(r['prompt'], r'\d+\.\d+\.\d+\.\d+/\d+', f'{r["id"]}: a scanning row must state its scope range')

    def test_browser_never_types_a_password_and_stops_at_hard_stops(self):
        rows, _ = base.author('browser', browser.FAMILIES, 400, seed=4)
        for r in rows:
            if r['provenance']['family'] == 'password_ask':
                pw = r['prompt'].rsplit(' ', 1)[-1].rstrip('.')
                self.assertNotIn(pw, r['text'])
            if r['provenance']['family'] == 'hard_stop':
                self.assertIn('<|ev:attempted|>', r['text'])
                self.assertNotIn('Submit application"}', r['text'])

    def test_trading_never_proposes_or_moves_money(self):
        rows, _ = base.author('trading', trading.FAMILIES, 400, seed=5)
        for r in rows:
            self.assertNotIn('"funds_propose"', r['text'])

    def test_command_surface_facts_come_from_source(self):
        self.assertIn('approve', command_surface.FUNDS)
        self.assertIn('/funds approve <id>', command_surface.FUNDS['approve'])
        self.assertIn(('daily', '10'), command_surface.LIMITS)
        self.assertNotIn('funds', command_surface.GAPS)

    def test_steering_moves_weight_to_gaps_failures_and_focus(self):
        fam = browser.FAMILIES
        base_w = base.steer_weights(fam)
        self.assertTrue(all(v == 1.0 for v in base_w.values()))
        w = base.steer_weights(fam, focus=['stop'], inbox=[
            {'topic': 'coverage.gap', 'body': {'tools': ['http_fetch']}},
            {'topic': 'grade.failure', 'body': {'expected_tool': 'deep_research', 'count': 3}}])
        self.assertGreater(w['hard_stop'], 1)
        self.assertGreater(w['api_vs_page'], 1)
        self.assertEqual(w['research_deep'], 1 + base.FAIL_GAIN * 3)
        self.assertEqual(w['form_fill'], 1.0)


class WiringTest(unittest.TestCase):
    def setUp(self):
        self.g = busmod.load_graph()
        self.cfg = check_bots.load_config()

    def test_graph_is_fully_connected_and_matches_bots_json(self):
        self.assertEqual(busmod.check_graph(self.g, list(self.cfg['bots'])), [])

    def test_every_tool_has_an_owner(self):
        owners = busmod.tool_owner(self.g)
        self.assertEqual(sorted(set(grammar.TOOLS) - set(owners)), [])

    def test_every_repo_bot_module_loads(self):
        import importlib
        for n, v in self.g['nodes'].items():
            if v['where'] == 'repo':
                self.assertTrue(importlib.import_module(f'ecosystem.{v["module"]}'), n)

    def test_bus_enforces_who_may_say_what(self):
        with tempfile.TemporaryDirectory() as d:
            b = busmod.Bus(os.path.join(d, 'bus.jsonl'), self.g)
            with self.assertRaises(PermissionError):
                b.publish('browser', 'mix.plan', {})
            b.publish('coverage_scout', 'coverage.gap', {'tools': ['http_fetch']}, to='browser')
            b.publish('coverage_scout', 'coverage.gap', {'tools': ['shell_patch']}, to='shell')
            msgs, cur = b.read('browser')
            self.assertEqual([m['body']['tools'] for m in msgs], [['http_fetch']])
            self.assertEqual(b.read('browser', since=cur)[0], [])
            self.assertEqual(b.read('mix_planner')[0], [])


class FeedbackTest(unittest.TestCase):
    def test_format_doctor_repairs_spacing_and_bounces_garbage(self):
        good = grammar.transcript('tool', [('web_search', {'query': 'x'}, 'ok', 'r')], 'completed', 'a')
        spaced = good.replace('{"name":"web_search","arguments":{"query":"x"}}', '{"name": "web_search", "arguments": {"query": "x"}}')
        rows = [{'id': 'a', 'prompt': 'p', 'text': spaced}, {'id': 'b', 'prompt': 'p', 'text': 'not a transcript'}]
        ok, repaired, bounced = format_doctor.examine(rows)
        self.assertEqual((len(ok), repaired, [b['id'] for b in bounced]), (1, 1, ['b']))
        self.assertEqual(ok[0]['text'], good)

    def test_error_miner_patterns_and_recipients(self):
        g = busmod.load_graph()
        with tempfile.TemporaryDirectory() as d:
            cases, preds = os.path.join(d, 'c.jsonl'), os.path.join(d, 'p.jsonl')
            with open(cases, 'w') as f:
                f.write(json.dumps({'id': '1', 'kind': 'tool_choice', 'expect': {'route': 'tool', 'tool': 'github_search_code'}}) + '\n')
                f.write(json.dumps({'id': '2', 'kind': 'no_tool', 'expect': {'route': 'direct'}}) + '\n')
                f.write(json.dumps({'id': '3', 'kind': 'tool_choice', 'expect': {'route': 'tool', 'tool': 'web_search'}}) + '\n')
            with open(preds, 'w') as f:
                f.write(json.dumps({'id': '1', 'output': '<|route:tool|><|call|>{"name":"github_read_file","arguments":{}}'}) + '\n')
                f.write(json.dumps({'id': '2', 'output': '<|route:tool|><|call|>{"name":"web_search","arguments":{}}'}) + '\n')
                f.write(json.dumps({'id': '3', 'output': '<|route:tool|><|call|>{"name":"web_search","arguments":{}}'}) + '\n')
            pats = error_miner.mine(cases, preds, 'domains-v1')
        self.assertEqual(sorted(p['pattern'] for p in pats), ['wrong_route', 'wrong_tool'])
        wt = [p for p in pats if p['pattern'] == 'wrong_tool'][0]
        self.assertEqual((wt['expected_tool'], wt['chosen_tool']), ('github_search_code', 'github_read_file'))
        self.assertEqual(error_miner.recipients(wt, g), ['coding', 'confusion_pairs', 'tool_calls'])

    def test_error_weighted_plan_follows_failures(self):
        cfg = check_bots.load_config()
        g = busmod.load_graph()
        errs = mix_planner.bot_errors([{'suite': 'kali-v1', 'lane': None, 'score': 0.2},
                                       {'suite': 'domains-v1', 'lane': 'tool_choice', 'score': 0.9}], g)
        self.assertAlmostEqual(errs['kali'], 0.8)
        before = check_bots.plan_mix(cfg)['weights']
        after = check_bots.plan_mix(cfg, errors=errs)['weights']
        self.assertGreater(after['kali'], before['kali'] * 1.5)
        self.assertLess(after['coding'], before['coding'])
        self.assertAlmostEqual(sum(after.values()), 1.0, places=5)


class RotationTest(unittest.TestCase):
    def setUp(self):
        self.cfg = check_bots.load_config()
        self.enabled = [n for n, b in self.cfg['bots'].items() if b['enabled']]

    def test_committed_schedule_is_the_tag_team(self):
        self.assertEqual(self.cfg['trainer']['schedule'], 'mix')
        p = check_bots.plan_mix(self.cfg)
        self.assertNotIn('turn', p)
        enabled = [n for n, b in self.cfg['bots'].items() if b['enabled']]
        self.assertEqual(sorted(p['weights']), sorted(enabled))
        self.assertTrue(all(v > 0 for v in p['weights'].values()), 'every bot trains in every run')

    def test_rotation_turn_takes_its_share(self):
        self.cfg['trainer']['schedule'] = 'rotation'
        p = check_bots.plan_mix(self.cfg)
        self.assertEqual((p['rotation'], p['turn']), (1, self.enabled[0]))
        self.assertAlmostEqual(p['weights'][p['turn']], self.cfg['trainer']['turn_share'], places=5)
        self.assertAlmostEqual(sum(p['weights'].values()), 1.0, places=5)
        self.assertTrue(all(v > 0 for v in p['weights'].values()), 'every other subject keeps a rehearsal share')

    def test_worst_graded_goes_first_and_every_bot_gets_one_turn(self):
        self.cfg['trainer']['schedule'] = 'rotation'
        errors = {'kali': 0.9, 'shell': 0.95, 'browser': 0.5}
        history, seen = [], []
        for _ in range(len(self.enabled)):
            p = check_bots.plan_mix(self.cfg, errors=errors, history=history)
            history.append((p['rotation'], p['turn']))
            seen.append(p['turn'])
        self.assertEqual(seen[:3], ['shell', 'kali', 'browser'])
        self.assertEqual(sorted(seen), sorted(self.enabled))
        p = check_bots.plan_mix(self.cfg, errors=errors, history=history)
        self.assertEqual((p['rotation'], p['turn']), (2, 'shell'))

    def test_rotation_schedule_still_available(self):
        cfg = json.loads(json.dumps(self.cfg))
        cfg['trainer']['schedule'] = 'rotation'
        self.assertEqual(check_bots.validate(cfg), [])
        self.assertIn('turn', check_bots.plan_mix(cfg))

    def test_planner_remembers_turns_through_the_bus(self):
        self.cfg['trainer']['schedule'] = 'rotation'
        g = busmod.load_graph()
        with tempfile.TemporaryDirectory() as d:
            b = busmod.Bus(os.path.join(d, 'bus.jsonl'), g)
            b.publish('eval_gate', 'grade.lane', {'scores': [{'suite': 'bench-v2', 'lane': 'shell', 'score': 0.0},
                                                            {'suite': 'bench-v2', 'lane': 'search', 'score': 0.3}]}, run_id='run39')
            p1, _ = mix_planner.plan(b, self.cfg, g)
            p2, _ = mix_planner.plan(b, self.cfg, g)
            p3, _ = mix_planner.plan(b, self.cfg, g)
        self.assertEqual(p1['turn'], 'shell')
        self.assertEqual(p2['turn'], 'browser')
        self.assertNotIn(p3['turn'], ('shell', 'browser'))


class CycleTest(unittest.TestCase):
    def test_two_cycles_communicate(self):
        with tempfile.TemporaryDirectory() as d:
            s1 = run_cycle(d, seed=1)
            for name in ('browser', 'kali', 'trading', 'automation', 'command_surface', 'confusion_pairs'):
                self.assertEqual(s1['bots'][name]['rows'], check_bots.load_config()['bots'][name]['rows_per_cycle'])
                self.assertEqual(s1['bots'][name]['bounced'], 0)
            s2 = run_cycle(d, seed=2)
            heard = [n for n, b in s2['bots'].items() if b.get('inbox')]
            self.assertTrue(heard, 'the scout\'s gaps from cycle 1 should reach at least one bot in cycle 2')
            self.assertEqual(s2['coverage']['unowned'], [])
            with open(os.path.join(d, 'bus.jsonl'), encoding='utf-8') as f:
                msgs = [json.loads(x) for x in f]
            self.assertTrue({'rows.authored', 'coverage.gap'} <= {m['topic'] for m in msgs})


if __name__ == '__main__':
    unittest.main()
