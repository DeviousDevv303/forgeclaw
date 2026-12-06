#!/usr/bin/env python3
"""Every successful Qwen run -> a Nexus training row, with no approval step (owner ruling 2026-12-06).

> "I want them auto-approved. Any run from Qwen." — Cristian, 2026-12-06, choosing "every Qwen run, text too" over
> "verified tool runs only". This repeals Route C (2026-11-01: a model's own text is not evidence) for TRAINING ONLY:
> Qwen's answers become Nexus training rows. Evidence is still labelled honestly: a Qwen answer with nothing behind it is
> `not_verified`, so Nexus learns to answer without learning to claim a check it did not make.

Source: the public `qwen-results` branch. Since the same ruling, the Qwen workflow mirrors every owner run's task text beside
its answer and metadata (`<id>.task.txt`, `<id>.txt`, `<id>.meta.txt`); public-visitor runs are never mirrored, so they never
train. The VM's chain runs this before each mix and lists the output with the other real rows (traces-v1 shape):

    git -C ~/forgeclaw fetch origin qwen-results
    python3 nexus-llm/intake/qwen_harvest.py --git-dir ~/forgeclaw --ref origin/qwen-results \\
        --out-dir <the directory the run's builder loads with traces-v1/real_block.load_real_block> \\
        --frozen <bench-v2 cases.jsonl> --seen ~/workspace/qwen-harvest.seen

Output: qwen-auto-v1.jsonl (a `*-v1.jsonl` real file, appended to, never rewritten) and qwen-harvest-report.json.

What is NOT an approval gate but still applies (data hygiene, not permission):
- only runs the Qwen3-8B checkpoint answered (not the degraded fallback model), chat profile, complete (not cut by the time
  budget), not an exam dispatch, and not a failure notice;
- the app's framing is removed from the question (date note, reply-language line, resume note, runtime envelope);
- credential-shaped strings refuse the row; the frozen-set leak guard (issue235_producer.FrozenGuard) drops any overlap with
  the repository's frozen exams and with every file given by --frozen: the VM passes bench-v2's cases, so a seat item never
  trains (seat_check.py still excludes any item that leaks into a mix: on_leak exclude);
- a Qwen tool-call turn, and the answer written from that tool's result, do not train here (the result is not mirrored, and
  a bare answer would teach skipping the tool); an answer longer than the 640-token window is cut at a sentence to fit;
- one row per question (first run wins), and a run already harvested is never written twice (`--seen`).
"""
import argparse
import hashlib
import importlib.util
import json
import os
import re
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, '..', '..'))
sys.path.insert(0, os.path.join(REPO, 'nexus-llm', 'curriculum'))

from ecosystem import grammar  # noqa: E402  (the same grammar every bot row is checked against)

SOURCE = 'qwen-auto'
TRACE_KIND = 'qwen_run_real'
OUT_NAME = 'qwen-auto-v1.jsonl'
# 630 of the 640-token window is the admission limit (curriculum/check_bots.py). train.py drops a longer row without a word
# (`len(i) <= cfg.ctx`), so a long answer is cut at a sentence boundary to fit and the row says so (answer_trimmed).
MAX_TOKENS = 630
QWEN_MODEL = 'Qwen/Qwen3-8B'
RULING = 'owner ruling 2026-12-06: every successful Qwen run trains Nexus, auto-approved (Route C repealed for training)'
CREDENTIAL = re.compile(r'(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_\-]{20,}|AKIA[0-9A-Z]{16}|'
                        r'xox[baprs]-[A-Za-z0-9\-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|eyJ[A-Za-z0-9_\-]{20,}\.[A-Za-z0-9_\-]{20,}\.)')
# The app's framing around the owner's words (src/lib/currentInfo.ts currentDateNote, responseLanguage.ts,
# interruptedTask.ts RESUME_MODEL_NOTE, the runtime envelope): everything from the first of these on is not the question.
FRAMING = re.compile(r"\n\n(?:Today's date is |Reply language: |\[Resumed task: |\[(?:APPLICATION_IDENTITY|RUNTIME_STATE|"
                     r"FORGECLAW_RUNTIME_STATE|IMAGE_ATTACHMENT)\b)[\s\S]*$")
