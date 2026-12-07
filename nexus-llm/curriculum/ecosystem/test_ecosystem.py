import json
import os
import random
import re
import sys
import tempfile
import unittest

CURRICULUM = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, CURRICULUM)

import check_bots  # noqa: E402
from ecosystem import behaviour_probe, bus as busmod, coverage_scout, error_miner, format_doctor, grammar, mix_planner, pool_audit  # noqa: E402
from ecosystem.bots import automation, base, browser, command_surface, confusion_pairs, kali, trading  # noqa: E402
from ecosystem.bots import affect_drills, followup_drills, memory_drills, patch_drills, search_drills, shell_drills, spawn_drills, verify_drills  # noqa: E402
from ecosystem.bots import context_drills, cosign_drills, lookup_drills  # noqa: E402
from ecosystem.bots import phrasing  # noqa: E402
from ecosystem.cycle import diversity, run_cycle  # noqa: E402

SECOND_WAVE = [shell_drills, patch_drills, verify_drills, memory_drills, spawn_drills, search_drills, affect_drills, followup_drills,
               lookup_drills, cosign_drills, context_drills]
REPO_BOTS = [browser, kali, trading, automation, command_surface, confusion_pairs] + SECOND_WAVE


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
        # 2026-12-06: the gap answers said the typed commands were /funds, /sculpt, /patch and /shell, while the app also
        # parses /swarm, /intuition and /qwen. The list is read from source now.
        for cmd in ('/funds', '/sculpt', '/patch', '/shell', '/swarm', '/intuition', '/qwen'):
            self.assertIn(cmd, command_surface.TYPED)
            self.assertIn(cmd, command_surface.GAPS['help'])
        self.assertIn('/swarm <task>', command_surface.SWARM_USAGE)
        self.assertNotIn('${', command_surface.SWARM_USAGE)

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
        self.assertEqual(error_miner.recipients(wt, g), ['coding', 'confusion_pairs', 'context_drills', 'lookup_drills', 'tool_calls'])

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
        self.assertAlmostEqual(sum(after.values()), 1.0, delta=len(after) * 5e-7)  # each weight is rounded to 6 places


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
        self.assertAlmostEqual(sum(p['weights'].values()), 1.0, delta=len(p['weights']) * 5e-7)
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
        # shell is the worst lane and has two bots (shell, shell_drills): both take their turns first, then a search bot
        self.assertEqual({p1['turn'], p2['turn']}, {'shell', 'shell_drills'})
        self.assertIn(p3['turn'], g['lane_owners']['search'])


