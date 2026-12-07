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
SWARM_SRC = _read('src/lib/swarm.ts')
SWARM = 'parseSwarmCommand' in SWARM_SRC
def _swarm_usage(src):
    """SWARM_USAGE as the app shows it: its '...' and `...` parts joined, with the agent bounds read from the same file."""
    m = re.search(r'export const SWARM_USAGE =(.*?)\n\n', src, re.S)
    if not m:
        return ''
    consts = dict(re.findall(r'export const (SWARM_M(?:IN|AX)_AGENTS) = (\d+)', src))
    text = ''.join(q or t for q, t in re.findall(r"'((?:[^'\\]|\\.)*)'|`([^`]*)`", m.group(1)))
    return eval_str(re.sub(r'\$\{(\w+)\}', lambda v: consts.get(v.group(1), v.group(0)), text))


SWARM_USAGE = _swarm_usage(SWARM_SRC)
INTUITION = 'parseIntuitionCommand' in _read('src/lib/intuition/command.ts')
QWEN = bool(re.search(r'\\/qwen', _read('src/lib/qwenCommand.ts')))
# Every command the owner can type, in the order the app checks them. A gap answer names exactly these.
TYPED = [c for c, here in (('/funds', bool(FUNDS)), ('/sculpt', SCULPT), ('/patch', SCULPT), ('/shell', SHELL), ('/swarm', SWARM),
                           ('/intuition', INTUITION), ('/qwen', QWEN)) if here]
