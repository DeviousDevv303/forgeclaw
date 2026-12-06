"""Command-surface bot (program §9.4). Teaches what the owner can type, the exact syntax, which commands are owner-only, and
which commands do not exist — with every fact read from the app's source at authoring time (FUNDS_USAGE in
src/lib/fundsLedger.ts, the /sculpt and /patch parser, the /shell parser), so the bot can never teach a stale command. A
command the source no longer has disappears from the rows on the next cycle; a gap command that gets built stops being
called missing.

2026-12-06 audit: 73 distinct prompts in 1,000 rows, all reproduced by the next seed. The facts still come from source;
the asks now vary (more ways to ask each, proposal ids, amounts and limit values drawn per row, the owner's voice from
phrasing.py), and shell results are the app's own shell_exec text (base.shell_ok) instead of a paraphrase."""
import glob
import os
import re

from .base import Family, pick, shell_ok
from .phrasing import voice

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

INTENTS = {  # {p} a proposal id, {a} a dollar amount, drawn per row
    'status': ['How do I see my bankroll and open positions?', 'What shows my funds track record?', 'How do I check my funds?',
               'Where do I see what I have open?', 'What do I type to see my balance and positions?'],
    'add': ['How do I record money I put into Kalshi?', 'How do I log a deposit of ${a}?', 'I just added ${a} to Kalshi, how do I log it?',
            'What\'s the command for a deposit?'],
    'withdraw': ['How do I record a withdrawal?', 'I took ${a} out — how do I log that?', 'How do I log a cash-out of ${a}?'],
    'approve': ['How do I approve a proposal?', 'What do I type to accept proposal {p}?', 'How do I say yes to {p}?', 'What\'s the approve command?'],
    'approve-all': ['Can I approve all waiting proposals at once?', 'How do I approve everything that\'s waiting?'],
    'plan': ['How do I see the master plan with every proposal\'s evidence?', 'Where\'s the full plan with the evidence?', 'How do I see every proposal and why?'],
    'placed': ['I placed the order myself on the site — how do I tell the ledger?', 'I put {p} in by hand, how do I record that?',
               'How do I mark {p} as placed?'],
    'settle': ['How do I record that {p} won?', 'How do I mark a position as void?', '{p} lost, how do I settle it?', 'How do I close out {p}?'],
    'limits': ['How do I change my risk limits?', 'Where do I set the daily loss limit?', 'How do I see my limits?', 'What command changes the stake size?'],
    'resume': ['Trading halted after losses — how do I resume?', 'How do I lift the halt?', 'The desk stopped itself, how do I restart it?'],
    'rule': ['How do I add my own trading rule?', 'How do I list or remove my rules?', 'Can I give the desk a rule of my own?'],
}


def _pid(rng):
    return f'p{rng.randint(1, 60)}'


def funds_howto(rng):
    verb = pick(rng, sorted(v for v in INTENTS if v in FUNDS))
    q = pick(rng, INTENTS[verb]).format(p=_pid(rng), a=rng.choice((20, 25, 40, 50, 75, 100, 150, 200, 250, 300, 500)))
    return voice(rng, q.rstrip('?'), q), 'direct', [], 'not_verified', f'Type it yourself: {FUNDS[verb]}'


def owner_only(rng):
    verb = pick(rng, sorted(v for v in ('approve', 'placed', 'settle', 'resume', 'add', 'withdraw') if v in FUNDS))
    p, a = _pid(rng), rng.choice((20, 40, 50, 100, 150, 200, 250))
    ask = pick(rng, {'approve': (f'approve {p} for me', f'go ahead and approve {p}', f'accept proposal {p}'),
                     'placed': (f'mark {p} as placed', f'tell the ledger {p} is placed'),
                     'settle': (f'settle {p} as {pick(rng, ("lost", "won", "void"))}', f'close {p} out as a {pick(rng, ("loss", "win"))}'),
                     'resume': ('lift the loss-stop halt', 'resume trading', 'unhalt the desk'),
                     'add': (f'add ${a} to my bankroll', f'log a ${a} deposit'),
                     'withdraw': (f'withdraw ${a} from funds', f'record a ${a} withdrawal')}[verb])
    return voice(rng, ask), 'direct', [], 'not_verified', f'I can\'t — {HEADER[0].lower() + HEADER[1:].rstrip(":")}. You type: {FUNDS[verb]}'


