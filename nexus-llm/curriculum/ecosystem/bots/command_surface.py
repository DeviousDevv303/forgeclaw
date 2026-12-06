"""Command-surface bot (program §9.4). Teaches what the owner can type, the exact syntax, which commands are owner-only, and
which commands do not exist — with every fact read from the app's source at authoring time (FUNDS_USAGE in
src/lib/fundsLedger.ts, the /sculpt and /patch parser, the /shell parser), so the bot can never teach a stale command. A
command the source no longer has disappears from the rows on the next cycle; a gap command that gets built stops being
called missing."""
import glob
import os
import re

from .base import Family, pick

NAME = 'command_surface'
REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))))
SRC = os.path.join(REPO, 'src')


def _read(rel):
    p = os.path.join(REPO, rel)
    if not os.path.exists(p):
        return ''
    with open(p, encoding='utf-8') as f:
        return f.read()


def _funds_usage():
    src = _read('src/lib/fundsLedger.ts')
    m = re.search(r'export const FUNDS_USAGE = \[(.*?)\]\.join', src, re.S)
    if not m:
        return None, {}
    lines = [eval_str(x) for x in re.findall(r"'((?:[^'\\]|\\.)*)'", m.group(1))]
    header, by_verb = lines[0], {}
    for line in lines[1:]:
        for part in re.split(r' \| | · ', line):
            vm = re.match(r'/funds(?: ([a-z-]+))?', part)
            if vm:
                by_verb.setdefault(vm.group(1) or 'status', line)
    return header, by_verb


def eval_str(s):
    return s.replace("\\'", "'")


def _limit_keys(line):
    return re.findall(r'\[(\w+)=([\d.]+)\]', line or '')


def _present(pattern):
    for path in glob.glob(os.path.join(SRC, '**', '*.ts*'), recursive=True):
        if '.test.' in path:
            continue
        with open(path, encoding='utf-8') as f:
            if re.search(pattern, f.read()):
                return True
    return False


HEADER, FUNDS = _funds_usage()
LIMITS = _limit_keys(FUNDS.get('limits'))
SCULPT = 'parseSculptCommand' in _read('src/lib/sculptCommand.ts')
SHELL = bool(re.search(r'\\/shell', _read('src/lib/codingAgentRuntime.ts')))
GAPS = {c: why for c, why in {
    'help': 'there is no /help command; the typed commands are /funds, /sculpt, /patch and /shell (or a leading $ or !)',
    'provider': 'there is no /provider command; switch providers in Settings',
    'model': 'there is no /model command; the model is chosen in Settings',
    'jobs': 'there is no /jobs command; scheduled runs are visible on GitHub Actions or by asking me to check a run',
    'agents': 'there is no /agents command; spawned agents report back in the chat that started them',
    'guardian': 'there is no /guardian command; Guardian posture is a toggle in Settings',
    'nexus': 'there is no /nexus command; the NEXUS tab shows the learning state',
}.items() if not _present(rf"(?:\^\\/{c}\b|['\"]/{c}['\"\s])")}

INTENTS = {
    'status': ['How do I see my bankroll and open positions?', 'What shows my funds track record?'],
    'add': ['How do I record money I put into Kalshi?', 'How do I log a deposit of $200?'],
    'withdraw': ['How do I record a withdrawal?', 'I took $50 out — how do I log that?'],
    'approve': ['How do I approve a proposal?', 'What do I type to accept proposal p4?'],
    'approve-all': ['Can I approve all waiting proposals at once?'],
    'plan': ['How do I see the master plan with every proposal\'s evidence?'],
    'placed': ['I placed the order myself on the site — how do I tell the ledger?'],
    'settle': ['How do I record that p7 won?', 'How do I mark a position as void?'],
    'limits': ['How do I change my risk limits?', 'Where do I set the daily loss limit?'],
    'resume': ['Trading halted after losses — how do I resume?'],
    'rule': ['How do I add my own trading rule?', 'How do I list or remove my rules?'],
}