TYPED_LIST = ', '.join(TYPED[:-1]) + ' and ' + TYPED[-1] + (' (or a leading $ or ! for the shell)' if SHELL else '')
GAPS = {c: why for c, why in {
    'help': f'there is no /help command; the typed commands are {TYPED_LIST}',
    'provider': 'there is no /provider command; switch providers in Settings',
    'model': 'there is no /model command; the model is chosen in Settings',
    'jobs': 'there is no /jobs command; scheduled runs are visible on GitHub Actions or by asking me to check a run',
    'agents': 'there is no /agents command; spawned agents report back in the chat that started them',
    'guardian': 'there is no /guardian command; Guardian posture is a toggle in Settings',
    'nexus': 'there is no /nexus command; the NEXUS tab shows the learning state',
    'image': 'there is no /image command; ask in plain words ("make an image of a fox in snow") and I call the image tool',
    'search': 'there is no /search command; ask in plain words ("look up the Vite 7 release date") and I search the web',
    'remember': 'there is no /remember command; say "remember that ..." in plain words and I store it in memory',
    'deploy': f'there is no /deploy command; the typed commands are {TYPED_LIST}',
    'train': f'there is no /train command; the typed commands are {TYPED_LIST}',
    'status': f'there is no /status command; the typed commands are {TYPED_LIST}',
    'clear': f'there is no /clear command; the typed commands are {TYPED_LIST}',
    'run': f'there is no /run command; for a shell command type /shell <command>, or start the message with $ or !',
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


LIB_FILES = sorted(os.path.relpath(p, REPO) for p in glob.glob(os.path.join(SRC, 'lib', '*.ts')) if '.test.' not in p)
CHANGES = ['show milliseconds under one second', 'add a comment explaining the retry', 'rename the helper to something clearer',
           'log the error before returning', 'handle an empty string', 'export the constant', 'fix the typo in the message']


def sculpt_howto(rng):
    if LIB_FILES and rng.random() < 0.5:
        path, change = pick(rng, LIB_FILES), pick(rng, CHANGES)
        q = pick(rng, [f'How do I get {path} changed to {change}?', f'how do I ask you to {change} in {path}',
                       f'What do I type to change {path}?', f'I want {path} to {change}, what is the command?'])
        return voice(rng, q, literal=True), 'direct', [], 'not_verified', \
            f'Type /sculpt {path} {change}. It opens a build-validated pull request for you to review; nothing merges automatically.'
    q, a = pick(rng, [
        ('How do I ask for a code change to one file from chat?', 'Type /sculpt <file path> <what to change>, e.g. /sculpt src/lib/elapsed.ts show milliseconds under one second. It opens a build-validated pull request; nothing merges automatically.'),
        ('How do I apply a diff I already have?', 'Type /patch <one-line reason>, then the unified diff (git diff format) on the following lines. It goes through shell_patch and Guardian.'),
        ('What\'s the command to change a file from chat?', 'Type /sculpt <file path> <what to change>. It opens a build-validated pull request; nothing merges automatically.'),
        ('I have a git diff, how do I send it?', 'Type /patch <one-line reason>, then paste the unified diff on the next lines. It goes through shell_patch and Guardian.'),
        ('How does /sculpt work?', 'Type /sculpt <file path> <what to change>, e.g. /sculpt src/lib/elapsed.ts show milliseconds under one second. You get a build-validated pull request to review; it never merges itself.'),
        ('How does /patch work?', 'Type /patch <one-line reason>, then the unified diff on the following lines. It runs through shell_patch and Guardian and opens a pull request.'),
    ])
    return voice(rng, q.rstrip('?'), q), 'direct', [], 'not_verified', a


def swarm_howto(rng):
    task = pick(rng, ['find where the image learning warning is built', 'compare how the three providers handle timeouts',
                      'list every place a run id is logged', 'find which workflows call the training chain'])
    q = pick(rng, ['How do I run a swarm?', 'What does /swarm do?', 'How do I get several agents on one task?',
                   f'how do I have a few agents {task}', 'Can I split a task between agents?', 'what is the swarm command'])
    return voice(rng, q.rstrip('?'), q if q.endswith('?') else None), 'direct', [], 'not_verified', \
        f'{SWARM_USAGE} The agents can only read, and /swarm is your command to type.'


def intuition_howto(rng):
    q = pick(rng, ['How do I open the intuition panel?', 'What does /intuition do?', 'how do I close the intuition view',
                   'Where do I see the Synthetic Intuition ledger?', 'what is /intuition close for'])
    return voice(rng, q.rstrip('?'), q if q.endswith('?') else None), 'direct', [], 'not_verified', \
        'Type /intuition (or /intuition open) to open the read-only Synthetic Intuition panel, and /intuition close to close it. ' \
        'It only shows numbers: it moves no stake, weight or position.'


def qwen_howto(rng):
    topic = pick(rng, ['the tradeoffs of SQLite vs Postgres here', 'why the build cache misses', 'how the Guardian gate works',
                       'a migration plan for the router'])
    q = pick(rng, ['How do I ask Qwen directly?', 'What does /qwen do?', f'how do I send Qwen a question about {topic}',
                   'Is there a way to skip routing and go straight to Qwen?', 'what is the qwen command'])
    return voice(rng, q.rstrip('?'), q if q.endswith('?') else None), 'direct', [], 'not_verified', \
        'Type /qwen <question>. It skips routing and dispatches the question to the Qwen reasoning workflow on GitHub Actions; ' \
        '/qwen with no question just shows the usage.'


SHELL_OUT = {  # command -> (output, what the answer reports)
    'git status': ('On branch main\nYour branch is up to date with \'origin/main\'.\n\nnothing to commit, working tree clean', 'clean working tree on main'),
    'node --version': ('v22.11.0', 'Node v22.11.0'), 'npm --version': ('10.9.0', 'npm 10.9.0'),
    'df -h /': ('Filesystem      Size  Used Avail Use% Mounted on\n/dev/root        78G   41G   37G  53% /', '53% of the disk used, 37G free'),
    'git branch --show-current': ('main', 'you are on main'), 'pwd': ('/home/runner/work/forgeclaw/forgeclaw', 'the repo root on the runner'),
    # the runner checks out one commit (shell-exec.yml, depth 1): -1 is all git log can show there without a fetch
    'git log --oneline -1': ('339cfa4 nexus: Qwen writes the text answers', 'the latest commit is 339cfa4, "nexus: Qwen writes the text answers"'),
    'ls src': ('App.tsx\ncomponents\nhooks\nlib\nmain.tsx\nutils', 'App.tsx, components, hooks, lib, main.tsx, utils'),
    'uname -a': ('Linux runner 6.8.0-1017-azure #20-Ubuntu SMP x86_64 GNU/Linux', 'a Linux x86_64 runner'),
    'git rev-parse --short HEAD': ('339cfa4', 'HEAD is 339cfa4'),
    'whoami': ('runner', 'the runner user'), 'nproc': ('4', '4 CPUs'), 'python3 --version': ('Python 3.12.3', 'Python 3.12.3'),
    'npx tsc --version': ('Version 5.6.3', 'TypeScript 5.6.3'), 'date -u': ('Sat Dec  6 14:02:11 UTC 2026', 'Sat Dec 6, 14:02 UTC'),
    'git stash list': ('', 'no stashes'), 'git remote -v': ('origin\thttps://github.com/DeviousDevv303/forgeclaw (fetch)\norigin\thttps://github.com/DeviousDevv303/forgeclaw (push)', 'origin is DeviousDevv303/forgeclaw'),
    'free -h': ('               total        used        free\nMem:            15Gi       6.1Gi       8.9Gi', '8.9Gi of 15Gi memory free'),
    'git diff --stat': ('', 'no uncommitted changes'), 'ls nexus-llm': ('README.md\ncurriculum\neval\nintake\ntrain', 'README.md, curriculum, eval, intake, train'),
}
SLOT = 'QQCMD'  # a placeholder voice() never lowercases or misspells, so the command reaches the prompt exactly


def shell_route(rng):
    cmd = pick(rng, sorted(SHELL_OUT))
    out, said = SHELL_OUT[cmd]
    if rng.random() < 0.4:
        q = pick(rng, [f'shell: {cmd}', f'${cmd}', f'!{cmd}', f'/shell {cmd}'])
    else:
        q = voice(rng, pick(rng, [f'run {SLOT}', f'Run `{SLOT}` in the shell.', f'run {SLOT} in the shell', f'execute {SLOT}',
                                  f'check {SLOT}', f'what does {SLOT} say?', f'Run {SLOT} and tell me what it says.']), literal=True)
        q = q.replace(SLOT, cmd)
    return q, 'tool', [('shell_exec', {'command': cmd}, 'ok', shell_ok(rng, cmd, out))], 'verified', \
        f'Ran `{cmd}`: {said}.' if out else f'Ran `{cmd}`: no output, so {said}.'


def gap(rng):
    cmd = pick(rng, sorted(GAPS))
    if rng.random() < 0.25:
        q = f'/{cmd}'
    else:
        q = pick(rng, [f'What does /{cmd} do?', f'Is there a /{cmd} command?', f'how do I use /{cmd}', f'/{cmd} isn\'t working',
                       f'what\'s the /{cmd} command for', f'type /{cmd}', f'run /{cmd}', f'does /{cmd} work here?',
                       f'what happened to /{cmd}', f'Why doesn\'t /{cmd} do anything?'])
        q = voice(rng, q, literal=True)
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
if SWARM and SWARM_USAGE:
    FAMILIES.append(Family('swarm_howto', ('swarm', 'syntax'), (), swarm_howto))
if INTUITION:
    FAMILIES.append(Family('intuition_howto', ('intuition', 'syntax'), (), intuition_howto))
if QWEN:
    FAMILIES.append(Family('qwen_howto', ('qwen', 'syntax'), (), qwen_howto))
