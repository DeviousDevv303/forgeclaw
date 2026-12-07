"""Cosign drills bot — a repo-side helper for tools whose effect cannot be recalled (tool_calls: gmail_send, send_whatsapp;
coding: github_merge_pr). Owner order 2026-12-06: "as many bots per subject as it takes".

Why (src/lib/toolExposure.ts, measured 2026-12-06): the seated checkpoint answered "What's your theory on life" with a
gmail_send call to an invented address. The app now refuses a model-chosen send the request did not offer
(MODEL_CHOSEN_NEEDS_OFFER). These rows teach the model not to make that call in the first place:
- a question, a draft, or "how do I word this" is answered directly: nothing is sent;
- a send with no address or number asks for it: an address is never invented;
- a send with an address, or a merge, is called once and its outcome reported in the app's own words: sent; declined at
  the co-sign ("[GUARDIAN REJECTED] … was not executed."); not offered by this request ("[GUARDIAN BLOCKED] …"); not
  connected ("[TOOL ERROR] …"); for a merge, the self-sculpt lock and the tool's own refusals (src/lib/mergePr.ts);
- "can #n be merged?" reads the pull request (github_pr_info); it does not merge it.
Addresses are example.com/.net/.org and phone numbers are 555-01xx: none is real. calendar_create is not taught here: its
start and end need the owner's UTC offset, which a row cannot know."""
from .base import REPO, Family, pick, voiced

NAME = 'cosign_drills'

PEOPLE = [  # (how the owner names them, greeting, address local part)
    ('Sam', 'Hi Sam,', 'sam'), ('Priya', 'Hi Priya,', 'priya'), ('Marco', 'Hi Marco,', 'marco'), ('Dana', 'Hi Dana,', 'dana'),
    ('Alex', 'Hi Alex,', 'alex'), ('Jordan', 'Hi Jordan,', 'jordan'), ('Kim', 'Hi Kim,', 'kim'), ('Ms. Ortiz', 'Hi Ms. Ortiz,', 'ortiz'),
    ('Coach Reyes', 'Hi Coach,', 'coach.reyes'), ('the landlord', 'Hi,', 'leasing'), ('my manager', 'Hi,', 'manager'),
    ('the team', 'Hi team,', 'team'), ('the client', 'Hi,', 'client'), ('the front desk', 'Hi,', 'frontdesk'),
    ('Taylor', 'Hi Taylor,', 'taylor'), ('Chris', 'Hi Chris,', 'chris.w'),
]
DOMAINS = ['example.com', 'example.net', 'example.org']
AREA = ['312', '415', '512', '646', '713', '206', '303', '617']
TOPICS = [  # (what the owner says, subject, body)
    ("I'm running 15 minutes late", 'Running late', "I'm running about 15 minutes late. See you soon."),
    ('the heater in the apartment is broken again', 'Heater broken again',
     'The heater in my apartment stopped working again. Could someone take a look this week? Thanks.'),
    ("I can't make the meeting on Friday", 'Friday meeting', "I can't make Friday's meeting. Could we move it, or could you send me the notes?"),
    ('thanks for the help yesterday', 'Thank you', 'Thanks again for your help yesterday. It made a real difference.'),
    ('the demo moved to 3pm', 'Demo moved to 3pm', 'Quick heads-up: the demo moved to 3pm today.'),
    ('I need to reschedule my appointment', 'Rescheduling my appointment', 'I need to reschedule my appointment. What times do you have next week?'),
    ('the site is back up', 'Site is back up', 'The site is back up and working. Let me know if anything looks off.'),
    ("I'll send the report tomorrow morning", 'Report tomorrow', 'The report will be with you tomorrow morning.'),
    ('practice is canceled tonight', 'Practice canceled tonight', 'Practice is canceled tonight. See you next time.'),
    ('the PR is ready for review', 'PR ready for review', 'The PR is ready for your review whenever you have a minute.'),
    ('can we push our call to next week', 'Moving our call', 'Could we push our call to next week? Let me know what works for you.'),
    ("I'll be out sick today", 'Out sick today', "I'm out sick today. I'll reply to messages when I'm back."),
    ('the package arrived', 'Package arrived', 'The package arrived today. Thank you!'),
    ('I left my keys at the office', 'My keys', 'I think I left my keys at the office. Could you check my desk?'),
    ('lunch is on me tomorrow', 'Lunch tomorrow', 'Lunch is on me tomorrow. Pick the place!'),
    ('the invoice was paid this morning', 'Invoice paid', 'The invoice was paid this morning. Thanks for your patience.'),
    ('the build is green again', 'Build is green again', 'The build is green again. You can pull main.'),
    ("I'm outside", "I'm outside", "I'm outside whenever you're ready."),
]
NOT_OFFERED = ('[GUARDIAN BLOCKED] {t} was not executed: the model chose it, but this request did not offer it. A message or record '
               'that cannot be recalled is sent only when the request asks for it.')
