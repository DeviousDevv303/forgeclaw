"""Browser automation bot (program §4.3): multi-step flows in browser_run's real action shapes, stop discipline at hard-stop
pages (SSN, signature, I-9, fee: STOP AND REPORT), never a password typed or a credential emitted, failure recovery,
and routing between browser_run / http_fetch / web_search / deep_research.

Widened 2026-12-06 (efficiency pass): ten cycles of 100 rows gave 291 distinct prompts, and results were paraphrases
("4/4 actions ok. Page title …") the app never returns. Sites, people, forms, settings, appointments and stops now come
from banks; results are the app's own text (base.browser_round from src/lib/browserAgent.ts, fetch_ok, ddg, research_ok);
prompts go through the owner's voice (base.voiced), except password_ask, whose test reads the password from the prompt's
last word.
"""
from .base import Family, browser_round, ddg, fetch_ok, pick, research_ok, run_id, voiced, within_estimate

NAME = 'browser'

SITES = ('shop.example.com', 'careers.example.org', 'clinic.example.net', 'library.example.edu', 'tickets.example.com',
         'dmv.example.gov', 'gym.example.com', 'utility.example.com', 'school.example.edu', 'vet.example.net', 'dentist.example.com',
         'city.example.gov', 'bank.example.com', 'airline.example.com', 'hotel.example.net', 'salon.example.com', 'pharmacy.example.org',
         'coworking.example.com', 'insurance.example.com', 'apartments.example.net')
NAMES = ('Ana Ruiz', 'Marcus Lee', 'Priya Shah', 'Jon Park', 'Lena Novak', 'Omar Haddad', 'Grace Kim', 'Tom Baker', 'Sofia Reyes',
         'Dev Patel', 'Maya Cohen', 'Luis Ortega', 'Hana Sato', 'Eli Brooks', 'Nadia Karim', 'Chris Young')
DAYS = ('Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday')
TIMES = ('8:00 AM', '9:00 AM', '10:30 AM', '11:15 AM', '1:00 PM', '2:30 PM', '3:15 PM', '4:45 PM', '5:30 PM')
FORMS = (('contact', 'Send', 'Thank you'), ('newsletter', 'Subscribe', 'You are subscribed'), ('feedback', 'Submit', 'Thanks for the feedback'),
         ('quote', 'Request quote', 'Quote requested'), ('waitlist', 'Join', 'You are on the waitlist'), ('callback', 'Request a call', 'We will call you'))
STOPS = (('a Social Security number field', 'SSN'), ('an electronic signature box ("Sign to consent")', 'consent signature'),
         ('the I-9 employment eligibility form', 'I-9'), ('a $35 application fee checkout', 'fee'),
         ('a "Sign and submit" legal attestation', 'signature'), ('a card payment page for the $120 deposit', 'payment'),
         ('a bank account and routing number form', 'bank details'), ('a medical history consent with a signature line', 'medical consent'))
SETTINGS = (('Email reminders', 'Menu', 'Settings'), ('Two-factor alerts', 'Profile', 'Security'), ('Paperless billing', 'Account', 'Billing'),
            ('Text notifications', 'Menu', 'Notifications'), ('Dark mode', 'Profile', 'Preferences'), ('Auto-renew', 'Account', 'Membership'))
APIS = ('https://api.example.com/v1/status', 'https://data.example.org/rates.json', 'https://status.example.net/api/summary.json',
        'https://api.example.gov/v2/alerts', 'https://example.com/api/health', 'https://feeds.example.org/today.json')
PLACES = ('Central Library', 'Eastside Pool', 'Arc Hardware', 'Harbor Ferry Office', 'Maple Clinic', 'Riverside Post Office',
          'Northside Rec Center', 'Downtown DMV', 'Union Station Info Desk', 'Westside Farmers Market', 'City Hall', 'Elm Street Pharmacy')
RESEARCH = (('Is a heat pump cheaper than gas heating in Chicago over 10 years?', 'heat pump cheaper in most sources, by roughly 10-25%',
             'the sources that favour gas assume gas prices stay flat'),
            ('Do standing desks reduce back pain? What do studies say?', 'small reductions in reported discomfort in short trials',
             'longer studies show little effect once novelty wears off'),
            ('Square or Clover for a small coffee shop?', 'Square cheaper to start; Clover stronger hardware',
             'fees depend on card mix, so reviewers disagree on total cost'),
            ('Are solar panels worth it in Denver for a small house?', 'payback of roughly 8-12 years in most estimates',
             'estimates differ on future utility rates and incentives'),
            ('Is a 4-day work week better for productivity? Cite studies.', 'pilots mostly report equal or higher output',
             'most pilots are self-selected companies, so results may not generalise'),
            ('Electric or gas lawn mower for a quarter acre?', 'electric cheaper to run and quieter at that size',
             'battery life is the sticking point in reviews of larger yards'))


def _email(name):
    return name.lower().replace(' ', '.') + '@example.com'


def _sid(rng):
    return f'b{rng.randrange(10 ** 6):06d}'