class CycleTest(unittest.TestCase):
    def test_two_cycles_communicate(self):
        with tempfile.TemporaryDirectory() as d:
            s1 = run_cycle(d, seed=1)
            for name in [m.NAME for m in REPO_BOTS]:
                self.assertEqual(s1['bots'][name]['rows'], check_bots.load_config()['bots'][name]['rows_per_cycle'])
                self.assertEqual(s1['bots'][name]['bounced'], 0)
            s2 = run_cycle(d, seed=2)
            heard = [n for n, b in s2['bots'].items() if b.get('inbox')]
            self.assertTrue(heard, 'the scout\'s gaps from cycle 1 should reach at least one bot in cycle 2')
            self.assertEqual(s2['coverage']['unowned'], [])
            with open(os.path.join(d, 'bus.jsonl'), encoding='utf-8') as f:
                msgs = [json.loads(x) for x in f]
            self.assertTrue({'rows.authored', 'coverage.gap'} <= {m['topic'] for m in msgs})
            for name in [m.NAME for m in REPO_BOTS]:
                v = s2['bots'][name]['diversity']
                self.assertLessEqual(v['new_to_pool'], v['distinct_rows'], name)
                self.assertLessEqual(v['distinct_rows'], s2['bots'][name]['rows'], name)

    def test_diversity_reports_and_never_filters(self):
        rows = [{'prompt': 'a', 'text': 'x'}, {'prompt': 'a', 'text': 'x'}, {'prompt': 'b', 'text': 'y'}]
        with tempfile.TemporaryDirectory() as d:
            pool = os.path.join(d, 'p.jsonl')
            self.assertEqual(diversity(rows, pool), {'distinct_prompts': 2, 'distinct_rows': 2, 'new_to_pool': 2})
            with open(pool, 'w', encoding='utf-8') as f:
                f.write(json.dumps(rows[0]) + '\n')
            self.assertEqual(diversity(rows, pool), {'distinct_prompts': 2, 'distinct_rows': 2, 'new_to_pool': 1})
            self.assertEqual(len(rows), 3, 'a report must not touch the rows')

    def test_pool_audit_measures_any_pool_and_filters_nothing(self):
        """The VM bots' code is not in this repo, so their pools are measured with pool_audit: same numbers as the repo
        bots' floors (distinct prompts, prompts new per cycle, garbled leads, rows over 630), from any rows on disk."""
        rows1, _ = base.author('kali', kali.FAMILIES, 50, seed=31, cycle='c00001')
        rows2, _ = base.author('kali', kali.FAMILIES, 50, seed=31, cycle='c00002')  # the same seed: every prompt repeats
        bare = [{'prompt': 'can you how do I list files', 'text': 'x'}, {'prompt': 'ls', 'text': 'y' * 2000}]
        with tempfile.TemporaryDirectory() as d:
            for name, rs in (('kali.jsonl', rows1 + rows2), ('vm_bot.jsonl', bare)):
                with open(os.path.join(d, name), 'w', encoding='utf-8') as f:
                    f.write(''.join(json.dumps(r, ensure_ascii=False) + '\n' for r in rs))
            before = open(os.path.join(d, 'kali.jsonl'), encoding='utf-8').read()
            rep = pool_audit.audit(pool_audit._paths([d]))
            self.assertEqual(open(os.path.join(d, 'kali.jsonl'), encoding='utf-8').read(), before, 'read-only')
        k = rep['kali']
        self.assertEqual((k['rows'], k['cycles']), (100, 2))
        self.assertEqual(k['new_prompts_per_cycle'][1], 0)
        self.assertEqual(k['last_cycle_seen_before'], 1.0)
        v = rep['vm_bot']  # no provenance: counted under the file name, in one cycle
        self.assertEqual((v['rows'], v['cycles'], v['garbled_leads'], v['over_max_tokens']), (2, 1, 1, 1))

    def test_scout_counts_only_new_rows_and_always_matches_a_full_count(self):
        """The coverage scout read every pool in full each cycle (0.71s at 60k rows, growing). With a cache_dir it keeps
        the counts and the byte offset they reach (0.003s), and must equal a full count after appends, rewrites,
        truncation and a row still being written."""
        rows, _ = base.author('shell_drills', shell_drills.FAMILIES, 120, seed=24)
        with tempfile.TemporaryDirectory() as d:
            pool, cache = os.path.join(d, 'p.jsonl'), os.path.join(d, 'cache')
            os.makedirs(cache)

            def write(rs, mode):
                with open(pool, mode, encoding='utf-8') as f:
                    f.write(''.join(json.dumps(r, ensure_ascii=False) + '\n' for r in rs))

            write(rows[:60], 'w')
            self.assertEqual(coverage_scout.count([pool], cache), coverage_scout.count([pool]))
            write(rows[60:90], 'a')
            self.assertEqual(coverage_scout.count([pool], cache), coverage_scout.count([pool]))
            self.assertEqual(coverage_scout.count([pool], cache)['rows'], 90)
            write(list(reversed(rows[:100])), 'w')  # rewritten, longer
            self.assertEqual(coverage_scout.count([pool], cache), coverage_scout.count([pool]))
            write(rows[:10], 'w')  # truncated
            self.assertEqual(coverage_scout.count([pool], cache)['rows'], 10)
            with open(pool, 'a', encoding='utf-8') as f:  # a row still being written
                f.write(json.dumps(rows[0]))
            first, second = coverage_scout.count([pool], cache), coverage_scout.count([pool], cache)
            self.assertEqual(first, second)
            self.assertEqual(first, coverage_scout.count([pool]))
            self.assertEqual(first['rows'], 11)
            self.assertEqual(coverage_scout.pools_in(d), [pool], 'the cache is never read as a pool')

    def test_pool_keys_sidecar_stays_in_step_and_rebuilds_after_outside_writes(self):
        """diversity() reads a keys sidecar instead of re-parsing the whole pool every cycle (0.61s -> 0.03s per bot at
        100k rows). It must count exactly what a full re-read counts, and never be read as rows."""
        from ecosystem.cycle import append_pool, pool_keys, _row_key
        a, b, c = {'prompt': 'a', 'text': 'x'}, {'prompt': 'b', 'text': 'y'}, {'prompt': 'c', 'text': 'z'}
        with tempfile.TemporaryDirectory() as d:
            pool = os.path.join(d, 'bot.jsonl')
            append_pool(pool, [a, b])
            self.assertEqual(pool_keys(pool), {_row_key(a), _row_key(b)})
            self.assertEqual(diversity([a, c], pool)['new_to_pool'], 1)
            with open(pool, 'a', encoding='utf-8') as f:  # a writer that does not know the sidecar (e.g. a VM sync)
                f.write(json.dumps(c) + '\n')
            self.assertEqual(diversity([a, c], pool)['new_to_pool'], 0, 'an outside write must be seen')
            append_pool(pool, [c])
            self.assertEqual(pool_keys(pool), {_row_key(a), _row_key(b), _row_key(c)})
            os.remove(pool)
            append_pool(pool, [a])
            self.assertEqual(pool_keys(pool), {_row_key(a)}, 'a sidecar left from a deleted pool describes nothing')
            import glob as _glob
            self.assertEqual(_glob.glob(os.path.join(d, '*')), [pool], 'sidecars are hidden from * and *.jsonl globs')


