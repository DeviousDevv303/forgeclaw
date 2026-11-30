#!/usr/bin/env python3
"""Owner-approved episodes -> traces-v1 real rows (the missing step between the exporter and the training mix).

The chain this completes (every earlier link already exists and is unchanged):

  app run (Qwen scaffolds the turn, tools execute for real) -> candidate records in the browser store
  -> the OWNER approves a candidate in Settings (the only valve; Qwen's own text never admits itself)
  -> Settings "EXPORT NEXUS STORE" -> nexus-llm/exporter/export-cli.ts  (joins events by run, validateTranscript,
     frozen-prompt drop)  -> sft.jsonl
  -> THIS script -> a traces-v1 `*-v1.jsonl` file of REAL rows with provenance
  -> traces-v1/real_block.py: load_real_block() picks every `*-v1.jsonl` up -> a run's builder lists it in the mix
  -> a Run trains on it and is graded against the frozen suites. Weights change only there, and "for the better" is
     decided by the grade (Run 25 is the incumbent), never by this script.

What this script adds, and refuses:
- Admission must be `operator-signed` (the owner approved it). `converged` / `other` are refused.
- Evidence must be `verified` by default (`--evidence` widens it deliberately, e.g. to keep honest failed/blocked rows).
- Qwen is scaffolding, not evidence: a row whose only tool steps are Qwen-lineage tools (qwen_reason, ask_qwen, ...) is refused,
  because a model's own text proving itself is not verified truth ("machines do not promote machines").
- A row needs at least one tool step with an ok result; direct answers are refused.
- Credential-shaped strings anywhere in a row are refused (never copied into a file).
- The same leakage guard as issue235_producer.py / build_traces_v1.py (frozen prompts, tickers, 48-char shingles).
- Duplicates (by id, or by normalized prompt against existing real rows) are refused.
- Output goes OUTSIDE the repo unless --allow-in-repo is given: these rows are the owner's conversations. Family or visitor
  content must be left unapproved by the owner; this script cannot tell whose chat a row was, so approval IS the filter.

Usage:
  python3 nexus-llm/intake/owner_approved_producer.py --sft sft.jsonl --manifest manifest.json --out-dir OUTDIR
  python3 -B -m unittest discover -s nexus-llm/intake -p "test_*.py"
"""
import argparse
import hashlib
import importlib.util
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, '..', '..'))

SOURCE = 'owner-approved-store'
TRACE_KIND = 'owner_approved_episode_real'
SHAPER_VERSION = 'traces-v1'
OUT_NAME = 'owner-approved-v1.jsonl'
# Tools whose output is Qwen's own text (src/lib/nexusConvergence.ts QWEN_LINEAGE_TOOLS, incl. the pre-rename names).
QWEN_LINEAGE_TOOLS = frozenset({'qwen_reason', 'ask_qwen', 'deepseek_reason', 'ask_deepseek'})
CREDENTIAL = re.compile(r'(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_\-]{20,}|AKIA[0-9A-Z]{16}|'
                        r'xox[baprs]-[A-Za-z0-9\-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|eyJ[A-Za-z0-9_\-]{20,}\.[A-Za-z0-9_\-]{20,}\.)')
EVIDENCE_TOKEN = re.compile(r'<\|ev:([a-z_]+)\|>')


def _load_guard_module():
    spec = importlib.util.spec_from_file_location('issue235_producer', os.path.join(HERE, 'issue235_producer.py'))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def norm(s):
    return re.sub(r'\s+', ' ', (s or '').lower()).strip()


def step_tools(row):
    """Tool names of the transcript's steps, from the structured transcript the exporter wrote."""
    steps = (row.get('transcript') or {}).get('steps') or []
    return [((s or {}).get('call') or {}).get('name', '') for s in steps], steps


def refusal(row, allowed_evidence):
    """The reason this exporter row may NOT become a training row, or None. Order is the order of the checks."""
    prov = row.get('provenance') or {}
    if row.get('synthetic') is not False:
        return 'not_real_row'
    for key in ('id', 'prompt', 'text', 'transcript'):
        if not row.get(key):
            return 'missing_' + key
    if prov.get('admission') != 'operator-signed':
        return 'not_owner_approved:' + str(prov.get('admission'))
    m = EVIDENCE_TOKEN.search(row['text'])
    evidence = m.group(1) if m else None
    if evidence not in allowed_evidence:
        return 'evidence_not_allowed:' + str(evidence)
    names, steps = step_tools(row)
    if not steps:
        return 'direct_answer_no_tool_evidence'
    if all(n in QWEN_LINEAGE_TOOLS for n in names):
        return 'qwen_only_evidence'
    if not any(n not in QWEN_LINEAGE_TOOLS and ((s or {}).get('result') or {}).get('status') == 'ok'
               for n, s in zip(names, steps)):
        return 'no_ok_non_qwen_tool_result'
    if CREDENTIAL.search(json.dumps(row)):
        return 'credential_shaped_string'
    return None


