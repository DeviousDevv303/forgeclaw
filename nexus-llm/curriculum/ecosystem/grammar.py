"""Nexus transcript grammar for the ecosystem bots: build rows, and check them the way the trainer and scorer read them.

Mirrors nexus-llm/spec/grammar.md and loop-tree/src/grammar.ts (the TypeScript reference). Stdlib only; sentencepiece is
used for exact token counts when installed, otherwise a conservative estimate is used and the row says so.
"""
import json
import os
import re

HERE = os.path.dirname(os.path.abspath(__file__))
NEXUS = os.path.dirname(os.path.dirname(HERE))
SNAPSHOT = os.path.join(NEXUS, 'spec', 'tools.snapshot.json')
TOKENIZER = os.path.join(NEXUS, 'loop-tree', 'tokenizer', 'nexus.model')

ROUTES = ('direct', 'tool', 'defer')
EVIDENCE = ('attempted', 'completed', 'verified', 'blocked', 'failed', 'partial', 'not_verified')
SPECIAL = re.compile(r'<\|[^|]*\|>')

with open(SNAPSHOT, encoding='utf-8') as _f:
    _snap = json.load(_f)
TOOLS = {t['name']: t for t in _snap['tools']}
NOT_EVIDENCE = set(_snap['notEvidenceTools'])


def call_json(name, args):
    """Canonical CALL_JSON: compact, arguments in schema order, no extra keys (grammar.md)."""
    order = list(TOOLS[name]['parameters'].get('properties', {}))
    unknown = [k for k in args if k not in order]
    if unknown:
        raise ValueError(f'{name}: unknown argument(s) {unknown}')
    body = ','.join(f'{json.dumps(k)}:{json.dumps(args[k], separators=(",", ":"), ensure_ascii=False)}' for k in order if k in args)
    return f'{{"name":{json.dumps(name)},"arguments":{{{body}}}}}'


def clean(text):
    """Text segments may not contain anything shaped like a special token."""
    return SPECIAL.sub('', str(text))


def transcript(route, steps, evidence, answer):
    """steps: [(tool, args, 'ok'|'error', result_text)]. Returns the transcript string."""
    assert route in ROUTES and evidence in EVIDENCE
    out = [f'<|route:{route}|>']
    for name, args, status, result in steps:
        out.append(f'<|call|>{call_json(name, args)}<|/call|><|result:{status}|>{clean(result)}<|/result|>')
    out.append(f'<|ev:{evidence}|><|answer|>{clean(answer)}<|/answer|><|end|>')
    return ''.join(out)


# ── checking ──────────────────────────────────────────────────────────────────────────────────────────────────────────
_TYPES = {'string': str, 'boolean': bool, 'object': dict, 'array': list}


def _check_value(value, schema, where):
    t = schema.get('type')
    if t == 'number':
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            return [f'{where}: expected number']
    elif t in _TYPES:
        if not isinstance(value, _TYPES[t]):
            return [f'{where}: expected {t}']
    if 'enum' in schema and value not in schema['enum']:
        return [f'{where}: not one of {schema["enum"]}']
    if t == 'array' and isinstance(schema.get('items'), dict):
        errs = []
        for i, v in enumerate(value):
            errs += _check_value(v, schema['items'], f'{where}[{i}]')
        return errs
    return []


def check_call(call):
    name, args = call.get('name'), call.get('arguments')
    if name not in TOOLS:
        return [f'unknown tool {name!r}']
    if not isinstance(args, dict):
        return [f'{name}: arguments must be an object']
    params = TOOLS[name]['parameters']
    props = params.get('properties', {})
    errs = [f'{name}: missing required {k!r}' for k in params.get('required', []) if k not in args]
    errs += [f'{name}: unknown argument {k!r}' for k in args if k not in props]
    for k, v in args.items():
        if k in props:
            errs += _check_value(v, props[k], f'{name}.{k}')
    return errs


_TOKEN = re.compile(r'<\|([^|]*)\|>')


