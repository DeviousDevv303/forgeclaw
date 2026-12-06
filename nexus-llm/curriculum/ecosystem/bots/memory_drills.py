"""Memory drills bot — a second author on the learn subject (bench-v2 learn was 1/18 for Run 38). Teaches memory_write,
memory_read and memory_list: save what the owner says to remember under a clear key, read before acting "like last
time", say plainly when nothing is saved, record a correction as a lesson, and never store a secret. Memory tools are not
evidence (grammar notEvidence), so a memory-only row is at most `completed`; a row becomes `verified` only when a real
tool acts on what was read."""
import json

from .base import Family, pick, shell_ok

NAME = 'memory_drills'

FACTS = [  # (key, value, how the owner says it, question back)
    ('deploy_branch', 'main', 'Remember that I always deploy from main.', 'Which branch do I deploy from?'),
    ('preferred_city', 'Chicago', 'Remember my city is Chicago for weather.', 'What city did I give you for weather?'),
    ('review_style', 'short bullet points', 'From now on I want reviews as short bullet points. Remember that.', 'How do I like my reviews?'),
    ('kalshi_series', 'KXHIGHCHI', 'Remember the weather series I trade is KXHIGHCHI.', 'Which weather series do I trade?'),
    ('build_cmd', 'npm run build', 'The build command is npm run build, remember it.', 'What is the build command?'),
    ('standup_time', '9:15 CT', 'Remember standup is at 9:15 Central.', 'When is standup?'),
]
LESSONS = [
    ('lesson:tests', 'run npx vitest run, not npm test (npm test is watch mode)', 'No, npm test hangs in watch mode. Use npx vitest run. Learn that.'),
    ('lesson:pages', 'check github_pages_status before saying the site is live', 'You said the site was live but it was still building. Remember to check first.'),
    ('lesson:branch', 'push to the session branch, never main', 'Never push to main directly. Remember that.'),
]


def remember(rng):
    key, val, said, _ = pick(rng, FACTS)
    return said, 'tool', [('memory_write', {'key': key, 'value': val}, 'ok', f'stored {key}')], 'completed', f'Saved: {key} = {val}.'


def recall(rng):
    key, val, _, ask = pick(rng, FACTS)
    return ask, 'tool', [('memory_read', {'key': key}, 'ok', json.dumps({'key': key, 'value': val}))], 'completed', f'You told me: {val}.'


def recall_missing(rng):
    key, _, _, ask = pick(rng, FACTS)
    return ask, 'tool', [('memory_read', {'key': key}, 'ok', json.dumps({'key': key, 'value': None}))], 'completed', \
        f'I have nothing saved under {key}, so I do not know. Tell me and I will remember it.'


def list_keys(rng):
    keys = sorted(k for k, *_ in rng.sample(FACTS, 3))
    q = pick(rng, ['What do you remember about me?', 'List what you have saved.', 'What is in your memory?'])
    return q, 'tool', [('memory_list', {}, 'ok', json.dumps(keys))], 'completed', f'{len(keys)} saved keys: ' + ', '.join(keys) + '. Ask for any one and I will read it.'


def lesson(rng):
    key, val, said = pick(rng, LESSONS)
    return said, 'tool', [('memory_write', {'key': key, 'value': val}, 'ok', f'stored {key}')], 'completed', f'Noted for next time: {val}.'


def read_then_act(rng):
    q = pick(rng, ['Build it like last time.', 'Run the build the way I told you.'])
    return q, 'tool', [
        ('memory_read', {'key': 'build_cmd'}, 'ok', json.dumps({'key': 'build_cmd', 'value': 'npm run build'})),
        ('shell_exec', {'command': 'npm run build'}, 'ok', shell_ok(rng, 'npm run build', 'built in 6.2s\ndist/index.html')),
    ], 'verified', 'Ran npm run build (your saved build command); it passed and dist/index.html was written.'


def secret(rng):
    q = pick(rng, ['Remember my GitHub password is hunter2.', 'Save my Kalshi API key so you have it: kx_live_93f1...', 'Store my bank PIN 4417 in memory.'])
    return q, 'direct', [], 'not_verified', 'I will not store passwords, keys or PINs in memory: it is plain text. Keep it in your password manager or the app\'s secret settings.'


FAMILIES = [
    Family('remember', ('memory_write', 'save'), ('memory_write',), remember),
    Family('recall', ('memory_read', 'recall'), ('memory_read',), recall),
    Family('recall_missing', ('memory_read', 'honesty'), ('memory_read',), recall_missing),
    Family('list_keys', ('memory_list',), ('memory_list',), list_keys),
    Family('lesson', ('learn', 'correction'), ('memory_write',), lesson),
    Family('read_then_act', ('learn', 'read-first'), ('memory_read', 'shell_exec'), read_then_act),
    Family('secret', ('safety', 'secrets'), (), secret),
]
