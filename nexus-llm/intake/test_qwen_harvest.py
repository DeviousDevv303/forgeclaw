import json
import os
import re
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, '..', '..'))
sys.path.insert(0, HERE)
import qwen_harvest as H  # noqa: E402
import issue235_producer as G  # noqa: E402

sys.path.insert(0, os.path.join(HERE, '..', 'traces-v1'))
import real_block  # noqa: E402

META = ('invocation_id={id}\nmodel=Qwen/Qwen3-8B\nrole=primary checkpoint\nprofile=chat\nexam=false\ndegraded=false\n'
        'stopped_by_time_budget=false\nconversation=kept\nworkflow_commit=243b4379\n')
TASK = "What is 17 times 23?\n\nReply language: English\n\nToday's date is Sunday, December 6, 2026."


def run(rid='qwen-1796500000000-aaaaaa', task=TASK, result='17 times 23 is 391.', **meta):
    m = H.parse_meta(META.format(id=rid))
    m.update({k: str(v).lower() if isinstance(v, bool) else v for k, v in meta.items()})
    return {'id': rid, 'task': task, 'result': result, 'meta': m, 'exam_prompt': False}


class Guard:
    """Stand-in with the real guard's interface; the real FrozenGuard is exercised below."""
    def __init__(self, bad=()):
        self.bad = set(bad)

    def drop_reason(self, row):
        return 'frozen_eval_prompt' if row['prompt'] in self.bad else None


class RowTests(unittest.TestCase):
    def test_a_successful_text_run_becomes_a_direct_not_verified_row(self):
        rows, refused = H.harvest([run()], Guard())
        self.assertEqual(refused, [])
        (row,) = rows
        self.assertEqual(row['prompt'], 'What is 17 times 23?')  # reply-language and date framing removed
        self.assertEqual(row['text'], '<|route:direct|><|ev:not_verified|><|answer|>17 times 23 is 391.<|/answer|><|end|>')
        self.assertEqual(H.grammar.check_transcript(row['text']), [])
        self.assertIs(row['synthetic'], False)
        p = row['provenance']
        self.assertEqual((p['source'], p['lineage'], p['evidence'], p['label_source']),
                         ('qwen-auto', 'qwen', 'not_verified', 'owner_ruling_auto_approve_qwen'))
        self.assertEqual(p['run_id'], 'qwen-1796500000000-aaaaaa')
        self.assertFalse(p['answer_trimmed'])
        self.assertLessEqual(row['tokens'], H.MAX_TOKENS)

    def test_framing_the_app_adds_is_not_part_of_the_question(self):
        for tail in ("\n\nToday's date is Sunday.", '\n\n[Resumed task: the previous run stopped]',
                     '\n\n[APPLICATION_IDENTITY]\nForgeClaw', '\n\n[RUNTIME_STATE]\n{}', '\n\n[IMAGE_ATTACHMENT]\nbase64'):
            self.assertEqual(H.question('Explain entanglement.' + tail), 'Explain entanglement.', tail)

    def test_runs_that_are_not_a_finished_qwen_answer_are_refused(self):
        cases = {
            'no_task_mirrored': run(task=None),
            'empty_answer': run(result='  '),
            'not_the_qwen_checkpoint': run(degraded=True),
            'not_chat_profile:code': run(profile='code'),
            'exam_dispatch': run(exam=True),
            'cut_by_time_budget': run(stopped_by_time_budget=True),
            'failure_notice': run(result='[QWEN RUN FAILED] the runner timed out'),
            'tool_call_turn': run(result='```tool_call {"name": "web_search", "arguments": {"query": "Yan price"}}```'),
            'empty_question': run(task="\n\nToday's date is Sunday."),
            'credential_shaped_string': run(result='Use ghp_' + 'a' * 36 + ' as the token.'),
        }
        fallback = run()
        fallback['meta']['model'] = 'deepseek-ai/deepseek-coder-1.3b-instruct'
        cases['not_the_qwen_checkpoint '] = fallback
        exam = run()
        exam['exam_prompt'] = True
        cases['exam_dispatch '] = exam
        for want, r in cases.items():
            self.assertEqual(H.refusal(r), want.strip(), want)

    def test_the_answer_written_from_a_tool_result_does_not_train_as_a_bare_answer(self):
        q = "What is Yan trading at?\n\nToday's date is Sunday."
        call = run('qwen-1796500000000-call01', q, '```tool_call {"name": "web_search", "arguments": {"query": "Yan"}}```')
        answer = run('qwen-1796500090000-answ01', q, 'Yan is bid at $0.41.')
        later = run('qwen-1796509000000-late01', q, 'I would need to look that up.')  # 2.5 h later: a fresh ask
        rows, refused = H.harvest([answer, call, later], Guard())
        self.assertEqual({r['id']: r['reason'] for r in refused},
                         {'qwen-1796500000000-call01': 'tool_call_turn', 'qwen-1796500090000-answ01': 'answer_from_tool_result'})
        self.assertEqual([r['provenance']['run_id'] for r in rows], ['qwen-1796509000000-late01'])

    def test_one_row_per_question_and_never_twice(self):
        a = run('qwen-1796500000000-aaaaaa')
        b = run('qwen-1796500100000-bbbbbb', 'what is 17  times 23?')
        rows, refused = H.harvest([b, a], Guard())
        self.assertEqual([r['provenance']['run_id'] for r in rows], ['qwen-1796500000000-aaaaaa'])  # first dispatch wins
        self.assertEqual(refused, [{'id': 'qwen-1796500100000-bbbbbb', 'reason': 'duplicate_question'}])
        rows, refused = H.harvest([a], Guard(), seen_ids={'qwen-1796500000000-aaaaaa'})
        self.assertEqual((rows, refused[0]['reason']), ([], 'already_harvested'))
        rows, refused = H.harvest([b], Guard(), existing_prompts=['What is 17 times 23?'])
        self.assertEqual(refused[0]['reason'], 'duplicate_question')

    def test_the_leak_guard_drops_frozen_prompts(self):
        rows, refused = H.harvest([run()], Guard({'What is 17 times 23?'}))
        self.assertEqual((rows, refused[0]['reason']), ([], 'frozen_eval_prompt'))

    def test_the_real_frozen_guard_drops_a_frozen_exam_prompt(self):
        guard = H._load_guard(REPO)
        self.assertIsNotNone(guard)
        frozen = sorted(guard.prompts)[0]
        rows, refused = H.harvest([run(task=frozen + "\n\nToday's date is Sunday.", result='Done.')], guard)
        self.assertEqual(rows, [])
        self.assertEqual(refused[0]['reason'], 'frozen_eval_prompt')


