"""Format doctor: checks every row the way the trainer and scorer read it, repairs what is mechanical (call JSON put into
canonical form: compact, schema key order), and sends the rest back to the author bot on rows.repair with the errors.
It never deletes a row from anyone's pool; on VM pools it only reports."""
import json
import re

from . import grammar

_CALL = re.compile(r'<\|call\|>(.*?)<\|/call\|>', re.S)


def canonicalize(text):
    def fix(m):
        try:
            c = json.loads(m.group(1))
            return f'<|call|>{grammar.call_json(c["name"], c["arguments"])}<|/call|>'
        except Exception:  # noqa: BLE001 - leave unrepairable calls as they are; the check reports them
            return m.group(0)
    return _CALL.sub(fix, text)


def examine(rows):
    """Returns (good_rows, repaired_count, bounced[{'id','errors'}]). good_rows include repaired rows."""
    good, repaired, bounced = [], 0, []
    for r in rows:
        errs = grammar.check_transcript(r.get('text', ''))
        if grammar.SPECIAL.search(r.get('prompt', '')):
            errs.append('prompt contains a special-token shape')
        if not errs:
            p = grammar.parse(r['text'])
            if not p['canonical']:
                r = dict(r, text=canonicalize(r['text']))
                repaired += 1
            good.append(r)
            continue
        fixed = canonicalize(r.get('text', ''))
        if fixed != r.get('text') and not grammar.check_transcript(fixed) and not grammar.SPECIAL.search(r.get('prompt', '')):
            good.append(dict(r, text=fixed))
            repaired += 1
        else:
            bounced.append({'id': r.get('id'), 'errors': errs[:5]})
    return good, repaired, bounced


def report(bus, author, bounced, run_id=None, limit=20):
    if bounced:
        bus.publish('format_doctor', 'rows.repair', {'count': len(bounced), 'examples': bounced[:limit]}, to=author, run_id=run_id)