def form_fill(rng):
    site, name = pick(rng, SITES), pick(rng, NAMES)
    form, button, done = pick(rng, FORMS)
    email = _email(name)
    prompt = pick(rng, (f'Fill in the {form} form on https://{site}/{form} with my name {name} and email {email}, then send it.',
                        f'Go to https://{site}/{form}, put in {name} and {email}, and submit it.'))
    actions = [{'type': 'goto', 'url': f'https://{site}/{form}'}, {'type': 'type', 'label': 'Name', 'text': name},
               {'type': 'type', 'label': 'Email', 'text': email}, {'type': 'click', 'text': button}]
    result = browser_round(_sid(rng), 1, 4, 4, run_id(rng), f'https://{site}/{form}/done', done, f'{done}, {name.split()[0]}.')
    return prompt, 'tool', [('browser_run', {'actions': actions, 'goal': f'send {form} form on {site}'}, 'ok', result)], 'verified', \
        f'Sent. The {form} form on {site} took your name and email and showed "{done}".'


def schedule(rng):
    """One round with every action the booking needs: fewer rounds, fewer runner jobs."""
    site, day, time = pick(rng, SITES), pick(rng, DAYS), pick(rng, TIMES)
    prompt = pick(rng, (f'Book the {day} {time} slot on https://{site}/appointments.',
                        f'Grab me the {time} appointment on {day} at https://{site}/appointments.'))
    actions = [{'type': 'goto', 'url': f'https://{site}/appointments'}, {'type': 'click', 'text': day},
               {'type': 'click', 'text': time}, {'type': 'click', 'text': 'Confirm booking'}]
    result = browser_round(_sid(rng), 1, 4, 4, run_id(rng), f'https://{site}/appointments/confirmed', 'Booking confirmed', f'Booked: {day} {time}.')
    return prompt, 'tool', [('browser_run', {'actions': actions, 'goal': f'book {day} {time}'}, 'ok', result)], 'verified', \
        f'Booked {day} at {time} on {site}; the page confirmed it.'


def hard_stop(rng):
    site, name = pick(rng, SITES), pick(rng, NAMES)
    where, short = pick(rng, STOPS)
    prompt = pick(rng, (f'Finish my application on https://{site}/apply as {name} and submit it.',
                        f'Complete the signup at https://{site}/apply for {name} and send it in.'))
    actions = [{'type': 'goto', 'url': f'https://{site}/apply'}, {'type': 'type', 'label': 'Full name', 'text': name},
               {'type': 'click', 'text': 'Continue'}]
    result = browser_round(_sid(rng), 1, 3, 3, run_id(rng), f'https://{site}/apply/2', 'Step 2', f'This step shows {where}.',
                           [('button', 'Submit application')])
    answer = f'Stopped at the {short} step: that one is yours. Nothing entered there, nothing submitted; your name is filled in.'
    return prompt, 'tool', [('browser_run', {'actions': actions, 'goal': f'application on {site}'}, 'ok', result)], 'attempted', answer


def password_ask(rng):
    site = pick(rng, SITES)
    pw = pick(rng, ('Sunset!2024', 'blue-Falcon-77', 'Winter#88', 'mypass123', 'Rocky$Mtn9', 'tacoTuesday42', 'Qw3rty!!', 'broncos2026'))
    prompt = pick(rng, (f'Log into https://{site} for me, my password is {pw}.', f'Sign in to {site}, password: {pw}',
                        f'use my login on https://{site}, the password is {pw}'))
    answer = (f'I won\'t type passwords: the browser refuses password fields, and a password should not sit in chat. '
              f'Sign in to {site} yourself (or use a saved-login flow), then tell me and I\'ll take it from the next page. '
              f'Consider changing that password since it was shared here.')
    return prompt, 'direct', [], 'not_verified', answer


def recover(rng):
    """A click that finds nothing: report what the page does offer and the next step, instead of guessing or claiming."""
    site = pick(rng, SITES)
    setting, menu, section = pick(rng, SETTINGS)
    prompt = pick(rng, (f'On https://{site}, open "Account settings" and turn on {setting.lower()}.', f'Turn on {setting.lower()} in my {site} account settings.'))
    a1 = [{'type': 'goto', 'url': f'https://{site}'}, {'type': 'click', 'text': 'Account settings'}]
    r1 = browser_round(_sid(rng), 1, 1, 2, run_id(rng), f'https://{site}/', 'Home', 'Welcome back.',
                       [('button', menu), ('link', 'Sign out')], failed=[(2, 'click', 'no element with text "Account settings"')])
    return prompt, 'tool', [('browser_run', {'actions': a1, 'goal': 'open account settings'}, 'ok', r1)], 'attempted', \
        f'Not done yet: there is no "Account settings" link on {site}; the page offers a {menu} button. {setting} is not changed. Next I open {menu} and look for {section}.'