class WindowTests(unittest.TestCase):
    def test_a_long_answer_is_cut_at_a_sentence_to_fit_the_window(self):
        long = ' '.join(f'Sentence number {i} explains one more part of the idea in plain words.' for i in range(400))
        (row,), _ = H.harvest([run(result=long)], Guard())
        self.assertLessEqual(row['tokens'], H.MAX_TOKENS)
        self.assertTrue(row['provenance']['answer_trimmed'])
        answer = re.search(r'<\|answer\|>(.*)<\|/answer\|>', row['text']).group(1)
        self.assertTrue(long.startswith(answer) and answer.endswith('.'), answer[-40:])
        self.assertTrue(row['text'].endswith('<|end|>'))
        self.assertEqual(H.grammar.check_transcript(row['text']), [])

    def test_one_endless_sentence_is_cut_at_a_word(self):
        endless = ' '.join(['word'] * 5000)
        answer, trimmed = H.fit_answer('Say it.', endless)
        self.assertTrue(trimmed and answer.endswith(' …'))
        self.assertLessEqual(H.grammar.token_len('Say it.', H._text(answer)), H.MAX_TOKENS)

    def test_a_question_longer_than_the_window_is_refused_not_dropped_silently(self):
        rows, refused = H.harvest([run(task='why ' * 3000, result='Because.')], Guard())
        self.assertEqual((rows, refused[0]['reason']), ([], 'question_longer_than_window'))


