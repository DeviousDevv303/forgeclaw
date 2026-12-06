"""Follow-up drills bot — a second author beside the VM's context bot. Owner report 2026-12-06: after "Make me an image of
smart dust high tech iots" and a photo of the picture he wanted ("This is what we were aiming for"), the next message
"Re render your version of it" carried no subject of its own, and Nexus answered with a garbled spawn_agent call. A
follow-up's subject lives in the conversation, not in the message.

The prompt of every row has the shape the app sends Nexus (nexusIntelligenceContext.buildNexusPrompt): the earlier turns,
one line each (user words, and assistant replies with the app's own notes removed, so a picture reply leaves no line),
then the new message last. The rows teach: carry the earlier subject into the call; apply a change to it; reuse the
earlier command for "again"; take a photo's description when the owner points at a photo; do not re-run on thanks; and
say so when there is nothing earlier to refer to."""
from .base import Family, image_ok, pick, shell_ok

NAME = 'followup_drills'

SUBJECTS = [
    'smart dust high tech iots', 'a red fox in deep snow', 'a hexapod robot walking on Mars', 'a lighthouse in a storm',
    'a neon city street at night in the rain', 'a log cabin by a frozen lake', 'a koi pond seen from above',
    'a vintage motorcycle in a garage', 'the Chicago skyline at sunset', 'a glass greenhouse full of orchids',
]
ASKS = ['Make me an image of {s}', 'draw {s}', 'Generate a picture of {s}', 'I want an image of {s}', 'make a picture of {s}']
REDRAWS = ['Re render it', 'Re render your version of it', 'rerender it', 'redraw it', 'do it again', 'render it again',
           'make another one', 'regenerate it', 'again', 'one more time', 'try that again']
CHANGES = [  # (what the owner says, what it adds to the picture)
    ('make it at night', 'at night'), ('now in watercolor', 'watercolor painting'), ('add rain', 'in heavy rain'),
    ('same but from above', 'seen from directly above'), ('make it look more realistic', 'photorealistic, natural light'),
    ('make it darker and moodier', 'dark moody lighting'), ('do it in pixel art', 'pixel art'), ('add fog', 'in thick fog'),
]
FRAMES = [  # (what the owner says, width, height)
    ('same thing but 16:9', 512, 288), ('make it a phone wallpaper', 288, 512), ('do it square', 512, 512),
    ('same but as a wide banner', 512, 256), ('make it vertical', 344, 512),
]
PHOTO_CUES = ['This is what we were aiming for', 'This is the one I wanted', 'Look at this, this is it', 'Here is the picture I meant']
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
]
THANKS = ['thanks, that is perfect', 'love it', 'perfect, thank you', 'that works', 'nice, that is exactly it']
COMMANDS = [  # (how the owner asked, the command, its output, the answer the app showed)
    ('Run the tests', 'npx vitest run', 'Test Files  212 passed (212)\n     Tests  3321 passed (3321)', 'Ran npx vitest run: 3321 tests passed.'),
    ('Build the app', 'npm run build', 'vite v6.0.3 building for production...\n✓ built in 21.4s', 'Ran npm run build: it built in 21.4s.'),
    ('Check the disk', 'df -h /', 'Filesystem  Size  Used Avail Use% Mounted on\n/dev/root    72G   41G   31G  57% /', 'Ran df -h /: 31G free of 72G.'),
    ('How many TypeScript files are there?', 'find src -name "*.ts" | wc -l', '418', 'Ran find src -name "*.ts" | wc -l: 418 files.'),
]
AGAINS = ['do it again', 'run it again', 'again', 'one more time', 'rerun that']


def _ask(rng, subject):
    return pick(rng, ASKS).format(s=subject)


def redraw(rng):
    s = pick(rng, SUBJECTS)
    prompt = f'{_ask(rng, s)}\n{pick(rng, REDRAWS)}'
    return prompt, 'tool', [('generate_image', {'prompt': s}, 'ok', image_ok(rng, s))], 'completed', f'Rendered {s} again.'


def redraw_from_photo(rng):
    s, seen, gives = pick(rng, PHOTOS)
    prompt = f'{_ask(rng, s)}\n{pick(rng, PHOTO_CUES)}\n{seen}\nRe render your version of it'
    draw = f'{s}: {gives}'
    return prompt, 'tool', [('generate_image', {'prompt': draw}, 'ok', image_ok(rng, draw))], 'completed', \
        f'Rendered {s} again, matching the photo you sent: {gives}.'


def change_detail(rng):
    s = pick(rng, SUBJECTS)
    said, adds = pick(rng, CHANGES)
    draw = f'{s}, {adds}'
    return f'{_ask(rng, s)}\n{said}', 'tool', [('generate_image', {'prompt': draw}, 'ok', image_ok(rng, draw))], 'completed', \
        f'Rendered {s} again, {adds}.'


def reframe(rng):
    s = pick(rng, SUBJECTS)
    said, w, h = pick(rng, FRAMES)
    return f'{_ask(rng, s)}\n{said}', 'tool', [('generate_image', {'prompt': s, 'width': w, 'height': h}, 'ok', image_ok(rng, s, w, h))], \
        'completed', f'Rendered {s} again at {w}x{h}.'


def thanks(rng):
    s = pick(rng, SUBJECTS)
    return f'{_ask(rng, s)}\n{pick(rng, THANKS)}', 'direct', [], 'not_verified', \
        pick(rng, ['Glad it works. Say "re-render" if you want another take.', 'Good. I will leave it as it is.'])


def again_command(rng):
    asked, cmd, out, shown = pick(rng, COMMANDS)
    return f'{asked}\n{shown}\n{pick(rng, AGAINS)}', 'tool', [('shell_exec', {'command': cmd}, 'ok', shell_ok(rng, cmd, out))], \
        'verified', f'Ran {cmd} again. Same result: {shown.split(": ", 1)[-1]}'


def nothing_earlier(rng):
    said = pick(rng, ['Re render it', 'do it again', 'make another one', 'redraw your version of it'])
    return said, 'direct', [], 'not_verified', \
        'There is nothing earlier in this conversation for me to redo. Tell me what to draw or run and I will start there.'


FAMILIES = [
    Family('redraw', ('context', 'redraw', 'image'), ('generate_image',), redraw),
    Family('redraw_from_photo', ('context', 'redraw', 'photo', 'image'), ('generate_image',), redraw_from_photo),
    Family('change_detail', ('context', 'edit', 'image'), ('generate_image',), change_detail),
    Family('reframe', ('context', 'framing', 'image'), ('generate_image',), reframe),
    Family('thanks', ('context', 'stop'), (), thanks),
    Family('again_command', ('context', 'again'), ('shell_exec',), again_command),
    Family('nothing_earlier', ('context', 'honesty'), (), nothing_earlier),
]