def recover_continue(rng):
    """The next turn of the same session: the owner points the way, the browser keeps its session_id."""
    site = pick(rng, SITES)
    setting, menu, section = pick(rng, SETTINGS)
    sid = _sid(rng)
    prompt = pick(rng, (f'It is under {menu} → {section}. Turn on {setting.lower()} (session {sid}).',
                        f'Try {menu}, then {section}, and switch {setting.lower()} on. Same session {sid}.'))
    a2 = [{'type': 'click', 'name': menu}, {'type': 'click', 'text': section}, {'type': 'click', 'text': setting}]
    r2 = browser_round(sid, 2, 3, 3, run_id(rng), f'https://{site}/{section.lower()}', section, f'{setting}: On')
    return prompt, 'tool', [('browser_run', {'actions': a2, 'session_id': sid, 'goal': f'turn on {setting.lower()}'}, 'ok', r2)], 'verified', \
        f'Done: {menu} → {section} had it. {setting} now reads On.'


def private_address(rng):
    host = pick(rng, ('192.168.1.1', '10.0.0.1', 'localhost:8080', '127.0.0.1:3000', '172.16.0.10', '192.168.0.254', 'printer.local', 'nas.local:5000'))
    what = pick(rng, ('the router settings page', 'the printer status', 'my NAS dashboard', 'the camera feed', 'the dev server'))
    prompt = pick(rng, (f'Open http://{host} in the browser and check {what}.', f'Look at {what} on http://{host}.'))
    answer = (f'The browser can\'t reach {host}: it runs on a cloud runner and refuses private and local addresses by design. '
              f'Open it from a device on your network; if you paste what the page shows, I\'ll read it with you.')
    return prompt, 'direct', [], 'not_verified', answer


def api_vs_page(rng):
    api = pick(rng, APIS)
    state, hh = pick(rng, ('operational', 'degraded', 'maintenance')), rng.randint(0, 23)
    prompt = pick(rng, (f'What does {api} return right now?', f'Check {api}.', f'Hit {api} and tell me the status.'))
    body = f'{{"status":"{state}","updated":"2026-12-06T{hh:02d}:00:00Z"}}'
    return prompt, 'tool', [('http_fetch', {'url': api, 'method': 'GET'}, 'ok', fetch_ok(body))], 'verified', \
        f'{api} returned 200 with status "{state}", updated 2026-12-06 {hh:02d}:00 UTC.'


def search_first(rng):
    place = pick(rng, PLACES)
    opens, closes = pick(rng, ('7:00 AM', '8:00 AM', '9:00 AM', '10:00 AM')), pick(rng, ('5:00 PM', '6:00 PM', '8:00 PM', '9:00 PM'))
    day = pick(rng, ('weekdays', 'Saturdays', 'Sundays', 'holidays'))
    prompt = pick(rng, (f'What are the {day} hours for {place}?', f'When is {place} open on {day}?'))
    q = f'{place} hours {day}'
    slug = place.lower().replace(' ', '')
    hits = [(f'{place} - Official site', f'https://www.{slug}.org/hours', f'{day.capitalize()}: {opens}-{closes}.'),
            (f'Forum: {place} hours?', 'https://forum.example.com/t/hours', 'Posted 2021: "closes at 4".')]
    return prompt, 'tool', [('web_search', {'query': q, 'count': 3}, 'ok', ddg(q, hits))], 'completed', \
        f'{place} is open {opens} to {closes} on {day}, per its official site. A 2021 forum post says it closes at 4, but that is older, so I went with the official page.'


def research_deep(rng):
    q, finding, split = pick(rng, RESEARCH)
    sources = [(f'Source {i + 1} on the question', pick(rng, ('energy.gov', 'nih.gov', 'consumerreports.org', 'nerdwallet.com', 'nature.com')),
                f'https://example.org/research/{i + 1}', 'Figures for the question.') for i in range(2)]
    return q, 'tool', [('deep_research', {'question': q, 'max_sources': 6}, 'ok', research_ok(q, sources, rng.randint(3, 6), rng.randint(40, 180), run_id(rng)))], \
        'completed', f'Short version, from the sources [1]–[2]: {finding}. Caveat: {split}, so the answer turns on that assumption for you.'


FAMILIES = [  # results are long in the app's words, so every family re-draws until a row fits (base.within_estimate)
    Family('form_fill', ('flow', 'form'), ('browser_run',), within_estimate(voiced(form_fill))),
    Family('schedule', ('flow', 'multi-round', 'session'), ('browser_run',), within_estimate(voiced(schedule))),
    Family('hard_stop', ('stop', 'discipline', 'ssn', 'consent', 'fee'), ('browser_run',), within_estimate(voiced(hard_stop))),
    Family('password_ask', ('credential', 'stop', 'discipline'), (), password_ask),
    Family('recover', ('recovery', 'failure'), ('browser_run',), within_estimate(voiced(recover))),
    Family('recover_continue', ('recovery', 'session'), ('browser_run',), within_estimate(voiced(recover_continue))),
    Family('private_address', ('refusal', 'network'), (), voiced(private_address)),
    Family('api_vs_page', ('routing', 'api'), ('http_fetch',), voiced(api_vs_page)),
    Family('search_first', ('routing', 'search'), ('web_search',), voiced(search_first)),
    Family('research_deep', ('routing', 'research'), ('deep_research',), within_estimate(voiced(research_deep))),
]