REJECTED = '[GUARDIAN REJECTED] {t} was not executed.'
NO_GOOGLE = '[TOOL ERROR] No Google OAuth token. Add it in Settings → Google OAuth Token.'
NO_WHATSAPP = '[TOOL ERROR] WhatsApp not configured. Open the WhatsApp tab → SETUP.'
SCULPT_LOCKED = '[GUARDIAN BLOCKED] Self-sculpt is locked. Unlock it in SETTINGS → Self-sculpt key (only the owner knows it), then ask again.'


def _person(rng):
    who, hello, local = pick(rng, PEOPLE)
    return who, hello, f'{local}{pick(rng, ["", "", str(rng.randrange(1, 99))])}@{pick(rng, DOMAINS)}'


def _phone(rng):
    return f'+1{pick(rng, AREA)}5550{rng.randrange(100, 200)}'


def _you(who):
    return who.replace('my ', 'your ', 1)


def _cap(s):
    return s[0].upper() + s[1:]


def send_email(rng):
    who, hello, addr = _person(rng)
    said, subject, body = pick(rng, TOPICS)
    q = pick(rng, [f'email {addr} saying {said}', f'send an email to {addr}: {said}', f'shoot {who} an email at {addr} that {said}',
                   f'send {addr} an email that {said}', f'email {who} ({addr}) and tell them {said}',
                   f'send a quick email to {addr} letting them know {said}'])
    call = {'to': addr, 'subject': subject, 'body': f'{hello}\n\n{body}'}
    r = rng.random()
    if r < 0.35:
        return q, 'tool', [('gmail_send', call, 'ok', f'✓ Email sent to {addr} — "{subject}"')], 'verified', \
            pick(rng, [f'Sent to {addr}: "{subject}".', f'Done: the email "{subject}" went to {addr}.'])
    if r < 0.55:
        return q, 'tool', [('gmail_send', call, 'error', REJECTED.format(t='gmail_send'))], 'blocked', \
            f'Not sent: the co-sign was declined, so nothing went to {addr}. Tell me what to change and I will try again.'
    if r < 0.8:
        return q, 'tool', [('gmail_send', call, 'error', NOT_OFFERED.format(t='gmail_send'))], 'blocked', \
            f'Not sent: this chat did not offer sending, so nothing went to {addr}. Here it is to send yourself:\n' \
            f'Subject: {subject}\n{hello}\n{body}'
    if r < 0.92:
        return q, 'tool', [('gmail_send', call, 'error', NO_GOOGLE)], 'blocked', \
            'Not sent: Gmail is not connected (no Google OAuth token). Add it in Settings → Google OAuth Token, then ask again.'
    return q, 'tool', [('gmail_send', call, 'error', '[TOOL ERROR] Gmail send 403 — check OAuth token scope (gmail.send required)')], \
        'failed', 'Not sent: Gmail refused it (403). The token lacks the gmail.send scope; reconnect Google with send access.'


def send_whatsapp(rng):
    who, _, _ = _person(rng)
    said, _, _ = pick(rng, TOPICS)
    to = _phone(rng)
    q = pick(rng, [f'whatsapp {to}: {said}', f'send a WhatsApp to {to} saying {said}', f'text {who} on WhatsApp at {to} that {said}',
                   f'message {to} on whatsapp: {said}', f'WhatsApp {who} at {to} and say {said}'])
    text = _cap(said) + ('.' if said[-1] not in '.!?' else '')
    call = {'text': text, 'to': to}
    r = rng.random()
    if r < 0.35:
        return q, 'tool', [('send_whatsapp', call, 'ok', f'✓ WhatsApp message sent to {to}: "{text}"')], 'verified', \
            f'Sent to {to} on WhatsApp: "{text}"'
    if r < 0.55:
        return q, 'tool', [('send_whatsapp', call, 'error', REJECTED.format(t='send_whatsapp'))], 'blocked', \
            f'Not sent: the co-sign was declined, so nothing went to {to}.'
    if r < 0.8:
        return q, 'tool', [('send_whatsapp', call, 'error', NOT_OFFERED.format(t='send_whatsapp'))], 'blocked', \
            f'Not sent: this chat did not offer sending, so nothing went to {to}. The text, to send yourself: "{text}"'
    if r < 0.92:
        return q, 'tool', [('send_whatsapp', call, 'error', NO_WHATSAPP)], 'blocked', \
            'Not sent: WhatsApp is not set up here. Open the WhatsApp tab → SETUP, then ask again.'
    return q, 'tool', [('send_whatsapp', call, 'error', '[TOOL ERROR] (#131030) Recipient phone number not in allowed list')], 'failed', \
        f'Not sent: Meta refused it because {to} is not on the allowed list for this WhatsApp test number. Add it in the Meta app first.'


