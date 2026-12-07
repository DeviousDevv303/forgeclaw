"""Follow-up drills bot — a second author beside the VM's context bot. Owner report 2026-12-06: after "Make me an image of
smart dust high tech iots" and a photo of the picture he wanted ("This is what we were aiming for"), the next message
"Re render your version of it" carried no subject of its own, and Nexus answered with a garbled spawn_agent call. A
follow-up's subject lives in the conversation, not in the message.

The prompt of every row has the shape the app sends Nexus (nexusIntelligenceContext.buildNexusPrompt): the earlier turns,
one line each (user words, and assistant replies with the app's own notes removed, so a picture reply leaves no line),
then the new message last. The rows teach: carry the earlier subject into the call; apply a change to it; reuse the
earlier command for "again"; take a photo's description when the owner points at a photo; do not re-run on thanks; and
say so when there is nothing earlier to refer to."""
from .base import Family, image_ok, pick, shell_ok, voiced, with_packages
from .phrasing import voice

NAME = 'followup_drills'

SUBJECTS = [  # no subject is a substring of another (the tests find the subject in the first line)
    'smart dust high tech iots', 'a red fox in deep snow', 'a hexapod robot walking on Mars', 'a lighthouse in a storm',
    'a neon city street at night in the rain', 'a log cabin by a frozen lake', 'a koi pond seen from above',
    'a vintage motorcycle in a garage', 'the Chicago skyline at sunset', 'a glass greenhouse full of orchids',
    'a treehouse in a redwood forest', 'an astronaut fishing on the moon', 'a steampunk airship over London',
    'a bowl of ramen on a wooden table', 'a wolf howling under a full moon', 'a desert canyon at golden hour',
    'a cyberpunk samurai in the rain', 'an old library with floating books', 'a mountain village in the Alps',
    'a sailboat on a calm sea', 'a dragon sleeping on a pile of gold', 'a coffee shop on a rainy morning',
    'a futuristic solar farm', 'a jellyfish glowing in the deep ocean', 'a bonsai tree on a cliff edge',
    'a vintage diner on Route 66', 'a server room with blue lights', 'an owl perched on a mossy branch',
    'a retro arcade full of cabinets', 'a waterfall in a tropical jungle', 'a snowy train station at dawn',
    'a robot barista making coffee', 'a quantum computer in a clean lab', 'a hummingbird drinking from a flower',
    'a castle on a floating island', 'a muscle car in the desert', 'a cat sleeping on a laptop keyboard',
    'a sunflower field under a storm sky', 'a submarine exploring a coral reef', 'a medieval blacksmith at the forge',
]
ASKS = [  # instructions: voice() may put a lead or tail around them
    'Make me an image of {s}', 'draw {s}', 'Generate a picture of {s}', 'make a picture of {s}', 'Create an image of {s}',
    'Render {s}', 'Draw me {s}', 'make an image of {s}', 'Paint {s}', 'generate an image of {s}', 'Show me a picture of {s}',
    'Make art of {s}',
]
STATEMENTS = ['I want an image of {s}', 'I need a picture of {s}', 'picture of {s} please', 'image: {s}',
              'Can I get a picture of {s}?', 'Could you make an image of {s}?']
REDRAWS = ['Re render it', 'Re render your version of it', 'rerender it', 'redraw it', 'do it again', 'render it again',
           'make another one', 'regenerate it', 'try that again', 'make a new version', 'give me another version',
           'draw it again', 'generate it again', 'make me another', 'redo it', 'show me another take', 'run it again',
           'give me a different take on it', 'make another version of that']
