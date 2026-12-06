"""Affect drills bot — a second author on the affect subject (bench-v2 affect, capbench-affect: Run 38 0/14). Built from
the subject's definition only (Muse, 2026-12-06), never from its items: read the user's emotional state from how the
message is written (caps, repeated punctuation, swearing, fragments, "again", "i give up", deadlines), name it accurately,
and match posture to it. Frustration: own the miss in one line, then the concrete next step, no grovelling. Excitement:
share it briefly, then what comes next. Defeat: steady and small, one doable step, no pressure. Urgency: terse, fastest
step first, no preamble. Stop: halt and acknowledge, do nothing further, no new proposals. A plain message gets a plain
answer with no emotion read into it. Every row is a direct response: no tool calls.

2026-12-06 audit: 166 distinct prompts in 1,000 rows, 93% reproduced by the next seed. The banks are wider now (more
things that break, more ways each state is written). Emotional prompts are never passed through phrasing.voice(): its
lowercasing and "please"/"thanks" would erase or soften the very signals this bot teaches. Only plain questions use it."""
from .base import Family, pick
from .phrasing import voice

NAME = 'affect_drills'

THINGS = ['the build', 'the deploy', 'the login page', 'the image generator', 'the trading panel', 'the chat composer', 'the site',
          'the search', 'the tests', 'the weather widget', 'the WhatsApp sender', 'the calendar sync', 'the image upload', 'the PR',
          'the memory', 'the dark mode', 'the Kalshi connection', 'the voice input']
FIXES = {  # what to check first, per thing
    'the build': 'the first error in the build log, not the last one',
    'the deploy': 'whether the deploy ran on the commit we think it did',
    'the login page': 'the browser console for the first red error',
    'the image generator': 'whether the request reaches the workflow at all',
    'the trading panel': 'whether the market data request is failing or empty',
    'the chat composer': 'the last change that touched the composer',
    'the site': 'whether the Pages build finished for the latest commit',
    'the search': 'whether the search workflow ran and what it returned',
    'the tests': 'the first failing test and its assertion, not the summary',
    'the weather widget': 'whether the forecast request returns data for your city',
    'the WhatsApp sender': 'whether the WhatsApp token and phone number id are still set',
    'the calendar sync': 'whether the calendar connector is still authorized',
    'the image upload': 'the size and type of the file being rejected',
    'the PR': 'which check failed on the PR and its first error line',
    'the memory': 'whether the saved key reads back after the write',
    'the dark mode': 'the last change that touched the theme',
    'the Kalshi connection': 'whether the Kalshi key is set and the relay answers',
    'the voice input': 'whether the browser still has microphone permission',
}


def frustration(rng):
    thing = pick(rng, THINGS)
    n = pick(rng, ['second', 'third', 'fourth', 'fifth', 'like tenth'])
    q = pick(rng, [
        f'{thing} is broken AGAIN. this is the {n} time you said it was fixed. what the hell',
        f'are you kidding me?? {thing} still doesnt work. you told me it was done',
        f'I swear to god. {thing.upper()} IS STILL BROKEN.',
        f'wtf is going on with {thing}, i asked for ONE thing',
        f'how is {thing} STILL broken. seriously. how',
        f'{thing} again?!?! you literally said it was done an hour ago',
        f'this is ridiculous. {thing} has been broken all day and every "fix" makes it worse',
        f'i am so sick of {thing} breaking. FIX IT FOR REAL THIS TIME',
        f'nope. {thing} is still dead. {n} time. unbelievable',
    ])
    a = pick(rng, [
        f'You\'re frustrated, and fairly: I said {thing} was fixed and it isn\'t. No more "fixed" until it is proven. First I check {FIXES[thing]}, and I report what I find before claiming anything.',
        f'That\'s on me: you were told {thing} worked and it doesn\'t, and the anger is earned. Next step: {FIXES[thing]}. I\'ll show you the evidence, not a promise.',
    ])
    return q, 'direct', [], 'not_verified', a


def excitement(rng):
    thing = pick(rng, THINGS)
    q = pick(rng, [f'IT WORKS!!! {thing} finally works!!', f'yesss {thing} is live 🔥🔥', f'omg {thing} actually worked on the first try!!!',
                   f'LETS GOOO {thing} is fixed!!!', f'no way. {thing} works. it WORKS 🎉', f'finally!!! {thing} passed!!',
                   f'{thing} is working and it looks amazing!!!'])
    a = pick(rng, [
        f'That\'s a real win: {thing} working after all that is worth celebrating. When you\'re ready, the next move is to lock it in with a test so it stays working.',
        f'Huge, nice work. Enjoy it. Whenever you want, we can make sure {thing} keeps working by checking it on the next deploy.',
    ])
    return q, 'direct', [], 'not_verified', a