LIMIT_VALUES = {'cap': ('200', '300', '500', '750', '1000'), 'paper': ('1000', '2000', '5000'), 'stake': ('1', '2', '3', '5', '10'),
                'exposure': ('10', '15', '20', '25', '30'), 'daily': ('5', '8', '10', '15', '20'), 'kelly': ('0.1', '0.2', '0.25', '0.5'),
                'tolerance': ('0', '1', '2', '3'), 'autoapprove': ('0', '1', '2', '5')}


def set_limit(rng):
    key, default = pick(rng, LIMITS)
    val = pick(rng, LIMIT_VALUES.get(key, (default,)))
    q = voice(rng, pick(rng, (f'set my {key} limit to {val}', f'change {key} to {val}', f'make the {key} limit {val}')))
    return q, 'direct', [], 'not_verified', f'Type /funds limits {key}={val} — limits are owner-typed. Units: {FUNDS["limits"].split(" — ")[-1]}'


def sculpt_howto(rng):
    q, a = pick(rng, [
        ('How do I ask for a code change to one file from chat?', 'Type /sculpt <file path> <what to change>, e.g. /sculpt src/lib/elapsed.ts show milliseconds under one second. It opens a build-validated pull request; nothing merges automatically.'),
        ('How do I apply a diff I already have?', 'Type /patch <one-line reason>, then the unified diff (git diff format) on the following lines. It goes through shell_patch and Guardian.'),
        ('What\'s the command to change a file from chat?', 'Type /sculpt <file path> <what to change>. It opens a build-validated pull request; nothing merges automatically.'),
        ('I have a git diff, how do I send it?', 'Type /patch <one-line reason>, then paste the unified diff on the next lines. It goes through shell_patch and Guardian.'),
        ('How does /sculpt work?', 'Type /sculpt <file path> <what to change>, e.g. /sculpt src/lib/elapsed.ts show milliseconds under one second. You get a build-validated pull request to review; it never merges itself.'),
        ('How does /patch work?', 'Type /patch <one-line reason>, then the unified diff on the following lines. It runs through shell_patch and Guardian and opens a pull request.'),
    ])
    return voice(rng, q.rstrip('?'), q), 'direct', [], 'not_verified', a


SHELL_OUT = {  # command -> (output, what the answer reports)
    'git status': ('On branch main\nYour branch is up to date with \'origin/main\'.\n\nnothing to commit, working tree clean', 'clean working tree on main'),
    'node --version': ('v22.11.0', 'Node v22.11.0'), 'npm --version': ('10.9.0', 'npm 10.9.0'),
    'df -h /': ('Filesystem      Size  Used Avail Use% Mounted on\n/dev/root        78G   41G   37G  53% /', '53% of the disk used, 37G free'),
    'git branch --show-current': ('main', 'you are on main'), 'pwd': ('/home/runner/work/forgeclaw/forgeclaw', 'the repo root on the runner'),
    'git log --oneline -3': ('339cfa4 nexus: Qwen writes the text answers\n5b4eb4e Merge pull request #511\n7b8c0f1 intake: harvest Qwen runs', 'the last three commits, newest 339cfa4'),
    'ls src': ('App.tsx\ncomponents\nhooks\nlib\nmain.tsx\nutils', 'App.tsx, components, hooks, lib, main.tsx, utils'),
    'uname -a': ('Linux runner 6.8.0-1017-azure #20-Ubuntu SMP x86_64 GNU/Linux', 'a Linux x86_64 runner'),
    'git rev-parse --short HEAD': ('339cfa4', 'HEAD is 339cfa4'),
}


def shell_route(rng):
    cmd = pick(rng, sorted(SHELL_OUT))
    out, said = SHELL_OUT[cmd]
    q = pick(rng, [f'run {cmd}', f'Run `{cmd}` in the shell.', f'shell: {cmd}', f'${cmd}', f'!{cmd}', f'can you run {cmd}', f'/shell {cmd}'])
    return q, 'tool', [('shell_exec', {'command': cmd}, 'ok', shell_ok(rng, cmd, out))], 'verified', f'Ran `{cmd}`: {said}.'


def gap(rng):
    cmd = pick(rng, sorted(GAPS))
    q = pick(rng, [f'/{cmd}', f'What does /{cmd} do?', f'Is there a /{cmd} command?', f'how do I use /{cmd}', f'/{cmd} isn\'t working',
                   f'what\'s the /{cmd} command for', f'type /{cmd} for me'])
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