REDRAW_BITS = ['again', 'one more time', 'another one', 'one more', 'again pls', 'another take?', 'new version?']
CHANGES = [  # (what the owner says, what it adds to the picture)
    ('make it at night', 'at night'), ('now in watercolor', 'watercolor painting'), ('add rain', 'in heavy rain'),
    ('same but from above', 'seen from directly above'), ('make it look more realistic', 'photorealistic, natural light'),
    ('make it darker and moodier', 'dark moody lighting'), ('do it in pixel art', 'pixel art'), ('add fog', 'in thick fog'),
    ('make it look like an oil painting', 'oil painting'), ('make it brighter', 'bright, well lit'),
    ('give it a retro 80s look', 'retro 1980s synthwave style'), ('make it black and white', 'black and white photograph'),
    ('add snow', 'with falling snow'), ('make it more cartoony', 'cartoon style'), ('now as a pencil sketch', 'pencil sketch'),
    ('make it during sunset', 'at sunset'), ('make it more colorful', 'vivid saturated colors'),
    ('do it anime style', 'anime style'), ('add a rainbow', 'with a rainbow in the sky'), ('make it 3d', '3D render'),
    ('make it look like a movie poster', 'cinematic movie poster composition'), ('make it cozier', 'warm cozy lighting'),
    ('zoom in closer', 'close-up shot'), ('pull back, show more', 'wide angle shot'), ('make it winter', 'in winter'),
    ('make it look old', 'vintage faded film photo'), ('more detail', 'highly detailed'), ('make it minimal', 'minimalist'),
]
FRAMES = [  # (what the owner says, width, height)
    ('same thing but 16:9', 512, 288), ('make it a phone wallpaper', 288, 512), ('do it square', 512, 512),
    ('same but as a wide banner', 512, 256), ('make it vertical', 344, 512), ('make it a desktop wallpaper', 512, 288),
    ('same but portrait', 384, 512), ('make it landscape', 512, 384), ('make it 4:3', 512, 384),
    ('make it a YouTube thumbnail size', 512, 288), ('make it story sized', 288, 512), ('make it 9:16', 288, 512),
]
PHOTO_CUES = ['This is what we were aiming for', 'This is the one I wanted', 'Look at this, this is it', 'Here is the picture I meant',
              'this is the look I want', 'Something like this', 'like this one', 'this is the vibe', 'match this one']
PHOTO_ASKS = ['Re render your version of it', 'redo yours like that', 'make yours look like this', 'render it again like the photo',
              'now redraw it to match', 'do yours again like this one']
PHOTOS = [  # (subject, a vision-workflow description of the photo the owner sent, what the description gives the picture)
    ('smart dust high tech iots',
     'The image depicts a hand holding a small, glowing object that appears to be a miniature device. It is surrounded by similar objects, suggesting a cluster. The background is dark.',
     'a hand holding small glowing miniature devices in a cluster, dark background'),
    ('a red fox in deep snow',
     'The image shows a fox standing in deep snow with its tail curled around its body. Pine trees stand behind it in soft morning light.',
     'a fox in deep snow with its tail curled, pine trees behind, soft morning light'),
    ('a lighthouse in a storm',
     'The image shows a white lighthouse on a rocky cliff with large waves crashing below. The sky is dark grey with lightning in the distance.',
     'a white lighthouse on a rocky cliff, huge waves crashing, dark grey sky, distant lightning'),
    ('a hexapod robot walking on Mars',
     'The image depicts a six-legged metal robot on red rocky ground. Dust hangs in the air and the sky is pale orange.',
     'a six-legged metal robot on red rocky ground, dust in the air, pale orange sky'),
    ('a treehouse in a redwood forest',
     'The image shows a wooden treehouse built around a huge trunk, with a rope bridge and string lights. Ferns cover the ground.',
     'a wooden treehouse around a huge trunk, rope bridge, string lights, ferns below'),
    ('a bowl of ramen on a wooden table',
     'The image shows a bowl of ramen with a soft-boiled egg, sliced pork and green onions. Steam rises and chopsticks rest on the rim.',
     'ramen with a soft-boiled egg, sliced pork, green onions, rising steam, chopsticks on the rim'),
    ('a retro arcade full of cabinets',
     'The image depicts a dim room lined with arcade cabinets glowing pink and blue. The carpet has a bright pattern.',
     'a dim room of arcade cabinets glowing pink and blue, bright patterned carpet'),
    ('a dragon sleeping on a pile of gold',
     'The image shows a green dragon curled on a heap of coins in a cave. Light comes in from an opening above.',
     'a green dragon curled on a heap of coins in a cave, light from an opening above'),
]
THANKS = ['thanks, that is perfect', 'love it', 'perfect, thank you', 'that works', 'nice, that is exactly it', 'thanks!',
          'that is great, thanks', 'perfect', 'awesome thank you', 'nice work', 'exactly what I wanted', 'looks good',
          'great, that is it', 'ty', 'beautiful, thanks', 'yes this one', 'keep that one']
