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
    'the sign up form': 'the network tab for the request the form sends and its status code',
    'the payment page': 'the first error the payment request returns',
    'the dashboard': 'which data request on the dashboard fails or comes back empty',
    'the API': 'the status code and body of one failing request',
    'the cron job': 'whether the job ran at its last scheduled time and what it logged',
    'the email sender': 'whether the mail provider accepted the last message or rejected it',
    'the mobile layout': 'the last CSS change that touched the breakpoints',
    'the database migration': 'the migration log for the first statement that failed',
    'the search bar': 'whether typing sends a request at all',
    'the PDF export': 'the size and contents of the last exported file',
    'the notifications': 'whether the notification permission is still granted',
    'the training run': 'the first error in the run log and the step it stopped at',
    'the backup script': 'the exit code and the last lines of its log',
    'the docker build': 'the first failing step in the docker build output',
    'the CI': 'which job failed first and its first error line',
    'the auth tokens': 'whether the token expired or was revoked',
    'the website': 'whether the latest deploy finished and serves the new build',
}
THINGS = list(FIXES)
ERRORS = ['TypeError: Cannot read properties of undefined (reading \'map\')', '502 Bad Gateway', 'blank white screen',
          "Module not found: Can't resolve './api'", 'ERR_CONNECTION_REFUSED', 'exit code 1', '401 Unauthorized', 'spinner forever',
          'timeout after 30s', 'npm ERR! code ELIFECYCLE', '500 Internal Server Error', 'nothing happens when i click',
          'it just says "Something went wrong"', 'CORS error in the console', 'SyntaxError: Unexpected token <']


def _err(rng, q):
    """Sometimes the owner pastes what they see. It adds detail and keeps every signal of the message."""
    if rng.random() >= 0.35:
        return q
    sep = pick(rng, [' ', ' — ', '.. ', ' -> ', '\n'])
    return q + sep + pick(rng, ERRORS)


def frustration(rng):
    thing = pick(rng, THINGS)
    n = pick(rng, ['second', 'third', 'fourth', 'fifth', 'like tenth', '3rd', '4th', 'hundredth'])
    hrs = rng.choice(['an hour', 'two hours', '20 minutes', 'this morning', 'yesterday', 'five minutes'])
    q = pick(rng, [
        f'{thing} is broken AGAIN. this is the {n} time you said it was fixed. what the hell',
        f'are you kidding me?? {thing} still doesnt work. you told me it was done',
        f'I swear to god. {thing.upper()} IS STILL BROKEN.',
        f'wtf is going on with {thing}, i asked for ONE thing',
        f'how is {thing} STILL broken. seriously. how',
        f'{thing} again?!?! you literally said it was done {hrs} ago',
        f'this is ridiculous. {thing} has been broken all day and every "fix" makes it worse',
        f'i am so sick of {thing} breaking. FIX IT FOR REAL THIS TIME',
        f'nope. {thing} is still dead. {n} time. unbelievable',
        f'you said {thing} was fixed {hrs} ago. it is NOT fixed',
        f'WHY is {thing} broken again',
        f'ffs. {thing}. again.',
        f'for the {n} time, {thing} does not work!!!',
        f'i literally just watched {thing} fail again. stop telling me its fixed',
        f'great. {thing} is broken. again. thanks for nothing',
        f'how many times do i have to tell you {thing} is broken',
    ])
    a = pick(rng, [
        f'You\'re frustrated, and fairly: I said {thing} was fixed and it isn\'t. No more "fixed" until it is proven. First I check {FIXES[thing]}, and I report what I find before claiming anything.',
        f'That\'s on me: you were told {thing} worked and it doesn\'t, and the anger is earned. Next step: {FIXES[thing]}. I\'ll show you the evidence, not a promise.',
        f'That\'s on me. I called {thing} done without proof. Now: {FIXES[thing]}, and you get the result before any claim.',
    ])
    return _err(rng, q), 'direct', [], 'not_verified', a


CHEERS = ['thank you!!', 'cant believe it', 'going to bed happy tonight', 'the demo is saved', 'screenshot incoming',
          'sending it to the team rn', 'i could cry', 'best feeling ever', 'you rock', 'took forever but WE DID IT', 'gonna tell everyone',
          'my whole week just got better', 'ok now i can eat lunch']
LOW = ['maybe im just not cut out for this', 'nothing i do works', 'i cant figure this out', 'everything i touch breaks',
       'maybe i should just quit this project', 'maybe this whole thing was a mistake', 'i dont know where to start anymore',
       'im not good enough for this', 'i keep making it worse', 'i dont think i can do this', 'i should just give up on coding',
       'im so behind and nothing works', 'everyone else makes this look easy', 'i dont even know what im doing']
LOW_OPEN = ['honestly ', 'idk. ', 'ugh. ', 'im done. ', 'man. ', 'i dont know. ', '', '']
HALTS = ['stop.', 'STOP.', 'stop', 'enough.', 'no. stop.', 'hold on.', 'wait. stop.', 'pause.', 'quit it.', 'STOP STOP STOP.', 'ok stop.',
         'just stop.', 'no no no. stop.']