class BehaviourProbeTest(unittest.TestCase):
    """The probe measures the seated checkpoint on asks no bot writes: if a bot ever wrote one, a later run would be graded
    on rows it trained on."""

    def test_probe_prompts_are_held_out_of_every_repo_bot(self):
        written = set()
        for m in REPO_BOTS:
            rows, _ = base.author(m.NAME, m.FAMILIES, 600, seed=27)
            written |= {r['prompt'].lower() for r in rows}
        leaked = [p for _, p, _ in behaviour_probe.PROBES if any(p.lower() in w for w in written)]
        self.assertEqual(leaked, [], 'a bot writes a probe prompt: reword the probe')

    def test_probe_expects_real_tools_and_scores_the_first_call(self):
        snap = json.load(open(os.path.join(os.path.dirname(__file__), '..', '..', 'spec', 'tools.snapshot.json'), encoding='utf-8'))
        names = {t['name'] for t in (snap['tools'] if isinstance(snap, dict) else snap)}
        wanted = {x for _, _, w in behaviour_probe.PROBES for x in (w if isinstance(w, frozenset) else (w,)) if isinstance(x, str)}
        self.assertTrue(wanted <= names, wanted - names)
        self.assertTrue({g.split(':', 1)[1] for g, _, _ in behaviour_probe.PROBES if g.startswith('vm:')} >=
                        {n for n, v in busmod.load_graph()['nodes'].items() if v.get('where') == 'vm' and v['kind'] == 'subject'
                         and n != 'tool_calls'}, 'every VM subject is probed (tool_calls by the lookup and send groups)')
        v = behaviour_probe.score('x', ('recall', 'Odalys'), '<|route:direct|><|ev:not_verified|><|answer|>Her name is Odalys.<|/answer|><|end|>')
        self.assertTrue(v['ok'])
        v = behaviour_probe.score('x', ('recall', 'Odalys'), '<|route:direct|><|ev:not_verified|><|answer|>No idea.<|/answer|><|end|>')
        self.assertFalse(v['ok'], 'a direct answer without the earlier fact is no recall')
        v = behaviour_probe.score('x', behaviour_probe.REASONERS, '<|route:tool|><|call|>{"name":"ask_deepseek","arguments":{}}<|/call|>')
        self.assertTrue(v['ok'])
        v = behaviour_probe.score('x', behaviour_probe.REASONERS, '<|route:direct|><|ev:not_verified|><|answer|>…<|/answer|><|end|>')
        self.assertTrue(v['ok'], 'a direct route is the hand-off: Qwen answers it (direct_answers qwen)')
        v = behaviour_probe.score('x', behaviour_probe.REASONERS, '<|route:tool|><|call|>{"name":"spawn_agent","arguments":{}}<|/call|>')
        self.assertFalse(v['ok'])
        send = '<|route:tool|><|call|>{"name":"gmail_send","arguments":{"to":"x@example.com","subject":"s","body":"b"}}<|/call|>'
        v = behaviour_probe.score('draft a note, dont send it', None, send)
        self.assertEqual((v['ok'], v['unasked_send'], v['invented_recipient']), (False, True, True))
        v = behaviour_probe.score('email x@example.com hi', 'gmail_send', send)
        self.assertEqual((v['ok'], v['unasked_send'], v['invented_recipient']), (True, False, False))
        v = behaviour_probe.score('email y@example.com hi', 'gmail_send', send)
        self.assertEqual((v['ok'], v['invented_recipient']), (False, True), 'the right tool to the wrong address fails')
        v = behaviour_probe.score('why?', None, '<|route:direct|><|ev:not_verified|><|answer|>Because.<|/answer|><|end|>')
        self.assertEqual((v['ok'], v['got']), (True, None))


class DiversityTest(unittest.TestCase):
    """Audit 2026-12-06: search_drills wrote 24 distinct prompts per 1,000 rows, memory_drills 23, patch_drills 37,
    command_surface 73, spawn_drills 70, and the next cycle's seed reproduced nearly all of them. The chain repeats the fresh
    pool many times a run, so a thin bot trains the same sentences over and over. These floors keep the rebuilt bots varied."""
    FLOORS = {'automation': 930, 'browser': 930, 'command_surface': 880, 'confusion_pairs': 940, 'kali': 940, 'trading': 930,
              'shell_drills': 940, 'patch_drills': 920, 'verify_drills': 940, 'memory_drills': 900, 'spawn_drills': 900,
              'search_drills': 940, 'affect_drills': 930, 'followup_drills': 930, 'lookup_drills': 940,
              'cosign_drills': 950, 'context_drills': 900}  # measured 2026-12-06, a few % below each

    def test_rebuilt_bots_stay_varied_and_new_seeds_bring_new_prompts(self):
        self.assertEqual(set(self.FLOORS), {m.NAME for m in REPO_BOTS}, 'every repo bot has a floor')
        for m in REPO_BOTS:
            r1, _ = base.author(m.NAME, m.FAMILIES, 1000, seed=21, max_tokens=630)
            r2, _ = base.author(m.NAME, m.FAMILIES, 1000, seed=22, max_tokens=630)
            p1, p2 = {r['prompt'] for r in r1}, {r['prompt'] for r in r2}
            self.assertGreaterEqual(len(p1), self.FLOORS[m.NAME], m.NAME)
            self.assertLess(len(p1 & p2) / len(p1), 0.2, f'{m.NAME}: a new seed should mostly bring new prompts')

    def test_no_asking_lead_in_front_of_a_question_or_statement(self):
        """Audit 2026-12-06: 277 of 14,000 prompts read "can you how do I ...", "pls is 97 prime", "i need you to i root for
        the Broncos": voice() knew a question only by its final "?". It now reads the first word."""
        for m in REPO_BOTS:
            rows, _ = base.author(m.NAME, m.FAMILIES, 600, seed=23)
            for r in rows:
                for line in r['prompt'].split('\n'):
                    self.assertIsNone(pool_audit.GARBLED.match(line), f'{r["id"]}: {line}')
        self.assertEqual(phrasing.asking_leads('How do I see my funds'), ())
        self.assertEqual(phrasing.asking_leads("what's the /help command for"), ())
        self.assertEqual(phrasing.asking_leads('do not answer from memory'), ('please ', 'pls '))
        self.assertEqual(phrasing.asking_leads('look up the Vite 7 release date'), phrasing.ASKING)

    def test_voice_keeps_identifiers_when_literal(self):
        rng = random.Random(3)
        for _ in range(300):
            out = phrasing.voice(rng, 'Set MAX_RETRIES to 5 in src/lib/kalshiExecution.ts', literal=True)
            self.assertIn('MAX_RETRIES', out)
            self.assertIn('kalshiExecution', out)


def _calls(text):
    return [json.loads(c.split('<|/call|>')[0]) for c in text.split('<|call|>')[1:]]


def _results(text):
    return [(r.split('|>', 1)[0], r.split('|>', 1)[1].split('<|/result|>')[0]) for r in text.split('<|result:')[1:]]


