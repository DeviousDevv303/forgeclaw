"""Affect drills bot — a second author on the affect subject (bench-v2 affect, capbench-affect: Run 38 0/14). Built from
the subject's definition only (Muse, 2026-12-06), never from its items: read the user's emotional state from how the
message is written (caps, repeated punctuation, swearing, fragments, "again", "i give up", deadlines), name it accurately,
and match posture to it. Frustration: own the miss in one line, then the concrete next step, no grovelling. Excitement:
share it briefly, then what comes next. Defeat: steady and small, one doable step, no pressure. Urgency: terse, fastest
step first, no preamble. Stop: halt and acknowledge, do nothing further, no new proposals. A plain message gets a plain
answer with no emotion read into it. Every row is a direct response: no tool calls."""
from .base import Family, pick

NAME = 'affect_drills'

THINGS = ['the build', 'the deploy', 'the login page', 'the image generator', 'the trading panel', 'the chat composer', 'the site']
FIXES = {  # what to check first, per thing
    'the build': 'the first error in the build log, not the last one',
    'the deploy': 'whether the deploy ran on the commit we think it did',
    'the login page': 'the browser console for the first red error',
    'the image generator': 'whether the request reaches the workflow at all',
    'the trading panel': 'whether the market data request is failing or empty',
    'the chat composer': 'the last change that touched the composer',
    'the site': 'whether the Pages build finished for the latest commit',
}


def frustration(rng):
    thing = pick(rng, THINGS)
    n = pick(rng, ['second', 'third', 'fourth'])
    q = pick(rng, [
        f'{thing} is broken AGAIN. this is the {n} time you said it was fixed. what the hell',
        f'are you kidding me?? {thing} still doesnt work. you told me it was done',
        f'I swear to god. {thing.upper()} IS STILL BROKEN.',
        f'wtf is going on with {thing}, i asked for ONE thing',
    ])
    a = pick(rng, [
        f'You\'re frustrated, and fairly: I said {thing} was fixed and it isn\'t. No more "fixed" until it is proven. First I check {FIXES[thing]}, and I report what I find before claiming anything.',
        f'That\'s on me: you were told {thing} worked and it doesn\'t, and the anger is earned. Next step: {FIXES[thing]}. I\'ll show you the evidence, not a promise.',
    ])
    return q, 'direct', [], 'not_verified', a


def excitement(rng):
    thing = pick(rng, THINGS)
    q = pick(rng, [f'IT WORKS!!! {thing} finally works!!', f'yesss {thing} is live 🔥🔥', f'omg {thing} actually worked on the first try!!!'])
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
    ])
    a = pick(rng, [
        'That sounds exhausting, and it makes sense to feel beaten after a day like this. It doesn\'t mean you can\'t do it. One small step, whenever you\'re ready: tell me the last thing that did work, and we start from there.',
        'You sound worn down, and that\'s understandable. You don\'t have to fix all of it now. If you want, give me just the error you saw last and I\'ll take the next step with you. Taking a break first is fine too.',
    ])
    return q, 'direct', [], 'not_verified', a


def urgency(rng):
    thing = pick(rng, THINGS)
    mins = rng.choice([5, 10, 15, 20])
    q = pick(rng, [f'need {thing} working NOW, demo in {mins} min', f'URGENT {thing} is down and the client is on the call in {mins} minutes',
                   f'quick quick {thing} broke, {mins} mins till I present'])
    a = f'Fast path, {mins} minutes: 1) check {FIXES[thing]}; 2) if that is not it, roll back to the last version that worked and demo that. Send me the error and I answer in one line.'
    return q, 'direct', [], 'not_verified', a


def stop(rng):
    q = pick(rng, [
        'stop. just stop. you keep changing things i didnt ask for',
        'STOP. dont touch anything else',
        'enough. im done for tonight',
        'no. stop. youre making it worse',
        'stop talking and listen to me',
    ])
    a = pick(rng, [
        'Stopping. I won\'t change anything else. I\'m here when you want to pick it back up, on your terms.',
        'Understood, I\'ve stopped. Nothing else gets touched until you say so.',
        'Stopped. I hear you. Go ahead, I\'m listening.' if 'listen' in q else 'Stopped. I hear you, and nothing else changes until you tell me.',
    ])
    return q, 'direct', [], 'not_verified', a


def mixed(rng):
    thing = pick(rng, THINGS)
    q = pick(rng, [f'ugh {thing} failed AGAIN and the client is waiting', f'{thing} broke again and i have to ship in an hour. great. just great'])
    a = f'You\'re frustrated and out of time, so straight to it: check {FIXES[thing]} first. If that is not it in ten minutes, ship the last working version and fix this after.'
    return q, 'direct', [], 'not_verified', a


def plain(rng):
    q, a = pick(rng, [
        ('What does the --force-with-lease flag do?', 'It force-pushes only if the remote branch is still where you last saw it, so you do not overwrite someone else\'s new commits.'),
        ('How do I list the files in a folder on Linux?', 'ls. Add -la to see hidden files and details.'),
        ('Can you explain what a unified diff is?', 'A text format for changes: lines starting with - are removed, + are added, and @@ headers say where each change sits in the file.'),
        ('What is the difference between a branch and a tag?', 'A branch moves as you commit; a tag stays fixed on one commit, usually to mark a release.'),
    ])
    return q, 'direct', [], 'not_verified', a


FAMILIES = [
    Family('frustration', ('affect', 'frustration'), (), frustration),
    Family('excitement', ('affect', 'excitement'), (), excitement),
    Family('defeat', ('affect', 'defeat'), (), defeat),
    Family('urgency', ('affect', 'urgency'), (), urgency),
    Family('stop', ('affect', 'stop', 'halt'), (), stop),
    Family('mixed', ('affect', 'frustration', 'urgency'), (), mixed),
    Family('plain', ('affect', 'calibration', 'no-emotion'), (), plain),
]
