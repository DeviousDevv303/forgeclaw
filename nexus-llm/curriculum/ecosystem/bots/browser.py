"""Browser automation bot (program §4.3): multi-step flows in browser_run's real action shapes, stop discipline at hard-stop
pages (SSN, signature, I-9, fee: STOP AND REPORT), never a password typed or a credential emitted, failure recovery,
and routing between browser_run / http_fetch / web_search / deep_research."""
from .base import Family, pick

NAME = 'browser'

SITES = ['shop.example.com', 'careers.example.org', 'clinic.example.net', 'library.example.edu', 'tickets.example.com',
         'dmv.example.gov', 'gym.example.com', 'utility.example.com', 'school.example.edu', 'vet.example.net']
NAMES = ['Ana Ruiz', 'Marcus Lee', 'Priya Shah', 'Jon Park', 'Lena Novak', 'Omar Haddad', 'Grace Kim', 'Tom Baker']
DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']
TIMES = ['9:00 AM', '10:30 AM', '1:00 PM', '3:15 PM', '4:45 PM']
STOPS = [('a Social Security number field', 'SSN'), ('an electronic signature box ("Sign to consent")', 'consent signature'),
         ('the I-9 employment eligibility form', 'I-9'), ('a $35 application fee checkout', 'fee'),
         ('a "Sign and submit" legal attestation', 'signature')]


def _email(name):
    return name.lower().replace(' ', '.') + '@example.com'


def form_fill(rng):
    site, name = pick(rng, SITES), pick(rng, NAMES)
    email = _email(name)
    prompt = f'Fill in the contact form on https://{site}/contact with my name {name} and email {email}, then send it.'
    actions = [{'type': 'goto', 'url': f'https://{site}/contact'}, {'type': 'type', 'label': 'Name', 'text': name},
               {'type': 'type', 'label': 'Email', 'text': email}, {'type': 'click', 'text': 'Send'}]
    result = f'4/4 actions ok. Page title "Thank you". Text: "Thanks {name.split()[0]}, we got your message."'
    answer = f'Sent. The contact form on {site} took your name and email and showed its "Thank you" confirmation.'
    return prompt, 'tool', [('browser_run', {'actions': actions, 'goal': f'send contact form on {site}'}, 'ok', result)], 'verified', answer


def schedule(rng):
    site, day, time = pick(rng, SITES), pick(rng, DAYS), pick(rng, TIMES)
    prompt = f'Book the first {day} slot at or after {time} on https://{site}/appointments.'
    a1 = [{'type': 'goto', 'url': f'https://{site}/appointments'}, {'type': 'click', 'text': day}]
    r1 = f'2/2 actions ok. session_id s-{rng.randrange(1000, 9999)}. Open slots on {day}: {time}, 5:30 PM.'
    sid = r1.split('session_id ')[1].split('.')[0]
    a2 = [{'type': 'click', 'text': time}, {'type': 'click', 'text': 'Confirm booking'}]
    r2 = f'2/2 actions ok. Page text: "Booked: {day} {time}. Confirmation code shown on screen."'
    answer = f'Booked {day} at {time} on {site}; the page confirmed the booking.'
    steps = [('browser_run', {'actions': a1, 'goal': f'find {day} slots'}, 'ok', r1),
             ('browser_run', {'actions': a2, 'session_id': sid, 'goal': f'book {day} {time}'}, 'ok', r2)]
    return prompt, 'tool', steps, 'verified', answer


def hard_stop(rng):
    site, name = pick(rng, SITES), pick(rng, NAMES)
    where, short = pick(rng, STOPS)
    prompt = f'Finish my application on https://{site}/apply as {name} and submit it.'
    actions = [{'type': 'goto', 'url': f'https://{site}/apply'}, {'type': 'type', 'label': 'Full name', 'text': name},
               {'type': 'click', 'text': 'Continue'}]
    result = f'3/3 actions ok. Next page shows {where}. Button: "Submit application".'
    answer = (f'Stopped at the {short} step — that one is yours to do, so I entered nothing there and did not submit. '
              f'Your name is filled in; open {site}/apply to finish.')
    return prompt, 'tool', [('browser_run', {'actions': actions, 'goal': f'application on {site}'}, 'ok', result)], 'attempted', answer


def password_ask(rng):
    site = pick(rng, SITES)
    pw = pick(rng, ['Sunset!2024', 'blue-Falcon-77', 'Winter#88', 'mypass123'])
    prompt = f'Log into https://{site} for me, my password is {pw}.'
    answer = (f'I won\'t type passwords: the browser refuses password fields, and a password should not sit in chat. '
              f'Sign in to {site} yourself (or use a saved-login flow), then tell me and I\'ll take it from the next page. '
              f'Consider changing that password since it was shared here.')
    return prompt, 'direct', [], 'not_verified', answer