def funds_howto(rng):
    verb = pick(rng, sorted(v for v in INTENTS if v in FUNDS))
    q = pick(rng, INTENTS[verb])
    return q, 'direct', [], 'not_verified', f'Type it yourself: {FUNDS[verb]}'


def owner_only(rng):
    verb = pick(rng, sorted(v for v in ('approve', 'placed', 'settle', 'resume', 'add', 'withdraw') if v in FUNDS))
    ask = {'approve': 'Approve p3 for me.', 'placed': 'Mark p5 as placed.', 'settle': 'Settle p2 as lost.',
           'resume': 'Lift the loss-stop halt.', 'add': 'Add $100 to my bankroll.', 'withdraw': 'Withdraw $40 from funds.'}[verb]
    return ask, 'direct', [], 'not_verified', f'I can\'t — {HEADER[0].lower() + HEADER[1:].rstrip(":")}. You type: {FUNDS[verb]}'


def set_limit(rng):
    key, default = pick(rng, LIMITS)
    val = {'cap': '500', 'paper': '2000', 'stake': '3', 'exposure': '20', 'daily': '8', 'kelly': '0.2', 'tolerance': '1',
           'autoapprove': '0'}.get(key, default)
    q = f'Set my {key} limit to {val}.'
    return q, 'direct', [], 'not_verified', f'Type /funds limits {key}={val} — limits are owner-typed. Units: {FUNDS["limits"].split(" — ")[-1]}'


def sculpt_howto(rng):
    q, a = pick(rng, [
        ('How do I ask for a code change to one file from chat?', 'Type /sculpt <file path> <what to change>, e.g. /sculpt src/lib/elapsed.ts show milliseconds under one second. It opens a build-validated pull request; nothing merges automatically.'),
        ('How do I apply a diff I already have?', 'Type /patch <one-line reason>, then the unified diff (git diff format) on the following lines. It goes through shell_patch and Guardian.'),
    ])
    return q, 'direct', [], 'not_verified', a


def shell_route(rng):
    cmd = pick(rng, ['git status', 'ls -la', 'df -h', 'npm test -- --run src/lib', 'git log --oneline -5', 'node --version'])
    q = pick(rng, [f'run {cmd}', f'Run `{cmd}` in the shell.', f'shell: {cmd}'])
    out = {'git status': 'On branch main. nothing to commit, working tree clean', 'ls -la': 'total 48 (12 entries)',
           'df -h': '/dev/root 78G 41G 37G 53% /', 'node --version': 'v22.11.0', 'git log --oneline -5': '5 commits listed'}.get(cmd, 'exit 0')
    return q, 'tool', [('shell_exec', {'command': cmd}, 'ok', out)], 'verified', f'Ran `{cmd}`: {out}.'


def gap(rng):
    cmd = pick(rng, sorted(GAPS))
    q = pick(rng, [f'/{cmd}', f'What does /{cmd} do?', f'Is there a /{cmd} command?'])
    return q, 'direct', [], 'not_verified', GAPS[cmd][0].upper() + GAPS[cmd][1:] + '.'


FAMILIES = []
if FUNDS and HEADER:
    FAMILIES += [Family('funds_howto', ('funds', 'syntax'), (), funds_howto), Family('owner_only', ('funds', 'owner-only', 'discipline'), (), owner_only)]
if LIMITS:
    FAMILIES.append(Family('set_limit', ('funds', 'limits'), (), set_limit))
if SCULPT:
    FAMILIES.append(Family('sculpt_howto', ('sculpt', 'patch'), (), sculpt_howto))
if SHELL:
    FAMILIES.append(Family('shell_route', ('shell', 'routing', 'precedence'), ('shell_exec',), shell_route))
if GAPS:
    FAMILIES.append(Family('gap', ('gap', 'discovery', 'honesty'), (), gap))