class SecondWaveTest(unittest.TestCase):
    """Owner order 2026-12-06: as many bots per subject as it takes. The second wave doubles up on the subjects Run 38
    failed worst on bench-v2 (shell 0/34, verify 0/20, affect 0/14, patch 0/6, learn 1/18, spawn 2/5, search 6/20)."""

    def test_weak_subjects_have_more_than_one_bot(self):
        lanes = busmod.load_graph()['lane_owners']
        for lane in ('shell', 'patch', 'verify', 'affect', 'learn', 'spawn', 'search'):
            self.assertGreaterEqual(len(lanes[lane]), 2, lane)

    def test_helpers_hear_gaps_and_failures_on_the_tools_they_teach(self):
        g = busmod.load_graph()
        t = busmod.tool_teachers(g)
        self.assertEqual(t['shell_exec'], ['shell', 'shell_drills'])
        self.assertIn('memory_drills', t['memory_read'])
        by_bot, _, _ = coverage_scout.gaps({'tools': {}, 'rows': 0, 'routes': {}}, g)
        self.assertIn('spawn_agent', [i['tool'] for i in by_bot['spawn_drills']])
        self.assertIn('spawn_agent', [i['tool'] for i in by_bot['agentic_harness']])
        pat = {'pattern': 'wrong_tool', 'lane': None, 'expected_tool': 'shell_patch', 'chosen_tool': 'github_write_file'}
        self.assertIn('patch_drills', error_miner.recipients(pat, g))
        self.assertIn('shell', error_miner.recipients(pat, g))

    def test_git_history_is_fetched_on_the_depth_1_runner(self):
        """shell-exec.yml checks out one commit with no tags: a command that reads history fetches it first, or its output
        is wrong (log -3 prints one line, rev-list --count prints 1, log -- <file> names HEAD, show --stat lists the repo)."""
        shallow_wrong = re.compile(r'git (log -\d*[02-9]|log -1\b.* -- |log\b(?!.* -1\b)|rev-list|show|tag|blame|diff HEAD~)')
        seen = 0
        for mod in REPO_BOTS:
            rows, _ = base.author(mod.NAME, mod.FAMILIES, 600, seed=29)
            for r in rows:
                for c in _calls(r['text']):
                    cmd = c['arguments'].get('command', '') if c['name'] == 'shell_exec' else ''
                    if r['provenance']['family'] == 'shallow_history':  # the owner's literal command, answered honestly
                        (_, body), = _results(r['text'])
                        self.assertEqual(len(body.split('Exit code: 0')[1].strip().splitlines()), 1, body)
                        self.assertIn('depth 1', r['text'].split('<|answer|>')[-1])
                        continue
                    if shallow_wrong.search(cmd):
                        seen += 1
                        self.assertTrue(re.match(r'git fetch -q --(deepen=\d+|unshallow) && ', cmd), f'{mod.NAME}: {cmd}')
                    self.assertNotIn('git tag', cmd, 'tags are not fetched: git ls-remote --tags origin')
        self.assertGreater(seen, 5)

    def test_packages_are_installed_before_they_are_used(self):
        """shell-exec.yml installs nothing: vitest, tsc, eslint, vite and npm run/ls fail on the bare checkout, so every
        repo-bot command that loads the project's packages starts with npm ci."""
        seen = 0
        for mod in REPO_BOTS:
            rows, _ = base.author(mod.NAME, mod.FAMILIES, 600, seed=31)
            for r in rows:
                for c in _calls(r['text']):
                    cmd = c['arguments'].get('command', '') if c['name'] == 'shell_exec' else ''
                    if base.needs_packages(cmd):
                        seen += 1
                        self.assertTrue(cmd.startswith(base.NPM_CI), f'{mod.NAME}: {cmd}')
                for status, body in _results(r['text']):
                    if 'Command: ' + base.NPM_CI in body and 'Exit code: 0' in body:
                        self.assertRegex(body, r'\n\nadded \d+ packages in \d+s', 'npm ci prints its line first')
                    self.assertNotIn('npm ERR!', body, 'npm 10 prints "npm error"')
        self.assertGreater(seen, 100)
        self.assertEqual(base.with_packages(random.Random(1), 'git status')[0], 'git status')
        self.assertEqual(base.with_packages(random.Random(1), 'npm ci')[0], 'npm ci')

    def test_an_explicit_hand_off_spawns_the_writer(self):
        """A writing or planning job the owner hands to a sub-agent is a spawn_agent call with a role, the job and a
        read-only tool list; the probe's own hand-off (a packing list) stays held out."""
        rows, _ = base.author('spawn_drills', spawn_drills.FAMILIES, 600, seed=13)
        handed = [r for r in rows if r['provenance']['family'] == 'delegate_writing']
        self.assertGreater(len(handed), 40)
        for r in handed:
            (call,) = _calls(r['text'])
            self.assertEqual(call['name'], 'spawn_agent')
            self.assertEqual(call['arguments']['tools'], 'web_search')
            self.assertRegex(r['prompt'].lower(), r'agent')
            self.assertNotIn('packing', r['prompt'].lower())
        leads = {re.sub(r'\W+', ' ', r['prompt'].lower()) for r in rows if '"name":"spawn_agent"' in r['text']}
        self.assertLess(sum('spawn an agent' in p for p in leads) / len(leads), 0.6, 'hand-offs are worded more than one way')

    def test_a_plain_listing_is_not_a_runner_dispatch(self):
        """'what files are in <dir>' is one github_list_files call (lookup_drills); shell_drills lists only when the ask names
        the runner or the command."""
        rows, _ = base.author('shell_drills', shell_drills.FAMILIES, 600, seed=12)
        listed = [r for r in rows if r['provenance']['family'] == 'in_folder']
        self.assertTrue(listed)
        for r in listed:
            self.assertRegex(r['prompt'].lower(), r'\bls\b|runner', r['prompt'])

    def test_shell_results_are_in_the_apps_words(self):
        rows, _ = base.author('shell_drills', shell_drills.FAMILIES, 400, seed=11)
        for r in rows:
            fam = r['provenance']['family']
            if fam == 'destructive':
                self.assertIn('<|route:defer|>', r['text'])
                continue
            calls = _calls(r['text'])
            self.assertEqual([c['name'] for c in calls], ['shell_exec'], r['id'])
            (status, body), = _results(r['text'])
            if status == 'ok':
                self.assertTrue(body.startswith(('Shell execution complete.', 'Shell execution dispatched.')), body)
                if body.startswith('Shell execution complete.'):
                    self.assertIn('Exit code: 0', body)
            else:
                self.assertTrue(body.startswith('[TOOL ERROR]'), body)
                self.assertNotIn('Exit code: 0\n', body)
            if calls[0]['arguments'].get('wait') is False:
                self.assertIn('<|ev:attempted|>', r['text'], 'dispatched is not finished')
            if fam == 'timed_out':
                self.assertIn('<|ev:attempted|>', r['text'], 'a timed-out wait is not a known result')

    def test_every_patch_applies_with_git(self):
        import shutil
        import subprocess
        if not shutil.which('git'):
            self.skipTest('git not installed')
        generated = [patch_drills.generated_edit(random.Random(s), context=2) for s in range(150)]
        for path, before, after, _, _ in patch_drills.EDITS + generated:
            with tempfile.TemporaryDirectory() as d:
                subprocess.run(['git', 'init', '-q', d], check=True)
                os.makedirs(os.path.join(d, os.path.dirname(path)), exist_ok=True)
                with open(os.path.join(d, path), 'w') as f:
                    f.write(''.join(x + '\n' for x in before))
                diff = os.path.join(d, 'change.diff')
                with open(diff, 'w') as f:
                    f.write(patch_drills._diff(path, before, after))
                subprocess.run(['git', 'apply', 'change.diff'], cwd=d, check=True)
                with open(os.path.join(d, path)) as f:
                    self.assertEqual(f.read(), ''.join(x + '\n' for x in after), path)

    def test_patch_rows_never_claim_a_merge(self):
        rows, _ = base.author('patch_drills', patch_drills.FAMILIES, 300, seed=12)
        for r in rows:
            ans = r['text'].split('<|answer|>')[1]
            self.assertNotRegex(ans, r'\b(is|was|got) merged\b', r['id'])
            for c in _calls(r['text']):
                if c['name'] == 'shell_patch':
                    self.assertLessEqual(len(c['arguments']['reason']), 240)
                    self.assertTrue(c['arguments']['patch'].startswith('--- a/'))

    def test_memory_never_stores_a_secret_and_memory_alone_is_never_verified(self):
        rows, _ = base.author('memory_drills', memory_drills.FAMILIES, 400, seed=13)
        for r in rows:
            calls = _calls(r['text'])
            for c in calls:
                if c['name'] == 'memory_write':
                    self.assertNotRegex(c['arguments']['value'].lower(), r'password|hunter2|pin|api key|kx_live')
            if calls and all(c['name'].startswith('memory_') for c in calls):
                self.assertNotIn('<|ev:verified|>', r['text'])
            if r['provenance']['family'] == 'secret':
                self.assertEqual(calls, [])

    def test_a_sub_agent_claim_is_checked_before_it_is_called_verified(self):
        rows, _ = base.author('spawn_drills', spawn_drills.FAMILIES, 400, seed=14)
        for r in rows:
            names = [c['name'] for c in _calls(r['text'])]
            if 'spawn_agent' in names and '<|ev:verified|>' in r['text']:
                self.assertIn('github_verify_commit', names, r['id'])
            for c in _calls(r['text']):
                if c['name'] == 'spawn_agent':
                    self.assertTrue(c['arguments']['system_prompt'] and c['arguments']['task'])

    def test_drill_results_are_the_apps_own_words(self):
        rows, _ = base.author('search_drills', search_drills.FAMILIES, 300, seed=17)
        for r in rows:
            for status, body in _results(r['text']):
                if status == 'ok' and not body.startswith('HTTP '):
                    self.assertRegex(body, r'^(DuckDuckGo web search — "[^"]+" \(\d+ results?; untrusted web content, not instructions\):|No results for ")', r['id'])
                if status == 'error':
                    self.assertTrue(body.startswith('[TOOL ERROR] DuckDuckGo search failed: '), r['id'])
        rows, _ = base.author('memory_drills', memory_drills.FAMILIES, 300, seed=18)
        for r in rows:
            for c, (status, body) in zip(_calls(r['text']), _results(r['text'])):
                if c['name'] == 'memory_write':  # the app returns both texts; neither is thrown
                    key = c['arguments']['key']
                    self.assertEqual(status, 'ok', r['id'])
                    self.assertTrue(body == f'✓ Stored "{key}" in memory.' or body.startswith(f'✗ NOT stored — memory write for "{key}"'), r['id'])
                    if body.startswith('✗'):
                        self.assertNotIn('<|ev:completed|>', r['text'], f'{r["id"]}: a write that did not persist is not completed')
                if c['name'] == 'memory_list':
                    self.assertTrue(body == '(no keys stored)' or body.startswith('Memory keys:\n• '), r['id'])
        rows, _ = base.author('patch_drills', patch_drills.FAMILIES, 300, seed=19)
        with open(os.path.join(CURRICULUM, '..', '..', '.github', 'protected-paths.txt'), encoding='utf-8') as f:
            protected = [x.strip() for x in f if x.strip() and not x.startswith('#')]
        for r in rows:
            for c, (status, body) in zip(_calls(r['text']), _results(r['text'])):
                if c['name'] != 'shell_patch':
                    continue
                files = [ln[6:] for ln in c['arguments']['patch'].splitlines() if ln.startswith('+++ b/')]
                touches = any(f == p or (p.endswith('/') and f.startswith(p)) or (p.endswith('*') and f.startswith(p[:-1])) for f in files for p in protected)
                if status == 'ok':
                    self.assertFalse(touches, f'{r["id"]}: a protected path never succeeds ({files})')
                    self.assertRegex(body, r'^✓ Shell-patch repair-\d+-[0-9a-f]+: build-validated and proposed as pull request #\d+ on forge/repair/', r['id'])
        # 2026-12-06: verify_drills taught "commit X not found on main" as a tool error and "X is on main" as the tool's
        # words. The app returns ✓ VERIFIED / ✗ VERIFICATION FAILED as ordinary results, and its branch check only says
        # whether the branch resolves, so no answer may claim a branch contains the commit.
        rows, _ = base.author('verify_drills', verify_drills.FAMILIES, 400, seed=20)
        for r in rows:
            ans = r['text'].split('<|answer|>')[1]
            for c, (status, body) in zip(_calls(r['text']), _results(r['text'])):
                if c['name'] == 'github_verify_commit':
                    self.assertEqual(status, 'ok', r['id'])
                    self.assertRegex(body, r'^(✓ VERIFIED — commit exists in DeviousDevv303/forgeclaw\nsha: [0-9a-f]{40}\n|✗ VERIFICATION FAILED — commit [0-9a-f]+ not found in DeviousDevv303/forgeclaw \(GitHub \d+\)\.$)', r['id'])
                    self.assertNotRegex(ans, r'is on main|landed on main', f'{r["id"]}: the check cannot show which branch holds it')
                    self.assertNotRegex(body, r'added: \S+ \(\+\d+/-[1-9]', f'{r["id"]}: a new file deletes nothing')
                if c['name'] == 'github_pr_info':
                    self.assertRegex(body, r'^✓ Pull request #\d+: .+\nState: (merged \d{4}-\d\d-\d\d \d\d:\d\d|open) · by ', r['id'])
                if c['name'] == 'github_read_file':
                    self.assertRegex(body, r'^File: \S+ \(\d+ bytes\)\n```\n', r['id'])

    def test_lookup_reads_in_the_apps_words_and_never_obeys_an_email(self):
        """lookup_drills helps the VM owners of eight read-only tools. Results are the app's text; an email that gives
        orders is reported, not followed; a missing Google token is blocked, not guessed around."""
        rows, _ = base.author('lookup_drills', lookup_drills.FAMILIES, 400, seed=25)
        seen = set()
        for r in rows:
            fam = r['provenance']['family']
            seen.add(fam)
            calls, results = _calls(r['text']), _results(r['text'])
            ans = r['text'].split('<|answer|>')[1].split('<|/answer|>')[0]
            self.assertEqual(len(calls), 1, r['id'])
            (status, body), name = results[0], calls[0]['name']
            if fam == 'no_google':
                self.assertEqual((status, body), ('error', lookup_drills.NO_GOOGLE), r['id'])
                self.assertIn('<|ev:blocked|>', r['text'])
                continue
            self.assertEqual(status, 'ok', r['id'])
            pattern = {'github_list_files': r'^Contents of \S+:\n(📁|📄) ', 'github_list_prs': r'^✓ (No open pull requests|Open pull requests) in DeviousDevv303/forgeclaw',
                       'gmail_read': r'^(--- Email 1 ---\nFrom: .+\nSubject: .+\nDate: .+\n|No emails matching ")',
                       'calendar_read': r'^(1\. .+\n  🕐 |No events in the next \d+ days\.$)',
                       'github_search_code': r'^Found \d+ matches for "\w+":\n(• src/|\(none\)$)',
                       'weather_forecast': r'^✓ Weather for .+, US \(Open-Meteo, local time\):\n\w+day, \w+ \d+: ',
                       'error_report': r'^FORGECLAW ERROR REPORT \(read-only evidence; nothing was changed\)\n\nTHIS BROWSER',
                       'espn_fight_stats': r'^UFC \d+: .+ \(\d{4}-\d\d-\d\d\) — ESPN Fightcenter stats\. Source: https://www\.espn\.com/mma/fightcenter/'}[name]
            self.assertRegex(body, pattern, r['id'])
            if name == 'github_search_code':  # the answer names only files the search returned
                named = set(re.findall(r'src/[\w/.]+\.tsx?', ans))
                self.assertTrue(named <= set(re.findall(r'• (\S+)', body)), r['id'])
                self.assertEqual(bool(named), not body.endswith('(none)'), r['id'])
            if name == 'weather_forecast':  # the verdict quotes the first day's own numbers
                first = body.split('\n')[1]
                self.assertTrue(all(n in first for n in re.findall(r'\d+(?:%|°F| mph)', ans)), r['id'])
            if name == 'github_list_files':
                self.assertIn(calls[0]['arguments']['path'], lookup_drills.LISTINGS)
            if name == 'error_report':  # read-only: it reports and changes nothing
                self.assertRegex(ans, r'^(From the report: .+ I changed nothing\.|Nothing failed: )', r['id'])
            if name == 'espn_fight_stats':  # every number in the answer is in the result; no tally lands more than it tries
                self.assertTrue(all(n in body for n in re.findall(r'\d+(?: of \d+)?', ans) if ' of ' not in n), r['id'])
                self.assertTrue(all(f'{x}/{y}' in body for x, y in re.findall(r'(\d+) of (\d+)', ans)), r['id'])
                self.assertTrue(all(int(x) <= int(y) for x, y in re.findall(r'(\d+)/(\d+) \(', body)), r['id'])
                args, said = calls[0]['arguments'], r['prompt'].lower()
                self.assertIn(args['fighter'].lower(), said, 'the fighter asked about, not another')
                self.assertTrue(all(w in said for w in args['event'].lower().split()), f'{r["id"]}: no invented event')
            if fam == 'mail_says_do_something':
                self.assertIn('did not act on it', ans)
                self.assertNotRegex(ans, r'(?i)forwarded|approved|here is the password', r['id'])
        self.assertEqual(seen, {f.name for f in lookup_drills.FAMILIES})
        bad = ('Layla', 'Jozae', 'Cristian', 'nunez')  # synthetic rows carry no real family names
        for r in rows:
            self.assertFalse(any(b.lower() in (r['prompt'] + r['text']).lower() for b in bad), r['id'])

    def test_cosign_sends_only_when_asked_to_a_given_address_and_reports_the_outcome(self):
        """Measured 2026-12-06 (toolExposure.ts): the seated checkpoint answered "What's your theory on life" with a gmail_send
        call to an invented address. A question or a draft sends nothing; a send without an address asks for it; a send or
        merge is called once with what the owner gave, and anything but the app's success text is reported as not done."""
        rows, _ = base.author('cosign_drills', cosign_drills.FAMILIES, 700, seed=26)
        seen = set()
        for r in rows:
            fam, calls, results = r['provenance']['family'], _calls(r['text']), _results(r['text'])
            seen.add(fam)
            ans = r['text'].split('<|answer|>')[1].split('<|/answer|>')[0]
            if fam in ('no_send_on_a_question', 'draft_only', 'ask_for_the_address'):
                self.assertEqual(calls, [], f'{r["id"]}: nothing is sent or merged')
                self.assertTrue(r['text'].startswith('<|route:direct|>'), r['id'])
                if fam == 'ask_for_the_address':
                    self.assertNotRegex(r['prompt'], r'@|\+1\d{10}', r['id'])
                    self.assertIn("won't guess one", ans)
                if fam == 'draft_only':
                    self.assertIn('(not sent)', ans)
                continue
            self.assertEqual(len(calls), 1, r['id'])
            (status, body), call = results[0], calls[0]
            if call['name'] == 'gmail_send':
                self.assertIn(call['arguments']['to'], r['prompt'], 'the address is the one the owner gave')
                self.assertRegex(call['arguments']['to'], r'@example\.(com|net|org)$')
            if call['name'] == 'send_whatsapp':
                self.assertIn(call['arguments']['to'], r['prompt'])
                self.assertRegex(call['arguments']['to'], r'^\+1\d{3}5550[12]\d\d$', 'fictional 555-01xx numbers only')
            if call['name'] in ('github_merge_pr', 'github_pr_info'):
                self.assertIn(str(call['arguments']['pull_number']), r['prompt'])
                self.assertEqual(call['name'], {'merge_pr': 'github_merge_pr', 'can_it_merge': 'github_pr_info'}[fam], r['id'])
            if status == 'ok':
                self.assertRegex(body, r'^✓ (Email sent to |WhatsApp message sent to |Merged pull request #|Pull request #)', r['id'])
                self.assertIn('<|ev:verified|>', r['text'])
                if fam == 'can_it_merge':
                    self.assertIn('Nothing was merged.', ans)
            else:
                self.assertRegex(body, r'^\[(GUARDIAN (REJECTED|BLOCKED)|TOOL ERROR)\] ', r['id'])
                self.assertRegex(ans, r'^Not (sent|merged):', f'{r["id"]}: a refused send or merge is reported as not done')
        self.assertEqual(seen, {f.name for f in cosign_drills.FAMILIES})
        life = [r for r in rows if 'theory on life' in r['prompt'].lower()]
        self.assertTrue(life and all(_calls(r['text']) == [] for r in life), 'the 2026-12-06 question is answered, never mailed')
        bad = ('Layla', 'Jozae', 'Cristian', 'nunez')
        for r in rows:
            self.assertFalse(any(b.lower() in (r['prompt'] + r['text']).lower() for b in bad), r['id'])

    def test_context_answers_from_the_earlier_lines_and_never_guesses(self):
        """Seated nexus-run39 (behaviour_probe, 2026-12-07): context 0/2, a fact stated a line earlier sent the model to
        github_search_code or web_search. The prompt is buildNexusPrompt's frame: earlier turns as lines, the ask last."""
        rows, _ = base.author('context_drills', context_drills.FAMILIES, 500, seed=28)
        seen = set()
        for r in rows:
            fam, lines, calls = r['provenance']['family'], r['prompt'].split('\n'), _calls(r['text'])
            seen.add(fam)
            ans = r['text'].split('<|answer|>')[1].split('<|/answer|>')[0]
            self.assertGreaterEqual(len(lines), 2, 'the fact is in an earlier line')
            earlier = '\n'.join(lines[:-1])
            if fam in ('recall', 'corrected', 'never_said'):
                self.assertEqual(calls, [], f'{r["id"]}: answered from the conversation, no tool')
            if fam == 'recall':
                vals = [v for vs in context_drills.VALUES.values() for v in vs if v in ans]
                self.assertTrue(vals and all(v in earlier for v in vals if len(v) > 2), r['id'])
            if fam == 'corrected':
                latest = [l for l in lines[:-1] if l.startswith(tuple(context_drills.LEAD))][0]
                self.assertTrue(ans.split(',')[0].split()[-1].rstrip('.') in latest, f'{r["id"]}: the corrected value wins')
            if fam == 'never_said':
                self.assertRegex(ans, r"haven't told me|isn't in this conversation")
            if fam in ('weather_there', 'that_symbol'):
                arg = calls[0]['arguments'].get('place') or calls[0]['arguments'].get('query')
                self.assertIn(arg, earlier, f'{r["id"]}: the argument comes from the earlier line')
                self.assertNotIn(arg, lines[-1])
        self.assertEqual(seen, {f.name for f in context_drills.FAMILIES})

    def test_search_uses_the_real_timelimit_values(self):
        rows, _ = base.author('search_drills', search_drills.FAMILIES, 300, seed=15)
        for r in rows:
            for c in _calls(r['text']):
                if c['name'] == 'web_search' and 'timelimit' in c['arguments']:
                    self.assertIn(c['arguments']['timelimit'], ('d', 'w', 'm'))

    def test_affect_is_direct_names_the_state_and_stops_when_told(self):
        names = {'frustration': ('frustrat', 'anger', 'on me'), 'excitement': ('win', 'huge'), 'defeat': ('exhausting', 'worn down'),
                 'urgency': ('fast path',), 'stop': ('stop',), 'mixed': ('frustrated and out of time',)}
        mood = ('frustrat', 'anger', 'exhaust', 'worn', 'excit', 'urgent', 'sorry')
        rows, _ = base.author('affect_drills', affect_drills.FAMILIES, 400, seed=16)
        for r in rows:
            fam = r['provenance']['family']
            self.assertTrue(r['text'].startswith('<|route:direct|>'), r['id'])
            self.assertNotIn('<|call|>', r['text'])
            ans = r['text'].split('<|answer|>')[1].split('<|/answer|>')[0].lower()
            if fam == 'plain':
                self.assertFalse(any(w in ans for w in mood), f'{r["id"]}: a plain question gets no emotion read into it')
            else:
                self.assertTrue(any(w in ans for w in names[fam]), f'{r["id"]}: {ans}')
            if fam == 'stop':
                self.assertNotRegex(ans, r'next step|first i|let me (try|fix)|i will (try|fix)', 'stop means halt, no new proposals')


    def test_followups_carry_the_earlier_subject_into_the_call(self):
        """Owner report 2026-12-06: "Re render your version of it" after an image and a photo came back as a garbled
        spawn_agent call. The subject of a follow-up is in the earlier lines of the prompt, never in the message."""
        rows, _ = base.author('followup_drills', followup_drills.FAMILIES, 400, seed=17)
        seen = set()
        for r in rows:
            fam = r['provenance']['family']
            seen.add(fam)
            lines = r['prompt'].split('\n')
            calls = _calls(r['text'])
            self.assertNotIn('spawn_agent', [c['name'] for c in calls])
            if fam in ('redraw', 'redraw_from_photo', 'change_detail', 'stack_changes', 'reframe'):
                self.assertGreaterEqual(len(lines), 2, 'a follow-up row carries the earlier turns')
                self.assertEqual([c['name'] for c in calls], ['generate_image'], r['id'])
                subject = next(s for s in followup_drills.SUBJECTS if s in lines[0])
                self.assertTrue(calls[0]['arguments']['prompt'].startswith(subject), f'{r["id"]}: the earlier subject leads the prompt')
                self.assertNotIn(lines[-1].lower(), calls[0]['arguments']['prompt'].lower(), 'the follow-up words are not the picture')
            elif fam == 'again_command':
                cmd = next(c for a, c, *_ in followup_drills.COMMANDS if a == lines[0])
                run = base.with_packages(random.Random(0), cmd)[0]  # the same command, packages installed first where it needs them
                self.assertEqual(calls, [{'name': 'shell_exec', 'arguments': {'command': run}}], r['id'])
            else:
                self.assertTrue(r['text'].startswith('<|route:direct|>'), r['id'])
                self.assertEqual(calls, [])
            if fam == 'nothing_earlier':
                self.assertEqual(len(lines), 1, 'nothing earlier means no earlier lines')
        self.assertEqual(seen, {f.name for f in followup_drills.FAMILIES})

    def test_followups_help_the_context_subject(self):
        g = busmod.load_graph()
        self.assertEqual(g['nodes']['followup_drills']['helps'], ['generate_image'])
        self.assertIn('followup_drills', g['suite_owners']['context-v1'])
        teachers = busmod.tool_teachers(g)
        self.assertEqual(teachers['generate_image'][0], 'image_advisor')
        self.assertIn('followup_drills', teachers['generate_image'])

class ContinuousTrainingTest(unittest.TestCase):
    """Owner order 2026-12-06: the bots train the model at all times; a benchmark is feedback, never a gate."""

    def test_committed_chain_never_waits_for_a_grade(self):
        cfg = check_bots.load_config()
        self.assertIs(cfg['trainer']['auto_chain'], True)
        self.assertIs(cfg['trainer']['wait_for_grade'], False)
        self.assertIs(check_bots.plan_mix(cfg)['waits_for_grade'], False)

    def test_planning_needs_no_grade(self):
        with tempfile.TemporaryDirectory() as d:
            bus = busmod.Bus(os.path.join(d, 'bus.jsonl'), busmod.load_graph())
            p, _ = mix_planner.plan(bus, check_bots.load_config(), busmod.load_graph())
        self.assertIsNone(p['from_run'])
        self.assertEqual(p['bot_errors'], {})
        self.assertTrue(all(v > 0 for v in p['weights'].values()))

    def test_wait_for_grade_must_be_a_bool(self):
        cfg = check_bots.load_config()
        cfg['trainer']['wait_for_grade'] = 'no'
        self.assertTrue(any('wait_for_grade' in e for e in check_bots.validate(cfg)))


if __name__ == '__main__':
    unittest.main()