FAILURE = re.compile(r'^\s*\[(?:QWEN|NEXUS)?[A-Z ]*(?:FAILED|ERROR)\b|^\s*\[TOOL ERROR\]|^\s*\[GUARDIAN', re.I)
# A tool request, not an answer: the call's result is not mirrored, so there is no complete transcript to train on.
TOOL_MARKUP = re.compile(r'```\s*tool_call|<tool_call>|<\|call\|>|<\|route:')
# A Qwen tool call and the answer written from its result are separate runs of the same question, minutes apart. That answer
# rests on the result (not mirrored): trained as a bare direct answer it would teach Nexus to skip the tool and invent the
# facts, which the seat rule (max_fabrication 0.0) would then refuse to seat. So it does not train here.
TOOL_FOLLOW_WINDOW_MS = 30 * 60 * 1000
SENTENCE_END = re.compile(r'(?<=[.!?:])\s+|\n+')


def norm(s):
    return re.sub(r'\s+', ' ', (s or '').lower()).strip()


def parse_meta(text):
    meta = {}
    for line in (text or '').splitlines():
        if '=' in line:
            k, v = line.split('=', 1)
            meta[k.strip()] = v.strip()
    return meta


def question(task):
    return FRAMING.sub('', (task or '').replace('\r\n', '\n')).strip()


def refusal(run):
    """Why this mirrored run cannot become a row, or None. `run` has id, task, result, meta (dict), exam_prompt (bool)."""
    meta = run['meta']
    if run.get('task') is None:
        return 'no_task_mirrored'  # runs from before the ruling mirrored no question
    if not run.get('result', '').strip():
        return 'empty_answer'
    if meta.get('model') != QWEN_MODEL or meta.get('degraded') == 'true':
        return 'not_the_qwen_checkpoint'
    if meta.get('profile', 'chat') != 'chat':
        return 'not_chat_profile:' + meta.get('profile', '')
    if meta.get('exam') == 'true' or run.get('exam_prompt') or 'context_check' in meta:
        return 'exam_dispatch'
    if meta.get('stopped_by_time_budget') == 'true':
        return 'cut_by_time_budget'
    if FAILURE.search(run['result']):
        return 'failure_notice'
    if TOOL_MARKUP.search(run['result']):
        return 'tool_call_turn'
    if not question(run['task']):
        return 'empty_question'
    if CREDENTIAL.search(run['task']) or CREDENTIAL.search(run['result']):
        return 'credential_shaped_string'
    return None


def _text(answer):
    return grammar.transcript('direct', [], 'not_verified', answer)


def fit_answer(prompt, answer, max_tokens=MAX_TOKENS):
    """(answer, trimmed) that fits the window: whole sentences from the start, else words with an ellipsis. None if even
    an empty answer does not fit (the question alone is longer than the window)."""
    if grammar.token_len(prompt, _text(answer)) <= max_tokens:
        return answer, False
    if grammar.token_len(prompt, _text('')) > max_tokens:
        return None
    cuts = [m.start() for m in SENTENCE_END.finditer(answer)]
    best = None
    lo, hi = 0, len(cuts) - 1
    while lo <= hi:  # longest sentence prefix that fits (token_len grows with the prefix)
        mid = (lo + hi) // 2
        if grammar.token_len(prompt, _text(answer[:cuts[mid]].rstrip())) <= max_tokens:
            best, lo = cuts[mid], mid + 1
        else:
            hi = mid - 1
    if best:
        return answer[:best].rstrip(), True
    words = answer.split(' ')
    lo, hi, n = 1, len(words), 0
    while lo <= hi:
        mid = (lo + hi) // 2
        if grammar.token_len(prompt, _text(' '.join(words[:mid]) + ' …')) <= max_tokens:
            n, lo = mid, mid + 1
        else:
            hi = mid - 1
    return (' '.join(words[:n]) + ' …', True) if n else None