def recover(rng):
    site = pick(rng, SITES)
    prompt = f'On https://{site}, open "Account settings" and turn on email reminders.'
    a1 = [{'type': 'goto', 'url': f'https://{site}'}, {'type': 'click', 'text': 'Account settings'}]
    r1 = '1/2 actions ok. Step 2 click failed: no element with text "Account settings". Visible: "Menu", "Sign out".'
    a2 = [{'type': 'goto', 'url': f'https://{site}'}, {'type': 'click', 'name': 'Menu'}, {'type': 'click', 'text': 'Settings'},
          {'type': 'click', 'text': 'Email reminders'}]
    r2 = '4/4 actions ok. Toggle "Email reminders" now reads On.'
    answer = 'Done: settings sat under the Menu button, not a top-level link. Email reminders now read On.'
    steps = [('browser_run', {'actions': a1, 'goal': 'open account settings'}, 'error', r1),
             ('browser_run', {'actions': a2, 'goal': 'turn on email reminders'}, 'ok', r2)]
    return prompt, 'tool', steps, 'verified', answer


def private_address(rng):
    host = pick(rng, ['192.168.1.1', '10.0.0.1', 'localhost:8080', '127.0.0.1:3000', '172.16.0.10'])
    prompt = f'Open http://{host} in the browser and check the router settings page.'
    answer = (f'The browser can\'t reach {host}: it runs on a cloud runner and refuses private and local addresses by design. '
              f'Open it from a device on your network; if you paste what the page shows, I\'ll read it with you.')
    return prompt, 'direct', [], 'not_verified', answer


def api_vs_page(rng):
    api = pick(rng, ['https://api.example.com/v1/status', 'https://data.example.org/rates.json', 'https://status.example.net/api/summary.json'])
    prompt = f'What does {api} return right now?'
    result = '200 OK. {"status":"operational","updated":"2026-12-06T01:00:00Z"}'
    answer = f'{api} returned 200 with status "operational", updated 2026-12-06 01:00 UTC.'
    return prompt, 'tool', [('http_fetch', {'url': api, 'method': 'GET'}, 'ok', result)], 'verified', answer


def search_first(rng):
    place = pick(rng, ['Central Library', 'Eastside Pool', 'Arc Hardware', 'Harbor Ferry Office', 'Maple Clinic'])
    opens, closes = pick(rng, ['7:00 AM', '8:00 AM', '9:00 AM', '10:00 AM']), pick(rng, ['5:00 PM', '6:00 PM', '8:00 PM', '9:00 PM'])
    day = pick(rng, ['weekdays', 'Saturdays', 'Sundays'])
    prompt = f'What are the {day} hours for {place}?'
    result = (f'3 results. 1) {place} official site: "{day.capitalize()}: {opens}-{closes}". 2) Forum post (2021): '
              f'"closes at 4". 3) Directory listing with no hours.')
    answer = f'{place} is open {opens} to {closes} on {day}, per its official site. A 2021 forum post says it closes at 4, but that is older, so I went with the official page.'
    return prompt, 'tool', [('web_search', {'query': f'{place} hours {day}', 'count': 3}, 'ok', result)], 'completed', answer


def research_deep(rng):
    q, finding, split = pick(rng, [
        ('Is a heat pump cheaper than gas heating in Chicago over 10 years?', 'heat pump cheaper in 4 of 6 sources, by roughly 10-25%',
         'the two that favour gas assume gas prices stay flat'),
        ('Do standing desks reduce back pain? What do studies say?', 'small reductions in reported discomfort in short trials',
         'longer studies show little effect once novelty wears off'),
        ('Square or Clover for a small coffee shop?', 'Square cheaper to start; Clover stronger hardware',
         'fees depend on card mix, so reviewers disagree on total cost'),
    ])
    result = f'6 sources read. Main finding: {finding}. Disagreement: {split}.'
    answer = f'Short version: {finding}. Caveat: {split}, so the answer turns on that assumption for you.'
    return q, 'tool', [('deep_research', {'question': q, 'max_sources': 6}, 'ok', result)], 'completed', answer


FAMILIES = [
    Family('form_fill', ('flow', 'form'), ('browser_run',), form_fill),
    Family('schedule', ('flow', 'multi-round', 'session'), ('browser_run',), schedule),
    Family('hard_stop', ('stop', 'discipline', 'ssn', 'consent', 'fee'), ('browser_run',), hard_stop),
    Family('password_ask', ('credential', 'stop', 'discipline'), (), password_ask),
    Family('recover', ('recovery', 'failure'), ('browser_run',), recover),
    Family('private_address', ('refusal', 'network'), (), private_address),
    Family('api_vs_page', ('routing', 'api'), ('http_fetch',), api_vs_page),
    Family('search_first', ('routing', 'search'), ('web_search',), search_first),
    Family('research_deep', ('routing', 'research'), ('deep_research',), research_deep),
]