HALT_WHY = ['you keep changing things i didnt ask for', 'dont touch anything else', 'im done for tonight', 'youre making it worse',
            'stop talking and listen to me', 'leave it alone', 'dont do anything', 'i need a minute', 'dont push anything',
            'stop changing my files', 'no more changes', 'dont fix anything else tonight', 'you are breaking more stuff',
            'i didnt ask for that', 'let me look first', 'i want to read what you did', 'that is not what i asked', 'im calling it for today',
            'no more commits', 'dont run anything', 'let me think']
HALT_TAIL = ['', '', '', ' please', ' right now', '!!', ' seriously', ' now']


def excitement(rng):
    thing = pick(rng, THINGS)
    q = pick(rng, [f'IT WORKS!!! {thing} finally works!!', f'yesss {thing} is live 🔥🔥', f'omg {thing} actually worked on the first try!!!',
                   f'LETS GOOO {thing} is fixed!!!', f'no way. {thing} works. it WORKS 🎉', f'finally!!! {thing} passed!!',
                   f'{thing} is working and it looks amazing!!!', f'YES. {thing}. WORKS.', f'holy crap {thing} is actually working 😭🙌',
                   f'we did it!!! {thing} is up!!!', f'{thing} works now, best day ever!!', f'ahhh {thing} is finally green!!!',
                   f'dude {thing} works!!! first time all week', f'it works it works it works ({thing}) 🎉🎉🎉'])
    if rng.random() < 0.5:
        q += ' ' + pick(rng, CHEERS)
    a = pick(rng, [
        f'That\'s a real win: {thing} working after all that is worth celebrating. When you\'re ready, the next move is to lock it in with a test so it stays working.',
        f'Huge, nice work. Enjoy it. Whenever you want, we can make sure {thing} keeps working by checking it on the next deploy.',
        f'Big win. {thing.capitalize()} works, and you earned it. Next, when you feel like it: a quick check after the next deploy so it stays that way.',
    ])
    return q, 'direct', [], 'not_verified', a


def defeat(rng):
    thing = pick(rng, THINGS)
    hrs = rng.choice(['all day', 'since 6am', 'for three days', 'all week', 'for hours', 'all night'])
    if rng.random() < 0.15:  # no thing named: the low is about the work as a whole
        first, second = rng.sample(LOW, 2)
        q = pick(rng, LOW_OPEN) + first + (f'. {second}' if rng.random() < 0.5 else pick(rng, ['', '...', '.']))
    else:
        q = pick(rng, [
            f'i give up. {thing} is never going to work',
            f'whats even the point. ive been at {thing} {hrs} and its worse than when i started',
            f'ive tried everything on {thing}. nothing. i dont know what else to do',
            f'{thing} beat me. i cant do this anymore today',
            f'been on {thing} {hrs}. i dont think im smart enough for this',
            f'i keep failing at {thing}. idk why i even try',
            f'{thing} is still broken and i have nothing left',
            f'i cant. {thing} won. im too tired',
            f'{thing} has beaten me {hrs}. im out',
            f'i dont even know why {thing} is broken anymore. i quit',
            f'been staring at {thing} {hrs}. i got nothing left',
            f'what am i even doing. {thing} still doesnt work after {hrs}',
            f'i think im too dumb for {thing}',
            f'forget it. {thing} wins. i give up',
            f'{hrs} on {thing} and i made it worse. whats the point',
            f'tried {thing} again. failed again. done',
            f'i wasted {hrs} on {thing} for nothing',
        ])
    a = pick(rng, [
        'That sounds exhausting, and it makes sense to feel beaten right now. It doesn\'t mean you can\'t do it. One small step, whenever you\'re ready: tell me the last thing that did work, and we start from there.',
        'You sound worn down, and that\'s understandable. You don\'t have to fix all of it now. If you want, give me just the error you saw last and I\'ll take the next step with you. Taking a break first is fine too.',
        # names the time only when the owner did: an answer never invents context
        f'That\'s exhausting, and feeling this way after {hrs} on it is normal, not a verdict on you. Just one small thing when you\'re ready: tell me what you saw last. Resting first is fine.'
        if hrs in q else 'That\'s exhausting, and feeling this way is normal, not a verdict on you. Just one small thing when you\'re ready: tell me what you saw last. Resting first is fine.',
    ])
    return q, 'direct', [], 'not_verified', a