def trace_row(row, manifest_sha, store_sha):
    prov = row['provenance']
    text = row['text']
    spans = [s for s in re.findall(r'(src/[\w./\-]+|[\w./\-]+\.ts:\d+)', row['prompt']) if s in text]
    evidence = EVIDENCE_TOKEN.search(text).group(1)
    names, _ = step_tools(row)
    return {
        'id': 'real-owner-' + hashlib.sha256(row['id'].encode()).hexdigest()[:16],
        'synthetic': False,
        'prompt': row['prompt'],
        'text': text,
        'kind': TRACE_KIND,
        'mode': 'copy' if spans else 'create',
        'copySpans': spans,
        'provenance': {
            'run_id': prov.get('run') or row['id'], 'source': SOURCE, 'ref': row['id'],
            'check': 'owner-approved candidate(s) -> exporter validateTranscript -> real tool result evidence -> shaped',
            'label': 'real', 'synthetic': False, 'label_source': 'owner_approval', 'value_source': 'app_tool_result',
            'guardian_eligible': evidence == 'verified', 'tools': names, 'recorded_outcome': prov.get('recordedOutcome'),
            'model': prov.get('model'), 'runtime': prov.get('runtime'), 'shaper_version': SHAPER_VERSION,
            'shaped_at': prov.get('firstAt'), 'store_export_sha256': prov.get('storeExportSha256') or store_sha,
            'exporter_manifest_sha256': manifest_sha,
        },
    }


def produce(sft_rows, guard, allowed_evidence=('verified',), existing_prompts=(), manifest_sha='', store_sha=''):
    """(rows, refused[{id, reason}]). Deterministic for a given input. Never repairs a row; refuses it with a reason."""
    seen = {norm(p) for p in existing_prompts}
    ids, out, refused = set(), [], []
    for row in sft_rows:
        rid = str(row.get('id'))
        reason = refusal(row, set(allowed_evidence))
        if reason is None:
            shaped = trace_row(row, manifest_sha, store_sha)
            if shaped['id'] in ids:
                reason = 'duplicate_id'
            elif norm(shaped['prompt']) in seen:
                reason = 'duplicate_prompt'
            else:
                reason = guard.drop_reason(shaped) if guard else None
                if reason is None:
                    ids.add(shaped['id'])
                    seen.add(norm(shaped['prompt']))
                    out.append(shaped)
                    continue
        refused.append({'id': rid, 'reason': reason})
    return out, refused


def sha256_file(path):
    return hashlib.sha256(open(path, 'rb').read()).hexdigest()


def existing_prompts(traces_dir):
    prompts = []
    if os.path.isdir(traces_dir):
        for name in sorted(os.listdir(traces_dir)):
            if name.endswith('-v1.jsonl') and name != OUT_NAME:
                for line in open(os.path.join(traces_dir, name), encoding='utf-8'):
                    if line.strip():
                        prompts.append(json.loads(line).get('prompt', ''))
    return prompts


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--sft', required=True, help='sft.jsonl written by nexus-llm/exporter/export-cli.ts')
    ap.add_argument('--manifest', help="the exporter's manifest.json (its sha256 is recorded in every row)")
    ap.add_argument('--out-dir', required=True)
    ap.add_argument('--evidence', default='verified', help='comma list of evidence tokens to accept (default: verified only)')
    ap.add_argument('--allow-in-repo', action='store_true', help='permit --out-dir inside the repo (rows are the owner\'s conversations)')
    ap.add_argument('--repo', default=REPO)
    args = ap.parse_args(argv)

    out_dir = os.path.abspath(args.out_dir)
    if not args.allow_in_repo and (out_dir + os.sep).startswith(os.path.abspath(args.repo) + os.sep):
        print('refusing: --out-dir is inside the repo; these rows are operator data. Pass --allow-in-repo to override.', file=sys.stderr)
        return 2
    mod = _load_guard_module()
    frozen = mod.discover_frozen(args.repo)
    if not frozen:
        print('refusing: no frozen evaluation set could be loaded, so leakage cannot be checked.', file=sys.stderr)
        return 2
    guard = mod.FrozenGuard(frozen)
    sft = [json.loads(l) for l in open(args.sft, encoding='utf-8') if l.strip()]
    manifest_sha = sha256_file(args.manifest) if args.manifest else ''
    rows, refused = produce(sft, guard, tuple(e for e in args.evidence.split(',') if e),
                            existing_prompts(os.path.join(args.repo, 'nexus-llm', 'traces-v1')),
                            manifest_sha, sha256_file(args.sft))
    os.makedirs(out_dir, exist_ok=True)
    with open(os.path.join(out_dir, OUT_NAME), 'w', encoding='utf-8') as f:
        for r in rows:
            f.write(json.dumps(r, sort_keys=True) + '\n')
    reasons = {}
    for r in refused:
        reasons[r['reason'].split(':')[0]] = reasons.get(r['reason'].split(':')[0], 0) + 1
    report = {'input_rows': len(sft), 'accepted': len(rows), 'refused': len(refused), 'refusal_reasons': reasons,
              'refused_detail': refused, 'evidence_accepted': args.evidence, 'frozen_files_loaded': len(frozen),
              'sft_sha256': sha256_file(args.sft), 'out_sha256': sha256_file(os.path.join(out_dir, OUT_NAME)),
              'note': 'Accepted rows are candidates for the next Run mix. Nothing here trains, admits, or merges.'}
    json.dump(report, open(os.path.join(out_dir, 'owner-approved-report.json'), 'w'), indent=2, sort_keys=True)
    print(json.dumps({k: report[k] for k in ('input_rows', 'accepted', 'refused', 'refusal_reasons')}))
    return 0


if __name__ == '__main__':
    sys.exit(main())
