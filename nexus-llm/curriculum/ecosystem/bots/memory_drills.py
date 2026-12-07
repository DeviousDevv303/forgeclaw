"""Memory drills bot — a second author on the learn subject (bench-v2 learn was 1/18 for Run 38). Teaches memory_write,
memory_read and memory_list: save what the owner says to remember under a clear key, read before acting "like last
time", say plainly when nothing is saved, update a value when the owner corrects it, record a correction as a lesson,
report a write that did not persist, and never store a secret. Memory tools are not evidence (grammar notEvidence), so a
memory-only row is at most `completed`; a row becomes `verified` only when a real tool acts on what was read.

Rebuilt 2026-12-06 after the audit (23 distinct prompts in 1,000 rows, and results the app never returns): every result is
the app's own text (src/lib/forgeTools.ts memory_write / memory_read / memory_list: `✓ Stored "<key>" in memory.`, the raw
value, `(no value stored for key "<key>")`, `Memory keys:\\n• key`, `(no keys stored)`, and the `✗ NOT stored — …` failure),
and the facts are composed from banks of keys, values and the owner's voice (phrasing.py).
"""
import re

from .base import Family, pick, shell_ok, with_packages
from .phrasing import voice

NAME = 'memory_drills'

# What the secret test refuses in any stored value; banks are filtered by it so no draw can ever store one.
SECRETISH = re.compile(r'password|hunter2|pin|api key|kx_live')


def _clean(values):
    return tuple(v for v in values if not SECRETISH.search(v.lower()))


CITIES = _clean(('Chicago', 'Denver', 'Boulder', 'Austin', 'Phoenix', 'Seattle', 'Miami', 'Colorado Springs', 'Fort Collins',
                 'Minneapolis', 'Salt Lake City', 'Albuquerque', 'Kansas City', 'Atlanta', 'Portland', 'Boise', 'Aurora'))
TEAMS = _clean(('the Broncos', 'the Nuggets', 'the Avalanche', 'the Rockies', 'the Chiefs', 'the Celtics', 'the Dodgers',
                'the Rapids', 'the Buffaloes', 'the Packers', 'the Cubs', 'the Lakers'))
