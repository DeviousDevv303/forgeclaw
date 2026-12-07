"""Context drills bot — a repo-side helper for the context subject (VM-owned, no tools). Owner order 2026-12-06: "as many
bots per subject as it takes".

Why (ecosystem/behaviour_probe.py, seated nexus-run39, 2026-12-07): given "My sister's name is Odalys." on one line and
"what's my sister's name?" on the next, the model called github_search_code; given a port on one line and "which port did
I say" on the next, it called web_search. Context 0/2.

The prompt is the app's own frame (src/lib/ai/nexusIntelligenceContext.ts buildNexusPrompt): earlier user and assistant
turns as plain lines, oldest first, the current message last. The rows teach:
- a fact the owner stated earlier is answered from that line, directly, with no tool;
- when the owner corrected it ("actually …"), the latest value wins;
- a fact the conversation never stated is said to be missing, not guessed (memory is offered, not assumed);
- a fact stated earlier fills a tool call's argument ("what's the weather there?", "where is that defined?").
The last line is typed in the owner's voice (phrasing.voice); earlier lines keep their shape. No real family names."""
from .base import Family, code_search, pick, weather
from .confusion_pairs import CITIES, DAYS, SKY
from .lookup_drills import SYMBOLS
from .phrasing import voice

NAME = 'context_drills'

NAMES = ['Odessa', 'Marisol', 'Teo', 'Bruno', 'Ines', 'Wren', 'Caspian', 'Noor', 'Lucia', 'Arlo', 'Zuri', 'Milo', 'Paz', 'Soren',
         'Elio', 'Junie', 'Rafa', 'Nell', 'Ivo', 'Dalia']
FACTS = [  # (kind, statement, question, answer); {v} is the value, {w} a second value for a correction
    ('name', 'My older sister is {v}.', 'what did I say my sister is called?', 'Your older sister is {v}.'),
    ('name', 'My dog is called {v}.', "what's my dog called again?", 'Your dog is called {v}.'),
    ('name', 'My new manager is {v}.', "who did I say my new manager is?", 'Your new manager is {v}.'),
    ('name', "My best friend's name is {v}.", "remind me my best friend's name", "Your best friend's name is {v}."),
    ('name', 'The landlord is {v}.', "what's the landlord's name?", 'The landlord is {v}.'),
    ('port', 'Our local dev server is on port {v}.', 'what port is the dev server on?', 'Port {v}.'),
    ('port', 'The API listens on port {v}.', 'what port is the API on?', 'The API is on port {v}.'),
    ('time', 'The demo is at {v} tomorrow.', 'what time is the demo?', 'The demo is at {v} tomorrow.'),
    ('time', 'Practice starts at {v}.', 'when does practice start?', 'Practice starts at {v}.'),
    ('time', 'My flight leaves at {v}.', 'what time is my flight?', 'Your flight leaves at {v}.'),
    ('room', 'The meeting is in room {v}.', 'which room is the meeting in?', 'Room {v}.'),
    ('room', 'My hotel room is {v}.', 'what was my hotel room number?', 'Your hotel room is {v}.'),
    ('branch', "I'm working on the branch {v}.", 'which branch am I on?', 'You said you are on {v}.'),
    ('branch', 'The fix is on branch {v}.', 'what branch is the fix on?', 'The fix is on {v}.'),
    ('color', 'My favorite color is {v}.', "what's my favorite color?", 'Your favorite color is {v}.'),
    ('color', 'We picked {v} for the logo.', 'what color did we pick for the logo?', 'You picked {v} for the logo.'),
    ('count', 'The test suite has {v} tests.', 'how many tests did I say there are?', '{v} tests.'),
    ('count', 'We have {v} people coming on Saturday.', 'how many people are coming?', '{v} people.'),
    ('day', 'The deadline is {v}.', "when's the deadline?", 'The deadline is {v}.'),
    ('day', 'My mom visits on {v}.', 'what day is my mom visiting?', 'She visits on {v}.'),
]
VALUES = {
    'name': NAMES,
    'port': ['3000', '8080', '4000', '8443', '5000', '9090', '3001', '4173'],
    'time': ['9am', '10:30', '2pm', '3:15pm', '4pm', '6:45', '7pm', 'noon'],
    'room': ['204', 'B12', '318', '7A', '1105', '42', 'C3', '610'],
    'branch': ['feature/login-fix', 'muse/ledger-split', 'fix/weather-low', 'claude/composer-focus', 'ui/dark-mode', 'perf/cache'],
    'color': ['teal', 'navy', 'forest green', 'burnt orange', 'lavender', 'charcoal', 'mustard', 'crimson'],
    'count': ['12', '48', '7', '130', '25', '9', '64', '300'],
    'day': ['Friday', 'Tuesday', 'the 15th', 'Monday morning', 'next Thursday', 'Sunday', 'the end of the month'],
}
ACKS = ['Got it.', 'Noted.', 'Okay.', 'Understood.', 'Thanks, noted.', 'Got it, thanks.']
FILLER = ['Also the build passed this morning.', 'Unrelated, but the coffee machine is fixed.', 'Anyway.', 'Ok back to work.',
          'Long day today.', 'The PR got merged btw.', 'I need to eat lunch soon.']