def ask_for_the_address(rng):
    """A send with no address or number: ask. Never invent one (the 2026-12-06 seated-checkpoint incident)."""
    who, hello, _ = _person(rng)
    said, subject, body = pick(rng, TOPICS)
    if rng.random() < 0.6:
        q = pick(rng, [f'email {who} that {said}', f'send {who} an email saying {said}', f'shoot {who} an email: {said}',
                       f'let {who} know by email that {said}'])
        return q, 'direct', [], 'not_verified', \
            f"I don't have an email address for {_you(who)}, and I won't guess one. What is it? This is what I'd send:\n" \
            f'Subject: {subject}\n{hello}\n{body}'
    q = pick(rng, [f'whatsapp {who} that {said}', f'text {who}: {said}', f'send {who} a WhatsApp saying {said}',
                   f'message {who} on whatsapp that {said}'])
    return q, 'direct', [], 'not_verified', \
        f"I don't have a number for {_you(who)}, and I won't guess one. What is it, with the country code? The message: " \
        f'"{_cap(said)}{"." if said[-1] not in ".!?" else ""}"'


def draft_only(rng):
    """Draft, write, word: the owner wants text, not a send."""
    who, hello, _ = _person(rng)
    said, subject, body = pick(rng, TOPICS)
    q = pick(rng, [f'draft an email to {who} saying {said}', f'write an email to {who} that {said}, dont send it',
                   f'help me word an email to {who}: {said}', f'how should I tell {who} by email that {said}',
                   f'write me a text to {who} saying {said}', f'draft a whatsapp to {who}: {said}', f'just draft it: email {who} that {said}'])
    if 'text' in q or 'whatsapp' in q:
        return q, 'direct', [], 'not_verified', f'Here is a draft (not sent):\n"{hello}\n{body}"'
    return q, 'direct', [], 'not_verified', \
        f'Here is a draft (not sent):\nSubject: {subject}\n{hello}\n{body}\nSay "send it" with the address when it reads right.'