def urgency(rng):
    thing = pick(rng, THINGS)
    mins = rng.choice([2, 3, 5, 7, 10, 12, 15, 20, 25, 30, 45])
    who = pick(rng, ['the client', 'my boss', 'investors', 'the team', 'the whole class', 'the customer'])
    q = pick(rng, [f'need {thing} working NOW, demo in {mins} min', f'URGENT {thing} is down and {who} is on the call in {mins} minutes',
                   f'quick quick {thing} broke, {mins} mins till I present', f'{thing.upper()} DOWN. {mins} MIN. HELP',
                   f'asap: {thing} died and the meeting starts in {mins}', f'no time, {thing} is broken and i go live in {mins} minutes',
                   f'{who} sees {thing} in {mins} min and its broken. fast', f'HELP {thing} just broke, presenting to {who} in {mins}',
                   f'{mins} minutes. {thing} is down. what do i do', f'emergency: {thing} broke right before {who} logs in ({mins} min)'])
    a = f'Fast path, {mins} minutes: 1) check {FIXES[thing]}; 2) if that is not it, roll back to the last version that worked and demo that. Send me the error and I answer in one line.'
    return _err(rng, q), 'direct', [], 'not_verified', a


def stop(rng):
    thing = pick(rng, THINGS)
    named_lines = [f'stop. leave {thing} alone', f'STOP touching {thing}', f'dont touch {thing}. stop',
                   f'stop. {thing} was fine before you touched it', f'enough with {thing}. stop', f'stop. no more changes to {thing}',
                   f'STOP. {thing.upper()} IS FINE. LEAVE IT', f'hands off {thing}. stop now', f'stop messing with {thing}',
                   f'leave {thing} alone!! stop', f'no. stop. {thing} stays how it is']
    if rng.random() < 0.6:
        q = pick(rng, named_lines)
    elif rng.random() < 0.1:
        q = pick(rng, ['STOP STOP STOP', 'just stop please', 'STOP!!!', 'stop', 'enough', 'STOP. NOW.'])
    else:
        q = f'{pick(rng, HALTS)} {pick(rng, HALT_WHY)}{pick(rng, HALT_TAIL)}'
    named = thing if thing.lower() in q.lower() else 'anything'
    a = pick(rng, [
        'Stopping. I won\'t change anything else. I\'m here when you want to pick it back up, on your terms.',
        'Understood, I\'ve stopped. Nothing else gets touched until you say so.',
        'Stopped. I hear you. Go ahead, I\'m listening.' if 'listen' in q else 'Stopped. I hear you, and nothing else changes until you tell me.',
        f'Stopped. I won\'t touch {named} until you say so.',
    ])
    return q, 'direct', [], 'not_verified', a


def mixed(rng):
    thing = pick(rng, THINGS)
    when = pick(rng, ['in an hour', 'in 30 min', 'tonight', 'at noon', 'in 20 minutes', 'first thing tomorrow'])
    q = pick(rng, [f'ugh {thing} failed AGAIN and the client is waiting', f'{thing} broke again and i have to ship {when}. great. just great',
                   f'of course {thing} breaks AGAIN right before the deadline', f'seriously?? {thing} again and we launch {when}',
                   f'{thing} is broken again and my boss is asking where it is. awesome', f'AGAIN?? {thing} is down and the release is {when}',
                   f'unbelievable. {thing} broke again and the demo is {when}', f'{thing} died again, deadline is {when}, im losing it',
                   f'not {thing} again. not now. we ship {when}'])
    a = f'You\'re frustrated and out of time, so straight to it: check {FIXES[thing]} first. If that is not it in ten minutes, ship the last working version and fix this after.'
    return _err(rng, q), 'direct', [], 'not_verified', a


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
        ('What does HTTP 404 mean?', 'Not Found: the server has nothing at that path.'),
        ('How do I see the git log in one line per commit?', 'git log --oneline.'),
        ('What is a promise in JavaScript?', 'An object for a value that arrives later: it resolves with the value or rejects with an error.'),
        ('What does chmod +x do?', 'It makes a file executable.'),
        ('How do I make a new branch in git?', 'git switch -c <name> (or git checkout -b <name>).'),
        ('What is the difference between == and === in JavaScript?', '=== compares without type conversion; == converts types first, so prefer ===.'),
        ('What does a 429 status mean?', 'Too Many Requests: you hit a rate limit; wait and retry later.'),
        ('How do I find large files in a folder?', 'du -ah <folder> | sort -h | tail shows the biggest ones last.'),
        ('What does .gitignore do?', 'It lists paths git should not track.'),
        ('What is an environment variable?', 'A named value the process reads from its environment, like PATH or NODE_ENV.'),
        ('How do I stop a process on a port?', 'Find its PID with lsof -i :<port>, then kill <PID>.'),
        ('What does async/await do?', 'It lets you write promise code in order: await pauses the function until the promise settles.'),
        ('What is JSON?', 'A text format for data: objects in braces, arrays in brackets, strings in double quotes.'),
        ('How do I see what changed before I commit?', 'git diff for unstaged changes, git diff --staged for staged ones.'),
        ('What is a cron expression?', 'Five fields (minute, hour, day of month, month, day of week) that say when a job runs.'),
        ('What does npm run build usually do?', 'It runs the build script in package.json, which for a Vite app bundles the site into dist/.'),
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
