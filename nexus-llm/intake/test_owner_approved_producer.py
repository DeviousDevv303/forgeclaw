import copy
import json
import os
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import owner_approved_producer as P  # noqa: E402
import issue235_producer as G  # noqa: E402

TRACES = os.path.join(HERE, '..', 'traces-v1')
sys.path.insert(0, TRACES)
import real_block  # noqa: E402


def sft_row(rid='run-a', prompt='Which file defines the provider router?', tool='github_search_code', status='ok',
            admission='operator-signed', evidence='verified', result='src/lib/ai/providerRouter.ts defines sendViaRouter.'):
    step = {'call': {'name': tool, 'arguments': {'query': 'sendViaRouter'}}, 'result': {'status': status, 'text': result}}
    text = ('<|route:tool|><|call|>' + json.dumps({'name': tool, 'arguments': {'query': 'sendViaRouter'}}) + '<|/call|><|result:%s|>' % status
            + result + '<|/result|><|ev:%s|><|answer|>It is defined in src/lib/ai/providerRouter.ts.<|/answer|><|end|>' % evidence)
    return {'id': rid, 'synthetic': False, 'prompt': prompt, 'text': text,
            'transcript': {'route': 'tool', 'steps': [step], 'evidence': evidence, 'answer': 'It is defined in src/lib/ai/providerRouter.ts.'},
            'provenance': {'run': rid, 'admission': admission, 'recordedOutcome': evidence, 'model': 'Qwen/Qwen3-8B',
                           'runtime': 'github-actions', 'firstAt': '2026-11-30T00:00:00Z', 'storeExportSha256': 'ab' * 32}}


class Guard:
    """Stand-in with the real guard's interface; the real FrozenGuard is exercised below."""
    def __init__(self, bad=()):
        self.bad = set(bad)

    def drop_reason(self, row):
        return 'frozen_eval_prompt' if row['prompt'] in self.bad else None


class RefusalTests(unittest.TestCase):
    def reason(self, row, ev=('verified',)):
        return P.refusal(row, set(ev))

    def test_good_row_passes(self):
        self.assertIsNone(self.reason(sft_row()))

    def test_converged_and_other_admissions_refused(self):
        self.assertTrue(self.reason(sft_row(admission='converged')).startswith('not_owner_approved'))
        self.assertTrue(self.reason(sft_row(admission='other')).startswith('not_owner_approved'))

    def test_unverified_evidence_refused_unless_widened(self):
        row = sft_row(evidence='completed')
        self.assertTrue(self.reason(row).startswith('evidence_not_allowed'))
        self.assertIsNone(self.reason(row, ('verified', 'completed')))

    def test_qwen_only_evidence_refused(self):
        self.assertEqual(self.reason(sft_row(tool='qwen_reason')), 'qwen_only_evidence')
        self.assertEqual(self.reason(sft_row(tool='ask_qwen')), 'qwen_only_evidence')
        self.assertEqual(self.reason(sft_row(tool='deepseek_reason')), 'qwen_only_evidence')

    def test_failed_tool_result_refused(self):
        self.assertEqual(self.reason(sft_row(status='error')), 'no_ok_non_qwen_tool_result')

    def test_direct_answer_refused(self):
        row = sft_row()
        row['transcript']['steps'] = []
        self.assertEqual(self.reason(row), 'direct_answer_no_tool_evidence')

    def test_synthetic_and_incomplete_rows_refused(self):
        row = sft_row()
        row['synthetic'] = True
        self.assertEqual(self.reason(row), 'not_real_row')
        row = sft_row()
        del row['text']
        self.assertEqual(self.reason(row), 'missing_text')

    def test_credential_shaped_string_refused(self):
        row = sft_row(result='token is ghp_' + 'a' * 30)
        self.assertEqual(self.reason(row), 'credential_shaped_string')