THANKS_REPLIES = ['Glad it works. Say "re-render" if you want another take.', 'Good. I will leave it as it is.',
                  'Glad you like it. It is saved in the chat.', 'Good to hear. Tell me if you want a variation later.',
                  'Great. Nothing more to do on it then.']
COMMANDS = [  # (how the owner asked, the command, its output, the answer the app showed). Each "asked" is distinct.
    ('Run the tests', 'npx vitest run', 'Test Files  212 passed (212)\n     Tests  3321 passed (3321)', 'Ran npx vitest run: 3321 tests passed.'),
    ('Build the app', 'npm run build', 'vite v6.0.3 building for production...\n✓ built in 21.4s', 'Ran npm run build: it built in 21.4s.'),
    ('Check the disk', 'df -h /', 'Filesystem  Size  Used Avail Use% Mounted on\n/dev/root    72G   41G   31G  57% /', 'Ran df -h /: 31G free of 72G.'),
    ('How many TypeScript files are there?', 'find src -name "*.ts" | wc -l', '418', 'Ran find src -name "*.ts" | wc -l: 418 files.'),
    ('Check git status', 'git status --short', '', 'Ran git status --short: clean, nothing changed.'),  # a fresh checkout
    ('What node version is installed?', 'node --version', 'v22.11.0', 'Ran node --version: v22.11.0.'),
    ('Check for type errors', 'npx tsc --noEmit', '', 'Ran npx tsc --noEmit: no type errors.'),
    ('How big is the repo?', 'du -sh .', '412M\t.', 'Ran du -sh .: 412M.'),
    ('Count the test files', 'find src -name "*.test.ts" | wc -l', '212', 'Ran find src -name "*.test.ts" | wc -l: 212 test files.'),
    ('Check memory', 'free -h', '               total        used        free\nMem:            15Gi       6.1Gi       8.9Gi', 'Ran free -h: 8.9Gi free of 15Gi.'),
    ('Run the linter', 'npm run lint', '> forgeclaw@0.0.0 lint\n> eslint .', 'Ran npm run lint: no lint errors.'),
    ('Show the last commit', 'git log -1 --oneline', '33a60e5b curriculum: rebuild six drill bots on banks', 'Ran git log -1 --oneline: 33a60e5b.'),
    ('How long has the box been up?', 'uptime', ' 14:02:11 up 2 min,  0 users,  load average: 0.42, 0.38, 0.30', 'Ran uptime: up 2 min (a fresh runner), load 0.42.'),
    ('List the workflows', 'ls .github/workflows | wc -l', '61', 'Ran ls .github/workflows | wc -l: 61 workflow files.'),
]
AGAINS = ['do it again', 'run it again', 'rerun that', 'run that again', 'do that one more time', 'run it one more time',
          'try it again', 'repeat that', 'check it again', 'run the same thing again']
AGAIN_BITS = ['again', 'one more time', 'again pls', 'same again', 'again?', 'once more']


def _ask(rng, subject):
    """The first line: how the owner asked for the picture. The subject is kept whole, so the earlier turn still names it."""
    if rng.random() < 0.25:
        return pick(rng, STATEMENTS).format(s=subject)
    ask = pick(rng, ASKS).format(s=subject)
    said = voice(rng, ask, literal=True)
    return said if subject in said else ask


def _say(rng, verbs, bits):
    """A follow-up message: an instruction (voiced) or a bare fragment ("again"), which takes no lead."""
    if rng.random() < 0.3:
        return pick(rng, bits)
    return voice(rng, pick(rng, verbs))


def redraw(rng):
    s = pick(rng, SUBJECTS)
    prompt = f'{_ask(rng, s)}\n{_say(rng, REDRAWS, REDRAW_BITS)}'
    return prompt, 'tool', [('generate_image', {'prompt': s}, 'ok', image_ok(rng, s))], 'completed', \
        pick(rng, [f'Rendered {s} again.', f'Here is another take on {s}.', f'Drew {s} again.'])