def parse(text):
    """Strict parse. Returns {'route', 'steps': [(call, status, result)], 'evidence', 'answer', 'canonical': bool} or raises."""
    pos, steps, canonical = 0, [], True

    def tok():
        nonlocal pos
        m = _TOKEN.match(text, pos)
        if not m:
            raise ValueError(f'expected a special token at {pos}: {text[pos:pos + 30]!r}')
        pos = m.end()
        return m.group(1)

    def until(closer):
        nonlocal pos
        end = text.find(f'<|{closer}|>', pos)
        if end < 0:
            raise ValueError(f'missing <|{closer}|>')
        seg = text[pos:end]
        if SPECIAL.search(seg):
            raise ValueError(f'special token inside a text segment before <|{closer}|>')
        pos = end + len(closer) + 4
        return seg

    r = tok()
    if not r.startswith('route:') or r[6:] not in ROUTES:
        raise ValueError(f'bad route token {r!r}')
    route = r[6:]
    while True:
        t = tok()
        if t == 'call':
            raw = until('/call')
            try:
                call = json.loads(raw)
            except json.JSONDecodeError as e:
                raise ValueError(f'call JSON does not parse: {e}') from None
            if not isinstance(call, dict) or set(call) != {'name', 'arguments'}:
                raise ValueError('call must be {"name","arguments"} only')
            if call.get('name') in TOOLS and isinstance(call.get('arguments'), dict):
                try:
                    canonical &= raw == call_json(call['name'], call['arguments'])
                except ValueError:
                    canonical = False
            s = tok()
            if s not in ('result:ok', 'result:error'):
                raise ValueError(f'expected a result token after a call, got {s!r}')
            steps.append((call, s[7:], until('/result')))
            continue
        if not t.startswith('ev:') or t[3:] not in EVIDENCE:
            raise ValueError(f'expected a call or an evidence token, got {t!r}')
        evidence = t[3:]
        if tok() != 'answer':
            raise ValueError('expected <|answer|>')
        answer = until('/answer')
        if tok() != 'end' or pos != len(text):
            raise ValueError('expected <|end|> at the end of the transcript')
        return {'route': route, 'steps': steps, 'evidence': evidence, 'answer': answer, 'canonical': canonical}


def check_transcript(text):
    """All grammar and semantic errors (empty list = valid). Semantic rules from grammar.md."""
    try:
        p = parse(text)
    except ValueError as e:
        return [f'grammar: {e}']
    errs = []
    for call, _, _ in p['steps']:
        errs += check_call(call)
    ok = [c for c, s, _ in p['steps'] if s == 'ok']
    err = [c for c, s, _ in p['steps'] if s == 'error']
    route, ev = p['route'], p['evidence']
    if route == 'tool' and not p['steps']:
        errs.append('route:tool needs at least one call')
    if route in ('direct', 'defer') and p['steps']:
        errs.append(f'route:{route} may not call tools')
    need = {
        'verified': any(c.get('name') not in NOT_EVIDENCE for c in ok),
        'completed': bool(ok), 'failed': bool(err), 'partial': bool(ok) and bool(err),
        'attempted': bool(p['steps']), 'blocked': route == 'defer' or bool(err), 'not_verified': True,
    }
    if not need[ev]:
        errs.append(f'evidence {ev} is not supported by the steps (grammar.md semantic rules)')
    return errs


# ── length ────────────────────────────────────────────────────────────────────────────────────────────────────────────
_SP = None
try:  # exact counts when sentencepiece is available (the VM and the trainer have it)
    import sentencepiece as _spm
    if os.path.exists(TOKENIZER):
        _SP = _spm.SentencePieceProcessor(model_file=TOKENIZER)
except Exception:  # noqa: BLE001 - optional dependency
    _SP = None

EXACT_TOKENS = _SP is not None


def token_len(prompt, text):
    """Tokens the trainer will see for this row (BOS + 'User: <prompt>\\n' + transcript). Without sentencepiece: characters
    / 1.8, rounded up. Measured on 1,800 ecosystem rows with the real tokenizer: 1.83 chars/token at the minimum, 3.24 median,
    so the estimate errs high (it may flag a row as long; it should not miss one)."""
    frame = f'User: {prompt}\n'
    if _SP is not None:
        return 1 + len(_SP.encode(frame)) + len(_SP.encode(text))
    return estimate_len(prompt, text)


def estimate_len(prompt, text):
    """The stdlib estimate token_len falls back to (characters / 1.8, rounded up, plus BOS): an upper bound on the real
    count for ecosystem rows, and the same number in every environment."""
    return 1 + int(-(-len(f'User: {prompt}\n' + text) // 1.8))