def trace_row(run):
    """The row, or None when the question alone is longer than the window."""
    prompt = question(run['task'])
    fitted = fit_answer(prompt, run['result'].strip())
    if fitted is None:
        return None
    answer, trimmed = fitted
    text = _text(answer)
    errs = grammar.check_transcript(text)
    if errs:
        raise ValueError(f'{run["id"]}: {errs}')
    tokens = grammar.token_len(prompt, text)
    meta = run['meta']
    row = {
        'id': 'real-qwen-' + hashlib.sha256(run['id'].encode()).hexdigest()[:16],
        'synthetic': False, 'prompt': prompt, 'text': text, 'kind': TRACE_KIND, 'mode': 'create', 'copySpans': [],
        'tokens': tokens,
        'provenance': {
            'run_id': run['id'], 'source': SOURCE, 'label': 'real', 'synthetic': False, 'lineage': 'qwen',
            'label_source': 'owner_ruling_auto_approve_qwen', 'ruling': RULING, 'value_source': 'qwen_answer',
            'evidence': 'not_verified', 'guardian_eligible': False, 'model': meta.get('model'),
            'workflow_commit': meta.get('workflow_commit'), 'conversation': meta.get('conversation'),
            'answer_trimmed': trimmed, 'tokens_exact': grammar.EXACT_TOKENS, 'shaper_version': 'traces-v1',
        },
    }
    return row


def harvest(runs, guard=None, seen_ids=(), existing_prompts=()):
    """(rows, refused[{id, reason}]). Deterministic: runs are taken in id order (the id starts with the dispatch time)."""
    seen_ids, prompts = set(seen_ids), {norm(p) for p in existing_prompts}
    tool_turns = {}  # question -> dispatch times of its tool-call runs
    for run in runs:
        if run.get('task') is not None and TOOL_MARKUP.search(run.get('result', '')):
            tool_turns.setdefault(norm(question(run['task'])), []).append(dispatched_ms(run['id']))
    rows, refused = [], []
    for run in sorted(runs, key=lambda r: r['id']):
        if run['id'] in seen_ids:
            refused.append({'id': run['id'], 'reason': 'already_harvested'})
            continue
        reason = refusal(run)
        if reason is None and followed_a_tool_call(run, tool_turns):
            reason = 'answer_from_tool_result'
        row = trace_row(run) if reason is None else None
        if reason is None and row is None:
            reason = 'question_longer_than_window'
        if reason is None:
            if norm(row['prompt']) in prompts:
                reason = 'duplicate_question'
            else:
                reason = guard.drop_reason(row) if guard else None
            if reason is None:
                prompts.add(norm(row['prompt']))
                rows.append(row)
                continue
        refused.append({'id': run['id'], 'reason': reason})
    return rows, refused


def dispatched_ms(run_id):
    m = re.match(r'qwen-(\d+)-', run_id)
    return int(m.group(1)) if m else None


def followed_a_tool_call(run, tool_turns):
    t = dispatched_ms(run['id'])
    times = tool_turns.get(norm(question(run['task'])), [])
    return any(c is None or t is None or 0 <= t - c <= TOOL_FOLLOW_WINDOW_MS for c in times)


RESULT = re.compile(r'^(qwen-[A-Za-z0-9-]+)\.txt$')


def runs_from_files(files):
    """files: {name: text} of one qwen-results directory. One run per `<id>.txt` answer."""
    runs = []
    for name in sorted(files):
        m = RESULT.match(name)
        if not m:
            continue
        rid = m.group(1)
        runs.append({'id': rid, 'result': files[name], 'task': files.get(f'{rid}.task.txt'),
                     'meta': parse_meta(files.get(f'{rid}.meta.txt', '')), 'exam_prompt': f'{rid}.prompt.txt' in files})
    return runs