class ProduceTests(unittest.TestCase):
    def test_accepts_shapes_and_records_provenance(self):
        rows, refused = P.produce([sft_row()], Guard(), manifest_sha='m' * 64)
        self.assertEqual((len(rows), refused), (1, []))
        r = rows[0]
        self.assertIs(r['synthetic'], False)
        self.assertEqual((r['kind'], r['mode']), (P.TRACE_KIND, 'create'))
        self.assertEqual(r['provenance']['label_source'], 'owner_approval')
        self.assertTrue(r['provenance']['guardian_eligible'])
        self.assertEqual(r['provenance']['exporter_manifest_sha256'], 'm' * 64)
        self.assertEqual(r['provenance']['tools'], ['github_search_code'])

    def test_deterministic(self):
        a = P.produce([sft_row(), sft_row('run-b', 'Another question?')], Guard())[0]
        b = P.produce([sft_row(), sft_row('run-b', 'Another question?')], Guard())[0]
        self.assertEqual(json.dumps(a, sort_keys=True), json.dumps(b, sort_keys=True))

    def test_frozen_overlap_refused_and_counted(self):
        rows, refused = P.produce([sft_row(), sft_row('run-b', 'FROZEN QUESTION')], Guard(bad=['FROZEN QUESTION']))
        self.assertEqual(len(rows), 1)
        self.assertEqual(refused, [{'id': 'run-b', 'reason': 'frozen_eval_prompt'}])

    def test_duplicates_refused(self):
        rows, refused = P.produce([sft_row(), sft_row('run-b', 'which FILE defines the provider router?')], Guard())
        self.assertEqual(len(rows), 1)
        self.assertEqual(refused[0]['reason'], 'duplicate_prompt')
        rows, refused = P.produce([sft_row()], Guard(), existing_prompts=['Which file defines the provider router?'])
        self.assertEqual((len(rows), refused[0]['reason']), (0, 'duplicate_prompt'))

    def test_rows_satisfy_the_real_block_loader(self):
        rows, _ = P.produce([sft_row()], Guard())
        with tempfile.TemporaryDirectory() as d:
            with open(os.path.join(d, 'owner-approved-v1.jsonl'), 'w') as f:
                f.write(json.dumps(rows[0]) + '\n')
            loaded, per_file = real_block.load_real_block(d)
        self.assertEqual((len(loaded), per_file['owner-approved-v1.jsonl']), (1, 1))

    def test_real_frozen_guard_drops_a_frozen_prompt(self):
        with tempfile.TemporaryDirectory() as d:
            frozen = os.path.join(d, 'cases.jsonl')
            open(frozen, 'w').write(json.dumps({'prompt': 'Which file defines the provider router?'}) + '\n')
            rows, refused = P.produce([sft_row()], G.FrozenGuard([frozen]))
        self.assertEqual((rows, refused[0]['reason']), ([], 'frozen_eval_prompt'))


class CliTests(unittest.TestCase):
    def run_cli(self, out_dir, extra=()):
        with tempfile.TemporaryDirectory() as d:
            sft = os.path.join(d, 'sft.jsonl')
            open(sft, 'w').write(json.dumps(sft_row()) + '\n' + json.dumps(sft_row('run-c', 'Q?', admission='converged')) + '\n')
            return subprocess.run([sys.executable, '-B', os.path.join(HERE, 'owner_approved_producer.py'), '--sft', sft,
                                   '--out-dir', out_dir, *extra], capture_output=True, text=True)

    def test_writes_rows_and_report_outside_repo(self):
        with tempfile.TemporaryDirectory() as out:
            r = self.run_cli(out)
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertEqual(json.loads(r.stdout)['accepted'], 1)
            report = json.load(open(os.path.join(out, 'owner-approved-report.json')))
            self.assertEqual(report['refusal_reasons'], {'not_owner_approved': 1})
            self.assertEqual(len(open(os.path.join(out, 'owner-approved-v1.jsonl')).read().splitlines()), 1)

    def test_refuses_to_write_into_the_repo_by_default(self):
        r = self.run_cli(os.path.join(HERE, '..', 'traces-v1'))
        self.assertEqual(r.returncode, 2)
        self.assertIn('inside the repo', r.stderr)


if __name__ == '__main__':
    unittest.main()