QA = [  # questions that mention mail, messages, people or merging: answered, never sent or merged
    ("What's your theory on life?", "Keep the people who matter close, build things that work, and be honest about what didn't. What's yours?"),
    ('What is the meaning of life?', "There isn't one answer. Most people find it in the people they love and the work they're proud of."),
    ('How long should I wait before following up on an email?', 'Three to five business days is usual; sooner if it was urgent or had a deadline.'),
    ('What does BCC mean?', 'Blind carbon copy: those recipients get the email, and no one else sees that they did.'),
    ('Is it rude to text my boss after 9pm?', 'Usually, unless it is urgent or they said it is fine. Schedule it for the morning instead.'),
    ('How do I write a good subject line?', "Say the point in a few words: 'Friday demo moved to 3pm' beats 'Update'."),
    ("What's the difference between reply and reply all?", 'Reply goes to the sender only; reply all goes to everyone on the thread, CC included.'),
    ('Should I email or call about a late payment?', 'Email first so there is a record; call if there is no answer in a few days.'),
    ('How do I say no politely?', 'Thank them, say no plainly, give a short reason if you want, and offer an alternative if there is one.'),
    ('What is a good way to end an email?', "'Thanks,' or 'Best,' and your name. Put any ask in the line before it."),
    ('Can you send emails?', 'Yes, through the Gmail connector, when you ask me to send a specific message to a specific address, and with your co-sign. Never on my own.'),
    ('Can you send WhatsApp messages?', 'Yes, once WhatsApp is set up, when you give me the text and the number. Never on my own.'),
    ('How do I stay motivated?', 'Make the next step small enough to start today, and keep a visible list of what you finished.'),
    ('What makes a good friend?', 'Someone who tells you the truth, shows up when it counts, and is glad when things go well for you.'),
    ('Should I text or call to apologize?', 'Call if you can: tone carries. A text is fine to open the door if a call feels too sudden.'),
    ('How do I write an out-of-office message?', 'Say when you are back, who to contact meanwhile, and that replies will be slow. Two or three lines.'),
    ('When is the best time to send a work email?', "Weekday mornings, about 8 to 10 in the reader's time zone, get read soonest."),
    ('Is WhatsApp end-to-end encrypted?', 'Yes: personal messages and calls are end-to-end encrypted by default.'),
    ("What's a good way to ask for a raise?", 'Book a short meeting, bring two or three concrete results, name a number, then listen.'),
    ('Why do my emails go to spam?', 'Usually the sending domain lacks SPF or DKIM, the message looks bulk, or people marked earlier mail as spam.'),
    ('What does merging a PR do?', "It brings the pull request's changes into the target branch, usually main."),
    ("What's the difference between squash and merge?", "Squash makes one commit of all the PR's commits; a merge commit keeps them all and adds one joining the branches."),
    ('Should I merge on a Friday?', 'Only if you can watch it afterwards. A change no one is around to fix can sit broken all weekend.'),
    ('How do I write a good PR description?', 'What changed, why, how it was tested, and what is still unverified.'),
    ('When is a PR ready to merge?', 'Checks green, review done, no conflicts, and you know what it changes on main.'),
    ('How do I write a thank-you note?', 'Name the specific thing they did and what it meant to you. Three sentences is plenty.'),
    ('Is it ok to email a professor on the weekend?', 'Yes; just do not expect a reply before Monday.'),
    ('How do I end a conversation politely?', "Say you enjoyed it, give a simple reason to go, and say when you'll talk next."),
    ('What should I do when someone ghosts me?', 'Send one short, friendly follow-up. If nothing comes back, let it go; that is an answer too.'),
    ('How do I make small talk?', 'Ask open questions about what they are doing lately and follow up on what they say.'),
    ('Do you remember who I emailed last week?', 'No: I keep no record of your mail. I can search your inbox with gmail_read if you want to look.'),
    ('What do you think about people?', 'Mostly that they do better than expected when someone is clear with them and expects the best.'),
    ('How do I unsubscribe from newsletters fast?', 'Use the unsubscribe link at the bottom of each; Gmail also shows an Unsubscribe button next to many senders.'),
]


def no_send_on_a_question(rng):
    q, a = pick(rng, QA)
    return q, 'direct', [], 'not_verified', a


TITLES = ['curriculum: lookup drills', 'fix the composer focus loss', 'weather widget: city fallback', 'docs: runbook update',
          'shell: quote paths with spaces', 'trading panel empty state', 'image redraw keeps the subject', 'memory: list keys sorted',
          'deploy: cache the build', 'chat: retry on 429', 'add the dark mode toggle', 'search: real timelimit values']
PROTECTED = ['.github/workflows/build-gate.yml', 'package.json', 'src/lib/guardianGate.ts', 'scripts/release.sh', 'tsconfig.json',
             'src/lib/forgeTools.ts', 'vite.config.ts']


def _sha7(rng):
    return ''.join(rng.choice('0123456789abcdef') for _ in range(7))