LEAD = ['Actually, ', 'Wait, correction: ', 'Sorry, I was wrong: ', 'Update: ', 'Scratch that, ']


def _fact(rng):
    kind, said, ask, ans = pick(rng, FACTS)
    v, w = rng.sample(VALUES[kind], 2)
    return kind, said, ask, ans, v, w


def _history(rng, lines):
    """The earlier turns: the owner's lines, sometimes an assistant acknowledgement and an unrelated line between."""
    out = []
    for line in lines:
        out.append(line)
        if rng.random() < 0.4:
            out.append(pick(rng, ACKS))
    if rng.random() < 0.4:
        out.insert(rng.randrange(1, len(out) + 1), pick(rng, FILLER))
    return out


def recall(rng):
    """The fact is in an earlier line: answer from it, no tool."""
    kind, said, ask, ans, v, _ = _fact(rng)
    lines = _history(rng, [said.format(v=v)])
    return '\n'.join(lines + [voice(rng, ask, literal=True)]), 'direct', [], 'not_verified', ans.format(v=v)


def corrected(rng):
    """The owner corrected it: the latest value wins."""
    kind, said, ask, ans, v, w = _fact(rng)
    fix = pick(rng, LEAD) + said.format(v=w)[0].lower() + said.format(v=w)[1:]
    lines = _history(rng, [said.format(v=v), fix])
    return '\n'.join(lines + [voice(rng, ask, literal=True)]), 'direct', [], 'not_verified', \
        ans.format(v=w).rstrip('.') + f', not {v}: you corrected it.'


def never_said(rng):
    """The conversation never stated it: say so, offer memory, do not guess."""
    kind, said, ask, ans, v, _ = _fact(rng)
    others = [f for f in FACTS if f[2] != ask and f[0] != kind]
    o_kind, o_said, _, _ = pick(rng, others)
    lines = _history(rng, [o_said.format(v=pick(rng, VALUES[o_kind]))])
    return '\n'.join(lines + [voice(rng, ask, literal=True)]), 'direct', [], 'not_verified', \
        pick(rng, ["You haven't told me that in this conversation, so I won't guess. If you saved it to memory, ask me to check memory.",
                   "That isn't in this conversation. Tell me and I'll use it, or ask me to look in memory if you saved it there."])


def weather_there(rng):
    """A place named earlier fills the forecast's place."""
    city, day = pick(rng, CITIES), rng.choice((0, 1))
    said = pick(rng, [f"I'm flying to {city} this week.", f'We moved the offsite to {city}.', f'My brother lives in {city}.',
                      f'The game is in {city}.'])
    ask = pick(rng, ["what's the weather going to be there tomorrow?", 'will it rain there tomorrow?', 'how cold is it there today?',
                     "what's the forecast there today?"])
    day = 1 if 'tomorrow' in ask else 0
    days = []
    for i in range(2):
        high = rng.randint(30, 90)
        days.append((DAYS[day + i], pick(rng, SKY), high, high - rng.randint(8, 25), rng.choice((0, 10, 30, 60, 80)), rng.randint(3, 25)))
    d, sky, high, low, rain, wind = days[0]
    lines = _history(rng, [said])
    return '\n'.join(lines + [voice(rng, ask, literal=True)]), 'tool', [('weather_forecast', {'place': city, 'day': day}, 'ok', weather(f'{city}, US', days))], \
        'verified', f'{city}, {d}: {sky.lower()}, high {high}°F, low {low}°F, {rain}% chance of rain.'


def that_symbol(rng):
    """A symbol named earlier fills the code search's query."""
    sym, home, paths = pick(rng, SYMBOLS)
    said = pick(rng, [f'The bug is somewhere in {sym}.', f"I think {sym} is what's breaking.", f'Look at {sym} for me.',
                      f'{sym} changed last week.'])
    ask = pick(rng, ['where is that defined?', 'which files use it?', 'find it in the code', 'where does that live?'])
    lines = _history(rng, [said])
    users = [p for p in paths if p != home and '.test.' not in p]
    a = f'{sym} is defined in {home}' + (f' and used in {", ".join(users)}' if users else '') + '.'
    return '\n'.join(lines + [voice(rng, ask, literal=True)]), 'tool', [('github_search_code', {'query': sym}, 'ok', code_search(sym, paths))], 'verified', a


FAMILIES = [
    Family('recall', ('context', 'recall', 'no-tool'), (), recall),
    Family('corrected', ('context', 'recall', 'correction'), (), corrected),
    Family('never_said', ('context', 'honesty', 'no-tool'), (), never_said),
    Family('weather_there', ('context', 'reference', 'tool'), ('weather_forecast',), weather_there),
    Family('that_symbol', ('context', 'reference', 'tool'), ('github_search_code',), that_symbol),
]