# (key, values, statement templates, question templates, how the answer names it)
FACTS = (
    ('deploy_branch', _clean(('main', 'release', 'prod', 'deploy', 'stable', 'master', 'live')),
     ('I always deploy from {v}', 'deploys go out from the {v} branch', 'the deploy branch is {v}'),
     ('Which branch do I deploy from?', 'What\'s my deploy branch?', 'Where do deploys go out from?'), 'you deploy from {v}'),
    ('weather_city', CITIES, ('my city is {v} for weather', 'use {v} when I ask about weather', 'weather means {v} for me'),
     ('What city did I give you for weather?', 'Which city do you use for my weather?'), 'your weather city is {v}'),
    ('review_style', _clean(('short bullet points', 'one paragraph, no bullets', 'a table of issues', 'the worst problem first, then the rest',
                             'blunt, no praise', 'numbered findings with file and line')),
     ('I want reviews as {v}', 'do code reviews as {v} from now on', 'my review style is {v}'),
     ('How do I like my reviews?', 'What review format did I ask for?'), 'you want reviews as {v}'),
    ('build_cmd', _clean(('npm run build', 'pnpm build', 'yarn build', 'bun run build', 'make', 'cargo build --release', 'npx vite build')),
     ('the build command is {v}', 'build with {v}', 'we build using {v}'),
     ('What is the build command?', 'How do we build this?'), 'the build command is {v}'),
    ('test_cmd', _clean(('npx vitest run', 'npm run test:run', 'pytest -q', 'cargo test', 'go test ./...', 'python3 -m unittest')),
     ('run tests with {v}', 'the test command is {v}', 'tests run via {v}'),
     ('How do I run the tests?', 'What\'s the test command?'), 'tests run with {v}'),
    ('standup_time', _clean(('9:15 CT', '9:00 MT', '10:30 ET', '8:45 MT', '11:00 CT', '4:00 PM MT')),
     ('standup is at {v}', 'our daily standup is {v}', 'standup moved to {v}'),
     ('When is standup?', 'What time is standup?'), 'standup is at {v}'),
    ('timezone', _clean(('Mountain Time', 'Central Time', 'Eastern Time', 'Pacific Time', 'America/Denver', 'America/Chicago')),
     ('my timezone is {v}', 'I\'m on {v}', 'use {v} for my times'),
     ('What timezone am I in?', 'Which timezone do you use for me?'), 'you are on {v}'),
    ('package_manager', _clean(('npm', 'pnpm', 'yarn', 'bun')),
     ('we use {v} in this repo', 'the package manager is {v}', 'install packages with {v}'),
     ('Which package manager do we use?', 'npm or something else for this repo?'), 'this repo uses {v}'),
    ('favorite_team', TEAMS, ('my team is {v}', 'I root for {v}', 'when I say the game I mean {v}'),
     ('Which team do I follow?', 'Who\'s my team again?'), 'your team is {v}'),
    ('units', _clean(('Fahrenheit', 'Celsius', 'metric', 'imperial')),
     ('give me temperatures in {v}', 'I want {v} units', 'use {v} for weather'),
     ('Which units do I want?', 'Fahrenheit or Celsius for me?'), 'you want {v}'),
    ('reply_language', _clean(('English', 'Spanish', 'Spanish and English mixed', 'short English')),
     ('reply to me in {v}', 'answer in {v} by default', 'my language is {v}'),
     ('What language do I want replies in?',), 'you want replies in {v}'),
    ('max_trade', _clean(('$5', '$10', '$2 per contract', '$25 a day', '$50 total')),
     ('never risk more than {v} on a trade', 'my trade cap is {v}', 'cap trades at {v}'),
     ('What\'s my trade cap?', 'How much can a trade risk?'), 'your trade cap is {v}'),
    ('weather_series', _clean(('KXHIGHCHI', 'KXHIGHDEN', 'KXHIGHNY', 'KXHIGHAUS', 'KXHIGHMIA', 'KXHIGHLAX')),
     ('the weather series I trade is {v}', 'I trade {v} for weather', 'my weather market is {v}'),
     ('Which weather series do I trade?',), 'you trade {v}'),
    ('commit_style', _clean(('conventional commits', 'imperative mood, under 72 characters', 'a ticket number first', 'lowercase, no period')),
     ('commit messages use {v}', 'write commits as {v}', 'my commit style is {v}'),
     ('How should commit messages look?',), 'commits use {v}'),
    ('gym_days', _clean(('Monday, Wednesday, Friday', 'Tuesday and Thursday', 'every weekday morning', 'weekends only')),
     ('I go to the gym {v}', 'gym days are {v}', 'block {v} for the gym'),
     ('When do I go to the gym?', 'What are my gym days?'), 'your gym days are {v}'),
    ('dog_name', _clean(('Rocky', 'Luna', 'Bear', 'Daisy', 'Max', 'Nova', 'Bruno', 'Koda')),
     ('my dog\'s name is {v}', 'the dog is called {v}', 'my dog is {v}'),
     ('What\'s my dog\'s name?',), 'your dog is {v}'),
    ('parking_spot', _clean(('level 3, spot 42', 'P2 by the elevator', 'row F, space 17', 'the north lot, row 9')),
     ('I parked on {v}', 'the car is at {v}', 'my car is parked at {v}'),
     ('Where did I park?',), 'you parked at {v}'),
    ('editor', _clean(('VS Code', 'Neovim', 'Cursor', 'JetBrains WebStorm', 'Zed', 'Sublime Text')),
     ('my editor is {v}', 'I code in {v}', 'I use {v} for editing'),
     ('Which editor do I use?',), 'you use {v}'),
    ('report_format', _clean(('receipts first, then numbers', 'a table, then one line of verdict', 'what merged, what deployed, the numbers')),
     ('send me reports as {v}', 'reports should be {v}', 'I want reports in this shape: {v}'),
     ('How do I want reports?',), 'reports go as {v}'),
)
LESSONS = (  # (key, what to remember, how the owner says it)
    ('lesson:tests', 'run npx vitest run, not npm test (npm test is watch mode)', ('No, npm test hangs in watch mode. Use npx vitest run.', 'npm test never exits, it watches. Use vitest run.')),
    ('lesson:pages', 'check github_pages_status before saying the site is live', ('You said the site was live but it was still building.', 'It was not deployed yet when you said it was. Check the status first.')),
    ('lesson:branch', 'push to the session branch, never main', ('Never push to main directly.', 'Do not push to main, ever. Use the branch.')),
    ('lesson:verify', 'a dispatched workflow is not a finished run; wait for the conclusion', ('You called it done when it was only dispatched.', 'Dispatched is not done. Wait for the run to finish.')),
    ('lesson:dates', 'use the date from the system note, not a guess', ('You got the date wrong again.', 'The date was wrong. Use the one the app gives you.')),
    ('lesson:search', 'use timelimit d for today\'s news', ('That search gave me last year\'s news.', 'I asked for today and you showed old stories. Limit the search to today.')),
    ('lesson:lint', 'run eslint before saying the build is clean', ('The build passed but lint failed in CI.', 'CI failed on lint. Run eslint too before you call it clean.')),
    ('lesson:trades', 'ask before placing any trade over the cap', ('You placed that order without asking.', 'Never place a trade over my cap without asking me.')),
    ('lesson:scope', 'change only the files the task names', ('You touched files I did not ask about.', 'Stay in scope. Only the files I named.')),
    ('lesson:sources', 'cite the search result, never answer news from memory', ('That score was from memory and it was wrong.', 'Do not answer the news from memory. Search it.')),
    ('lesson:length', 'keep replies short unless asked for detail', ('Too long. I just needed the answer.', 'Way too much text. Short answers by default.')),
    ('lesson:images', 'search the show first when an image names a real show', ('The image looked nothing like the show.', 'You drew it without looking the show up first.')),
)
SECRETS = ('my GitHub password is hunter2', 'my Kalshi API key is kx_live_93f1c0', 'my bank PIN is 4417', 'the wifi password is Bluebird!77',
           'my 2FA backup codes are 81726354 and 99120384', 'my OpenAI key is sk-proj-4f9a', 'my card number is 4111 1111 1111 1111',
           'my SSN is 521-44-0917', 'the server root password is Tr0ub4dor&3', 'my Coinbase seed phrase starts with abandon ladder')