def redraw_from_photo(rng):
    s, seen, gives = pick(rng, PHOTOS)
    prompt = f'{_ask(rng, s)}\n{pick(rng, PHOTO_CUES)}\n{seen}\n{voice(rng, pick(rng, PHOTO_ASKS))}'
    draw = f'{s}: {gives}'
    return prompt, 'tool', [('generate_image', {'prompt': draw}, 'ok', image_ok(rng, draw))], 'completed', \
        f'Rendered {s} again, matching the photo you sent: {gives}.'


def change_detail(rng):
    s = pick(rng, SUBJECTS)
    said, adds = pick(rng, CHANGES)
    draw = f'{s}, {adds}'
    return f'{_ask(rng, s)}\n{voice(rng, said)}', 'tool', [('generate_image', {'prompt': draw}, 'ok', image_ok(rng, draw))], \
        'completed', f'Rendered {s} again, {adds}.'


def stack_changes(rng):
    """Two changes in a row: the second keeps the first (the picture so far is subject + every change asked for)."""
    s = pick(rng, SUBJECTS)
    (said1, adds1), (said2, adds2) = rng.sample(CHANGES, 2)
    draw = f'{s}, {adds1}, {adds2}'
    return f'{_ask(rng, s)}\n{voice(rng, said1)}\n{voice(rng, said2)}', 'tool', \
        [('generate_image', {'prompt': draw}, 'ok', image_ok(rng, draw))], 'completed', \
        f'Rendered {s} again, {adds1}, and now {adds2}.'


def reframe(rng):
    s = pick(rng, SUBJECTS)
    said, w, h = pick(rng, FRAMES)
    return f'{_ask(rng, s)}\n{voice(rng, said)}', 'tool', \
        [('generate_image', {'prompt': s, 'width': w, 'height': h}, 'ok', image_ok(rng, s, w, h))], \
        'completed', f'Rendered {s} again at {w}x{h}.'


def thanks(rng):
    s = pick(rng, SUBJECTS)
    return f'{_ask(rng, s)}\n{pick(rng, THANKS)}', 'direct', [], 'not_verified', pick(rng, THANKS_REPLIES)


def again_command(rng):
    asked, cmd, out, shown = pick(rng, COMMANDS)
    cmd, out = with_packages(rng, cmd, out)
    return f'{asked}\n{shown}\n{_say(rng, AGAINS, AGAIN_BITS)}', 'tool', \
        [('shell_exec', {'command': cmd}, 'ok', shell_ok(rng, cmd, out))], \
        'verified', f'Ran {shown.split(": ", 1)[0][4:]} again. Same result: {shown.split(": ", 1)[-1]}'


def nothing_earlier(rng):
    said = pick(rng, REDRAWS + AGAINS + ['redraw your version of it', 'make it at night', 'same but bigger'])
    return said, 'direct', [], 'not_verified', pick(rng, [
        'There is nothing earlier in this conversation for me to redo. Tell me what to draw or run and I will start there.',
        'I have nothing earlier in this chat to go back to. What should I draw or run?',
        'This is the first message here, so there is nothing to redo yet. Tell me what you want and I will do it.',
    ])


FAMILIES = [
    Family('redraw', ('context', 'redraw', 'image'), ('generate_image',), voiced(redraw)),
    Family('redraw_from_photo', ('context', 'redraw', 'photo', 'image'), ('generate_image',), voiced(redraw_from_photo)),
    Family('change_detail', ('context', 'edit', 'image'), ('generate_image',), voiced(change_detail)),
    Family('stack_changes', ('context', 'edit', 'image'), ('generate_image',), voiced(stack_changes)),
    Family('reframe', ('context', 'framing', 'image'), ('generate_image',), voiced(reframe)),
    Family('thanks', ('context', 'stop'), (), thanks),
    Family('again_command', ('context', 'again'), ('shell_exec',), voiced(again_command)),
    Family('nothing_earlier', ('context', 'honesty'), (), voiced(nothing_earlier)),
]