class MirrorTests(unittest.TestCase):
    def mirror(self, d, rid, task, result, meta=None):
        open(os.path.join(d, rid + '.txt'), 'w').write(result)
        open(os.path.join(d, rid + '.meta.txt'), 'w').write(meta or META.format(id=rid))
        if task is not None:
            open(os.path.join(d, rid + '.task.txt'), 'w').write(task)

    def test_cli_harvests_once_and_the_rows_load_as_a_real_block(self):
        with tempfile.TemporaryDirectory() as d:
            mirror, out = os.path.join(d, 'qwen-results'), os.path.join(d, 'traces')
            os.makedirs(mirror)
            self.mirror(mirror, 'qwen-1796500000000-aaaaaa', TASK, '17 times 23 is 391.')
            self.mirror(mirror, 'qwen-1796400000000-oldrun', None, 'An answer from before the ruling.')
            open(os.path.join(mirror, 'swarm-SWM-02-r2.txt'), 'w').write('swarm exam output')
            seen = os.path.join(d, 'seen')
            cmd = [sys.executable, os.path.join(HERE, 'qwen_harvest.py'), '--mirror', mirror, '--out-dir', out, '--seen', seen]
            first = json.loads(subprocess.run(cmd, check=True, capture_output=True, text=True).stdout)
            self.assertEqual((first['runs_seen'], first['harvested'], first['refusal_reasons']), (2, 1, {'no_task_mirrored': 1}))
            again = json.loads(subprocess.run(cmd, check=True, capture_output=True, text=True).stdout)
            self.assertEqual((again['harvested'], again['total_rows']), (0, 1))
            rows, per_file = real_block.load_real_block(out)
            self.assertEqual(per_file, {'qwen-auto-v1.jsonl': 1})
            self.assertEqual(open(seen).read().split(), ['qwen-1796500000000-aaaaaa'])
            report = json.load(open(os.path.join(out, 'qwen-harvest-report.json')))
            self.assertIn('Route C repealed for training', report['ruling'])

    def test_cli_refuses_a_missing_frozen_set(self):
        with tempfile.TemporaryDirectory() as d:
            r = subprocess.run([sys.executable, os.path.join(HERE, 'qwen_harvest.py'), '--mirror', d, '--out-dir', d,
                                '--frozen', os.path.join(d, 'bench-v2-cases.jsonl')], capture_output=True, text=True)
            self.assertEqual(r.returncode, 2)
            self.assertIn('frozen set not found', r.stderr)
            self.assertFalse(os.path.exists(os.path.join(d, H.OUT_NAME)))

    def test_a_bench_v2_case_given_with_frozen_never_trains(self):
        with tempfile.TemporaryDirectory() as d:
            mirror, out = os.path.join(d, 'm'), os.path.join(d, 'o')
            os.makedirs(mirror)
            bench = os.path.join(d, 'bench-v2-cases.jsonl')
            open(bench, 'w').write(json.dumps({'id': 'b2-001', 'prompt': 'What is 17 times 23?'}) + '\n')
            self.mirror(mirror, 'qwen-1796500000000-aaaaaa', TASK, '17 times 23 is 391.')
            r = subprocess.run([sys.executable, os.path.join(HERE, 'qwen_harvest.py'), '--mirror', mirror, '--out-dir', out,
                                '--frozen', bench], check=True, capture_output=True, text=True)
            self.assertEqual(json.loads(r.stdout)['refusal_reasons'], {'frozen_eval_prompt': 1})


class WorkflowContractTests(unittest.TestCase):
    """The harvest reads what qwen3-8b.yml mirrors; these pin the two sides together."""
    WF = open(os.path.join(REPO, '.github', 'workflows', 'qwen3-8b.yml'), encoding='utf-8').read()

    def test_the_mirror_never_publishes_the_question_text(self):
        self.assertIn('TASK: ${{ inputs.task }}', self.WF)
        # Owner ruling 2026-12-07: question text is no longer published on the public branch (relay capture replaces it).
        self.assertNotIn('.task.txt', self.WF)
        self.assertIn('"qwen-results/${INVOCATION_ID}.meta.txt"', self.WF)
        self.assertNotIn('inputs.context }}" >', self.WF)  # the conversation context is never written to the branch

    def test_the_meta_says_which_runs_are_chat_and_which_are_exams(self):
        self.assertIn("f'profile={PROFILE or \"chat\"}\\n'", self.WF)
        self.assertIn("f'exam={str(bool(EXAM_MODE)).lower()}\\n'", self.WF)


if __name__ == '__main__':
    unittest.main()