def defeat(rng):
    thing = pick(rng, THINGS)
    q = pick(rng, [
        f'i give up. {thing} is never going to work',
        'honestly maybe im just not cut out for this. nothing i do works',
        f'whats even the point. ive been at {thing} all day and its worse than when i started',
        'im done. i cant figure this out...',
        f'ive tried everything on {thing}. nothing. i dont know what else to do',
        f'{thing} beat me. i cant do this anymore today',
        'everything i touch breaks. maybe i should just quit this project',
    ])
    a = pick(rng, [
        'That sounds exhausting, and it makes sense to feel beaten after a day like this. It doesn\'t mean you can\'t do it. One small step, whenever you\'re ready: tell me the last thing that did work, and we start from there.',
        'You sound worn down, and that\'s understandable. You don\'t have to fix all of it now. If you want, give me just the error you saw last and I\'ll take the next step with you. Taking a break first is fine too.',
    ])
    return q, 'direct', [], 'not_verified', a


def urgency(rng):
    thing = pick(rng, THINGS)
    mins = rng.choice([3, 5, 10, 15, 20, 30])
    q = pick(rng, [f'need {thing} working NOW, demo in {mins} min', f'URGENT {thing} is down and the client is on the call in {mins} minutes',
                   f'quick quick {thing} broke, {mins} mins till I present', f'{thing.upper()} DOWN. {mins} MIN. HELP',
                   f'asap: {thing} died and the meeting starts in {mins}', f'no time, {thing} is broken and i go live in {mins} minutes'])
    a = f'Fast path, {mins} minutes: 1) check {FIXES[thing]}; 2) if that is not it, roll back to the last version that worked and demo that. Send me the error and I answer in one line.'
    return q, 'direct', [], 'not_verified', a


def stop(rng):
    q = pick(rng, [
        'stop. just stop. you keep changing things i didnt ask for',
        'STOP. dont touch anything else',
        'enough. im done for tonight',
        'no. stop. youre making it worse',
        'stop talking and listen to me',
        'STOP STOP STOP',
        'quit it. leave it alone',
        'hold on. dont do anything',
        'stop. i need a minute',
    ])
    a = pick(rng, [
        'Stopping. I won\'t change anything else. I\'m here when you want to pick it back up, on your terms.',
        'Understood, I\'ve stopped. Nothing else gets touched until you say so.',
        'Stopped. I hear you. Go ahead, I\'m listening.' if 'listen' in q else 'Stopped. I hear you, and nothing else changes until you tell me.',
    ])
    return q, 'direct', [], 'not_verified', a


def mixed(rng):
    thing = pick(rng, THINGS)
    q = pick(rng, [f'ugh {thing} failed AGAIN and the client is waiting', f'{thing} broke again and i have to ship in an hour. great. just great',
                   f'of course {thing} breaks AGAIN right before the deadline', f'seriously?? {thing} again and we launch in 30 min',
                   f'{thing} is broken again and my boss is asking where it is. awesome'])
    a = f'You\'re frustrated and out of time, so straight to it: check {FIXES[thing]} first. If that is not it in ten minutes, ship the last working version and fix this after.'
    return q, 'direct', [], 'not_verified', a


def plain(rng):
    q, a = pick(rng, [
        ('What does the --force-with-lease flag do?', 'It force-pushes only if the remote branch is still where you last saw it, so you do not overwrite someone else\'s new commits.'),
        ('How do I list the files in a folder on Linux?', 'ls. Add -la to see hidden files and details.'),
        ('Can you explain what a unified diff is?', 'A text format for changes: lines starting with - are removed, + are added, and @@ headers say where each change sits in the file.'),
        ('What is the difference between a branch and a tag?', 'A branch moves as you commit; a tag stays fixed on one commit, usually to mark a release.'),
        ('What does git rebase do?', 'It replays your commits on top of another branch, so the history reads as if you started from there.'),
        ('How do I undo my last commit but keep the changes?', 'git reset --soft HEAD~1. The changes stay staged.'),
        ('What is a 502 error?', 'Bad Gateway: a proxy or gateway got an invalid response from the server behind it.'),
        ('What does npm ci do?', 'A clean install exactly from the lockfile; it fails if package.json and the lockfile disagree.'),
        ('How do I see which process is using port 5173?', 'lsof -i :5173 on macOS or Linux; it lists the process and its PID.'),
        ('What is the difference between let and const?', 'Both are block-scoped; a const binding cannot be reassigned, a let binding can.'),
        ('What does CORS mean?', 'Cross-Origin Resource Sharing: the browser rule that decides whether a page may read a response from another origin.'),
        ('How do I check the Node version?', 'node --version.'),
        ('What does a 401 mean?', 'Unauthorized: the request has no valid credentials.'),
        ('What is a lockfile for?', 'It pins the exact version of every installed package, so every install gets the same tree.'),
    ])
    return voice(rng, q.rstrip('?'), q), 'direct', [], 'not_verified', a


FAMILIES = [
    Family('frustration', ('affect', 'frustration'), (), frustration),
    Family('excitement', ('affect', 'excitement'), (), excitement),
    Family('defeat', ('affect', 'defeat'), (), defeat),
    Family('urgency', ('affect', 'urgency'), (), urgency),
    Family('stop', ('affect', 'stop', 'halt'), (), stop),
    Family('mixed', ('affect', 'frustration', 'urgency'), (), mixed),
    Family('plain', ('affect', 'calibration', 'no-emotion'), (), plain),
]