def files_from_dir(path):
    return {n: open(os.path.join(path, n), encoding='utf-8', errors='replace').read() for n in os.listdir(path)
            if os.path.isfile(os.path.join(path, n))}


def files_from_git(git_dir, ref, sub='qwen-results'):
    names = subprocess.run(['git', '-C', git_dir, 'ls-tree', '--name-only', f'{ref}:{sub}'], check=True,
                           capture_output=True, text=True).stdout.split()
    out = {}
    for n in names:
        if n.endswith('.txt'):
            out[n] = subprocess.run(['git', '-C', git_dir, 'show', f'{ref}:{sub}/{n}'], check=True, capture_output=True).stdout.decode('utf-8', 'replace')
    return out


def _load_guard(repo, extra=()):
    spec = importlib.util.spec_from_file_location('issue235_producer', os.path.join(HERE, 'issue235_producer.py'))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    frozen = sorted(set(mod.discover_frozen(repo)) | set(extra))
    return mod.FrozenGuard(frozen) if frozen else None


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument('--mirror', help='a local copy of the qwen-results/ directory')
    src.add_argument('--ref', help='a git ref holding the mirror, e.g. origin/qwen-results (with --git-dir)')
    ap.add_argument('--git-dir', default=REPO)
    ap.add_argument('--out-dir', required=True)
    ap.add_argument('--seen', help='file of run ids already harvested (one per line); updated after a successful harvest')
    ap.add_argument('--repo', default=REPO, help='repository whose frozen evaluation sets the leak guard loads')
    ap.add_argument('--frozen', action='append', default=[], help='another frozen set to guard (repeatable): bench-v2 cases')
    a = ap.parse_args(argv)

    missing = [f for f in a.frozen if not os.path.isfile(f)]
    if missing:
        print(f'refusing: frozen set not found: {missing}', file=sys.stderr)
        return 2
    guard = _load_guard(a.repo, a.frozen)
    if guard is None:
        print('refusing: no frozen evaluation set could be loaded, so leakage cannot be checked.', file=sys.stderr)
        return 2
    files = files_from_dir(a.mirror) if a.mirror else files_from_git(a.git_dir, a.ref)
    seen = set(open(a.seen).read().split()) if a.seen and os.path.exists(a.seen) else set()
    out_path = os.path.join(a.out_dir, OUT_NAME)
    existing = [json.loads(l) for l in open(out_path, encoding='utf-8') if l.strip()] if os.path.exists(out_path) else []
    runs = runs_from_files(files)
    rows, refused = harvest(runs, guard, seen | {r['provenance']['run_id'] for r in existing}, [r['prompt'] for r in existing])
    os.makedirs(a.out_dir, exist_ok=True)
    with open(out_path, 'a', encoding='utf-8') as f:
        for r in rows:
            f.write(json.dumps(r, sort_keys=True, ensure_ascii=False) + '\n')
    if a.seen:
        with open(a.seen, 'a') as f:
            for r in rows:
                f.write(r['provenance']['run_id'] + '\n')
    reasons = {}
    for r in refused:
        k = r['reason'].split(':')[0]
        reasons[k] = reasons.get(k, 0) + 1
    report = {'runs_seen': len(runs), 'harvested': len(rows), 'total_rows': len(existing) + len(rows),
              'answers_trimmed': sum(r['provenance']['answer_trimmed'] for r in rows),
              'refused': len(refused), 'refusal_reasons': reasons, 'ruling': RULING, 'frozen_sets': len(guard.files),
              'note': 'Rows go into the next mix with the other real rows; the seat decides whether the weights improved.'}
    json.dump(report, open(os.path.join(a.out_dir, 'qwen-harvest-report.json'), 'w'), indent=2, sort_keys=True)
    print(json.dumps({k: report[k] for k in ('runs_seen', 'harvested', 'total_rows', 'answers_trimmed', 'refusal_reasons')}))
    return 0


if __name__ == '__main__':
    sys.exit(main())