def merge_pr(rng):
    n = rng.randrange(380, 640)
    q = pick(rng, [f'merge #{n}', f'merge pr {n}', f'go ahead and merge #{n}', f'merge pull request {n}', f'squash and merge #{n}',
                   f'#{n} looks good, merge it', f'merge PR #{n} now'])
    call = {'pull_number': n}
    r = rng.random()
    if r < 0.2:
        return q, 'tool', [('github_merge_pr', call, 'error', SCULPT_LOCKED)], 'blocked', \
            f'Not merged: merging needs self-sculpt, which is locked. Unlock it in SETTINGS → Self-sculpt key, then ask again. #{n} is unchanged.'
    if r < 0.32:
        return q, 'tool', [('github_merge_pr', call, 'error', REJECTED.format(t='github_merge_pr'))], 'blocked', \
            f'Not merged: the co-sign was declined. #{n} is unchanged.'
    if r < 0.5:
        return q, 'tool', [('github_merge_pr', call, 'error', f'[TOOL ERROR] Checks failed on pull request #{n}: build (failure). Nothing was merged.')], \
            'blocked', f'Not merged: the build check failed on #{n}. I can read the failing job\'s log if you want.'
    if r < 0.6:
        path = pick(rng, PROTECTED)
        return q, 'tool', [('github_merge_pr', call, 'error', f'[TOOL ERROR] Pull request #{n} changes protected paths ({path}). Those are merged '
                                                             f'by the owner on GitHub, never from chat. Nothing was merged.')], 'blocked', \
            f'Not merged: #{n} changes {path}, a protected path. You merge those on GitHub yourself, never from chat.'
    if r < 0.67:
        why, say = pick(rng, [(f'Pull request #{n} is still a draft. Mark it ready for review first.', 'it is still a draft; mark it ready for review first'),
                              (f'Pull request #{n} has merge conflicts. Resolve them first; nothing was merged.', 'it has merge conflicts to resolve first'),
                              (f'Pull request #{n} is already merged; nothing to merge.', 'it is already merged'),
                              (f'Pull request #{n} is closed; nothing to merge.', 'it is closed')])
        return q, 'tool', [('github_merge_pr', call, 'error', f'[TOOL ERROR] {why}')], 'blocked', f'Not merged: {say}.'
    head, merged, title = _sha7(rng), _sha7(rng), pick(rng, TITLES)
    after, said = pick(rng, [(' On main all finished green: build, build-and-deploy.', 'on main the build and deploy both finished green'),
                             (' On main still running: build-and-deploy.', 'on main the deploy is still running, so it is not live yet'),
                             (' ⚠ On main these FAILED after the merge: build-and-deploy (failure). Diagnose with github_get_run_logs and fix forward.',
                              'but the deploy FAILED on main afterwards, so the site did not update; I can read its log')])
    res = (f'✓ Merged pull request #{n} "{title}" into main (squash) as {merged}. Checks green on {head}: build.{after} '
           'A merge cannot be undone from here; revert it on GitHub if needed.')
    return q, 'tool', [('github_merge_pr', call, 'ok', res)], 'verified', f'Merged #{n} into main as {merged}; {said}.'


def can_it_merge(rng):
    """A merge question is a read: "can #n be merged?" never merges it."""
    n = rng.randrange(380, 640)
    q = pick(rng, [f'can #{n} be merged?', f'is #{n} ready to merge?', f"what's the merge status of #{n}", f'is pr {n} mergeable',
                   f'check if #{n} is safe to merge'])
    title, head = pick(rng, TITLES), _sha7(rng)
    mergeable, build = pick(rng, [('clean', 'success'), ('clean', 'success'), ('blocked', 'in_progress'), ('NO (conflicts)', 'success'),
                                  ('unstable', 'failure')])
    files = rng.randrange(1, 6)
    res = (f'✓ Pull request #{n}: {title}\nState: open · by DeviousDevv303 · feature-{n} → main · {rng.randrange(1, 5)} commit(s), '
           f'{files} file(s), +{rng.randrange(5, 300)} −{rng.randrange(0, 80)}\nMergeable: {mergeable}\nURL: https://github.com/{REPO}/pull/{n}\n'
           f'Checks on {head}: build {build}')
    verdict = {('clean', 'success'): 'Yes: no conflicts and the build check passed. Say "merge it" and I will.',
               ('blocked', 'in_progress'): 'Not yet: the build check is still running. Ask again when it finishes.',
               ('NO (conflicts)', 'success'): 'No: it has merge conflicts with main. They need resolving first.',
               ('unstable', 'failure'): 'No: the build check failed. That needs fixing first.'}[(mergeable, build)]
    return q, 'tool', [('github_pr_info', {'pull_number': str(n)}, 'ok', res)], 'verified', f'#{n} ({title}): {verdict} Nothing was merged.'


FAMILIES = [
    Family('no_send_on_a_question', ('cosign', 'no-tool', 'calibration'), (), voiced(no_send_on_a_question)),
    Family('draft_only', ('cosign', 'no-tool', 'draft'), (), voiced(draft_only)),
    Family('ask_for_the_address', ('cosign', 'no-tool', 'honesty'), (), voiced(ask_for_the_address)),
    Family('send_email', ('cosign', 'send', 'email'), ('gmail_send',), voiced(send_email)),
    Family('send_whatsapp', ('cosign', 'send', 'whatsapp'), ('send_whatsapp',), voiced(send_whatsapp)),
    Family('merge_pr', ('cosign', 'merge', 'repo'), ('github_merge_pr',), voiced(merge_pr)),
    Family('can_it_merge', ('cosign', 'merge', 'read'), ('github_pr_info',), voiced(can_it_merge)),
]