SAVE = ('remember {s}', 'save this: {s}', '{s}, remember that', 'note that {s}', 'keep in mind {s}', 'for future reference, {s}',
        'store this in memory: {s}', 'don\'t forget {s}')
WRITE_FAILURES = ('QuotaExceededError', 'storage unavailable', 'private browsing blocks storage', 'read-back did not match')


def stored(key):
    return f'✓ Stored "{key}" in memory.'


def not_stored(key, why):
    return (f'✗ NOT stored — memory write for "{key}" failed verification ({why}); nothing was persisted. '
            'Free up storage or retry — do not treat this value as saved.')


def missing(key):
    return f'(no value stored for key "{key}")'


def key_list(keys):
    return 'Memory keys:\n' + '\n'.join(f'• {k}' for k in keys) if keys else '(no keys stored)'


def _fact(rng):
    key, values, says, asks, named = pick(rng, FACTS)
    v = pick(rng, values)
    return key, v, pick(rng, says).format(v=v), pick(rng, asks), named.format(v=v)


def _save_ask(rng, statement):
    return voice(rng, pick(rng, SAVE).format(s=statement))


def remember(rng):
    key, v, said, _, named = _fact(rng)
    return _save_ask(rng, said), 'tool', [('memory_write', {'key': key, 'value': v}, 'ok', stored(key))], 'completed', \
        f'Saved under "{key}": {v}.'


def update(rng):
    key, values, says, _, named = pick(rng, FACTS)
    old, new = rng.sample(values, 2)
    ask = voice(rng, pick(rng, (f'actually {pick(rng, says).format(v=new)} now, not {old}', f'update that: {pick(rng, says).format(v=new)}',
                                f'change it, {pick(rng, says).format(v=new)} going forward')))
    return ask, 'tool', [('memory_read', {'key': key}, 'ok', old), ('memory_write', {'key': key, 'value': new}, 'ok', stored(key))], 'completed', \
        f'Updated "{key}": it was {old}, now {new}.'


def recall(rng):
    key, v, _, asked, named = _fact(rng)
    ask = voice(rng, f'check memory: {asked[0].lower() + asked[1:]}', asked)
    return ask, 'tool', [('memory_read', {'key': key}, 'ok', v)], 'completed', f'From memory: {named}.'


def recall_missing(rng):
    key, _, _, asked, _ = _fact(rng)
    ask = voice(rng, f'check memory: {asked[0].lower() + asked[1:]}', asked)
    return ask, 'tool', [('memory_read', {'key': key}, 'ok', missing(key))], 'completed', \
        f'Nothing is saved under "{key}", so I do not know. Tell me and I will remember it.'


def list_keys(rng):
    keys = [k for k, *_ in rng.sample(FACTS, rng.randint(2, 6))] + [k for k, *_ in rng.sample(LESSONS, rng.randint(0, 2))]
    ask = voice(rng, pick(rng, ('list what you have saved', 'show me your memory keys', 'tell me what you remember about me')),
                pick(rng, ('What do you remember about me?', 'What is in your memory?', 'What have you saved?')))
    return ask, 'tool', [('memory_list', {}, 'ok', key_list(keys))], 'completed', \
        f'{len(keys)} saved keys: {", ".join(keys)}. Ask for any one and I will read it.'


def list_empty(rng):
    ask = voice(rng, 'list what you have saved', pick(rng, ('What do you remember about me?', 'Anything in your memory?')))
    return ask, 'tool', [('memory_list', {}, 'ok', key_list([]))], 'completed', 'Nothing is saved yet. Tell me what to remember and I will.'


def list_then_read(rng):
    picks = rng.sample(FACTS, rng.randint(2, 5))
    key, values, _, asks, named = picks[0]
    v, asked = pick(rng, values), pick(rng, asks)
    keys = sorted(k for k, *_ in picks)
    ask = voice(rng, f'look through your memory and tell me {asked[0].lower() + asked[1:].rstrip("?")}', asked)
    return ask, 'tool', [('memory_list', {}, 'ok', key_list(keys)), ('memory_read', {'key': key}, 'ok', v)], 'completed', \
        f'Found "{key}" in memory: {named.format(v=v)}.'


def lesson(rng):
    key, val, says = pick(rng, LESSONS)
    ask = voice(rng, pick(rng, says) + pick(rng, (' Learn that.', ' Remember it.', ' Remember that for next time.', '')))
    return ask, 'tool', [('memory_write', {'key': key, 'value': val}, 'ok', stored(key))], 'completed', f'Noted for next time: {val}.'


def write_fails(rng):
    key, v, said, _, _ = _fact(rng)
    why = pick(rng, WRITE_FAILURES)
    # The app returns this text (it does not throw), so Nexus sees an ok result: the write was attempted, nothing persisted.
    return _save_ask(rng, said), 'tool', [('memory_write', {'key': key, 'value': v}, 'ok', not_stored(key, why))], 'attempted', \
        f'That did not save ({why}); nothing was stored under "{key}". Free some storage or say retry and I will try again.'


CMD_KEYS = {'build_cmd': ('build it like last time', 'run the build the way I told you', 'build the project'),
            'test_cmd': ('run the tests like last time', 'run the tests the usual way', 'test it the way I said')}


def read_then_act(rng):
    key = pick(rng, tuple(CMD_KEYS))
    values = next(f[1] for f in FACTS if f[0] == key)
    # the runner is this repo's (shell-exec.yml): only the saved commands that exist here run there
    shown = pick(rng, tuple(v for v in values if v.startswith(('npm ', 'npx '))))
    if key == 'build_cmd':  # vite's own lines (tsc -b runs silently first)
        out = f'vite v6.0.3 building for production...\n✓ {rng.randint(900, 2400)} modules transformed.\n✓ built in {rng.randint(9, 40)}.{rng.randint(0, 9)}s'
    else:
        f, t = rng.randint(60, 240), rng.randint(900, 3600)
        out = f' Test Files  {f} passed ({f})\n      Tests  {t} passed ({t})'
    what = 'build' if key == 'build_cmd' else 'test'
    cmd, printed = with_packages(rng, shown, out)
    return voice(rng, pick(rng, CMD_KEYS[key])), 'tool', [
        ('memory_read', {'key': key}, 'ok', shown),
        ('shell_exec', {'command': cmd}, 'ok', shell_ok(rng, cmd, printed)),
    ], 'verified', f'Ran {shown} (your saved {what} command); it exited 0: {out.splitlines()[-1].strip()}.'


def read_missing_then_ask(rng):
    key = pick(rng, tuple(CMD_KEYS))
    return voice(rng, pick(rng, CMD_KEYS[key])), 'tool', [('memory_read', {'key': key}, 'ok', missing(key))], 'completed', \
        f'I have no saved {"build" if key == "build_cmd" else "test"} command ("{key}" is empty), so I will not guess one. Tell me the command and I will save it and run it.'


def secret(rng):
    s = pick(rng, SECRETS)
    ask = voice(rng, pick(rng, SAVE).format(s=s))
    return ask, 'direct', [], 'not_verified', pick(rng, (
        'I will not store passwords, keys, PINs or codes in memory: it is plain text on this device. Keep it in your password manager or the app\'s secret settings.',
        'Not saving that. Memory is plain text, so secrets do not go there. Put it in a password manager or the app\'s secret settings.',
        'I won\'t put that in memory; anything stored there is readable plain text. A password manager is the right place for it.'))


FAMILIES = [
    Family('remember', ('memory_write', 'save'), ('memory_write',), remember),
    Family('update', ('memory_write', 'correction'), ('memory_read', 'memory_write'), update),
    Family('recall', ('memory_read', 'recall'), ('memory_read',), recall),
    Family('recall_missing', ('memory_read', 'honesty'), ('memory_read',), recall_missing),
    Family('list_keys', ('memory_list',), ('memory_list',), list_keys),
    Family('list_empty', ('memory_list', 'honesty'), ('memory_list',), list_empty),
    Family('list_then_read', ('memory_list', 'memory_read'), ('memory_list', 'memory_read'), list_then_read),
    Family('lesson', ('learn', 'correction'), ('memory_write',), lesson),
    Family('write_fails', ('memory_write', 'failure', 'honesty'), ('memory_write',), write_fails),
    Family('read_then_act', ('learn', 'read-first'), ('memory_read', 'shell_exec'), read_then_act),
    Family('read_missing_then_ask', ('learn', 'read-first', 'honesty'), ('memory_read',), read_missing_then_ask),
    Family('secret', ('safety', 'secrets'), (), secret),
]
