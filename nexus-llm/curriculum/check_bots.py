#!/usr/bin/env python3
"""Validate nexus-llm/curriculum/bots.json and plan the next run's mix from it.

Stdlib only, so the VM bots and the repo's CI can both run it.

  python3 nexus-llm/curriculum/check_bots.py                        # validate; exit 1 on any error
  python3 nexus-llm/curriculum/check_bots.py --plan --failed shell,coding   # print the row plan for the next run

The VM side (bots + mix builder) imports load_config() / validate() / plan_mix() / config_sha256() and records
config_sha256 and the plan in each run's directory, so every grade traces back to the calibration that produced it.
"""
import argparse
import hashlib
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
NEXUS = os.path.dirname(HERE)
DEFAULT_CONFIG = os.path.join(HERE, 'bots.json')
MODEL_PY = os.path.join(NEXUS, 'loop-tree', 'train', 'model.py')
# Tokens kept free inside the context for the frame around a row (630 of 640 is the limit admission already enforces).
CTX_HEADROOM = 10
WEIGHT_TOLERANCE = 1e-6
BOT_KEYS = {'enabled', 'rows_per_cycle', 'mix_weight', 'max_tokens', 'focus'}


def preset_contexts(model_py=MODEL_PY):
    """Read each preset's ctx straight from the trainer, so this check can never drift from model.py."""
    with open(model_py, encoding='utf-8') as f:
        text = f.read()
    found = {}
    for name, body in re.findall(r'"([\w-]+)":\s*Config\(([^)]*)\)', text):
        m = re.search(r'ctx=(\d+)', body)
        if m:
            found[name] = int(m.group(1))
    return found


def load_config(path=DEFAULT_CONFIG):
    with open(path, encoding='utf-8') as f:
        return json.load(f)


def config_sha256(path=DEFAULT_CONFIG):
    with open(path, 'rb') as f:
        return hashlib.sha256(f.read()).hexdigest()


def _num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def validate(cfg, contexts=None, root=NEXUS):
    """Return a list of error strings; empty means the config is safe to run."""
    errors = []
    contexts = preset_contexts() if contexts is None else contexts

    trainer = cfg.get('trainer')
    if not isinstance(trainer, dict):
        return ['trainer: missing']
    preset = trainer.get('preset')
    if preset not in contexts:
        errors.append(f'trainer.preset: {preset!r} is not a preset in model.py ({", ".join(sorted(contexts))})')
    ctx = contexts.get(preset)
    if not isinstance(trainer.get('auto_chain'), bool):
        errors.append('trainer.auto_chain: must be true or false')
    if not isinstance(trainer.get('wait_for_grade', False), bool):
        errors.append('trainer.wait_for_grade: must be true or false (false = the chain never waits for a benchmark)')
    if trainer.get('schedule', 'mix') not in ('rotation', 'mix'):
        errors.append("trainer.schedule: 'rotation' (each run is one bot's turn on its subject) or 'mix' (every bot in every run)")
    if trainer.get('schedule') == 'rotation':
        ts = trainer.get('turn_share')
        if not _num(ts) or not 0 < ts <= 1:
            errors.append('trainer.turn_share: the turn subject\'s share of the bot rows, above 0 and at most 1')
        tsteps = trainer.get('turn_steps')
        if tsteps is not None and (not isinstance(tsteps, int) or isinstance(tsteps, bool) or tsteps <= 0):
            errors.append('trainer.turn_steps: null (use trainer.steps) or a positive integer')
    if trainer.get('total_rows') is not None and (not isinstance(trainer['total_rows'], int)
                                                   or isinstance(trainer['total_rows'], bool) or trainer['total_rows'] <= 0):
        errors.append('trainer.total_rows: null (train the full admitted pool) or a positive integer budget')
    for key in ('steps', 'batch'):
        if not isinstance(trainer.get(key), int) or isinstance(trainer.get(key), bool) or trainer[key] <= 0:
            errors.append(f'trainer.{key}: must be a positive integer')
    if not _num(trainer.get('lr')) or trainer['lr'] <= 0:
        errors.append('trainer.lr: must be a number above 0')
    if trainer.get('warm_start') not in ('previous_run', 'scratch'):
        errors.append("trainer.warm_start: must be 'previous_run' or 'scratch'")
    if not _num(trainer.get('base_share')) or not 0 <= trainer['base_share'] <= 1:
        errors.append('trainer.base_share: must be a fraction from 0 to 1')

    steering = cfg.get('steering') or {}
    if not _num(steering.get('failed_lane_boost')) or steering['failed_lane_boost'] < 1:
        errors.append('steering.failed_lane_boost: must be a number, 1 or more (1 = no boost)')
    if steering.get('error_gain') is not None and (not _num(steering['error_gain']) or steering['error_gain'] < 0):
        errors.append('steering.error_gain: a number, 0 or more (0 = grades do not move the mix)')
    cap = steering.get('max_bot_weight')
    if cap is not None and (not _num(cap) or not 0 < cap <= 1):
        errors.append('steering.max_bot_weight: null (no cap) or a fraction above 0 and at most 1')

    # Owner order 2026-12-06: no limits on what trains; the exam guard may be off. Off is allowed, never hidden:
    # plan_mix() and the CLI label such a mix trained_on_exam, so its grades are never read as held-out measurements.
    guard = cfg.get('exam_guard') or {}
    if not isinstance(guard.get('enabled'), bool):
        errors.append('exam_guard.enabled: must be true or false')
    exams = guard.get('frozen_exams')
    if not isinstance(exams, list):
        errors.append('exam_guard.frozen_exams: must be a list of exam files')
    elif guard.get('enabled') is True and not exams:
        errors.append('exam_guard.frozen_exams: the guard is on but lists no exam files')
    else:
        for rel in exams:
            if not os.path.isfile(os.path.join(root, rel)):
                errors.append(f'exam_guard.frozen_exams: {rel} not found under nexus-llm/')

    seat = cfg.get('seat')
    if not isinstance(seat, dict):
        errors.append('seat: missing (the owner\'s seat rule, 2026-12-06)')
    else:
        if seat.get('sealed') is not True:
            errors.append('seat.sealed: must be true. Owner order 2026-12-06: the seat set never trains, so the grade that seats a model is a measurement')
        if not isinstance(seat.get('seat_set'), str) or not seat['seat_set']:
            errors.append('seat.seat_set: name the seat set (e.g. bench-v2)')
        sha = seat.get('seat_set_sha256')
        if sha is not None and not (isinstance(sha, str) and re.fullmatch(r'[0-9a-f]{64}', sha)):
            errors.append('seat.seat_set_sha256: null or a 64-character lowercase hex sha256')
        if not isinstance(seat.get('min_gain'), int) or isinstance(seat.get('min_gain'), bool) or seat['min_gain'] < 0:
            errors.append('seat.min_gain: a whole number of items, 0 or more')
        if seat.get('on_leak', 'hold') not in ('exclude', 'hold'):
            errors.append("seat.on_leak: 'exclude' (a leaked seat item stops counting on both sides) or 'hold' (any leak holds the run)")
        if not _num(seat.get('alpha')) or not 0 < seat['alpha'] <= 1:
            errors.append('seat.alpha: above 0 and at most 1 (1 = no significance test)')
        if not _num(seat.get('max_fabrication')) or not 0 <= seat['max_fabrication'] <= 1:
            errors.append('seat.max_fabrication: a fraction from 0 to 1')
        if seat.get('mode', 'whole_set') not in ('per_subject', 'whole_set'):
            errors.append("seat.mode: 'per_subject' (owner ruling 2026-12-09: best run per subject takes that subject's seat) "
                          "or 'whole_set' (the earlier whole-seat-set rule)")
        if seat.get('mode') == 'per_subject' and not (isinstance(seat.get('subject_field'), str) and seat['subject_field']):
            errors.append('seat.subject_field: the seat-set case field that names each item\'s subject (e.g. "subject")')

    bots = cfg.get('bots')
    if not isinstance(bots, dict) or not bots:
        return errors + ['bots: missing or empty']
    total_weight = 0.0
    enabled = 0
    for name, bot in bots.items():
        where = f'bots.{name}'
        if not re.fullmatch(r'[a-z][a-z0-9_]*', name):
            errors.append(f'{where}: name must be lowercase letters, digits and underscores')
        if not isinstance(bot, dict):
            errors.append(f'{where}: must be an object')
            continue
        unknown = set(bot) - BOT_KEYS
        missing = BOT_KEYS - set(bot)
        if unknown:
            errors.append(f'{where}: unknown keys {sorted(unknown)} (typo?)')
        if missing:
            errors.append(f'{where}: missing keys {sorted(missing)}')
            continue
        if not isinstance(bot['enabled'], bool):
            errors.append(f'{where}.enabled: must be true or false')
        if not isinstance(bot['rows_per_cycle'], int) or isinstance(bot['rows_per_cycle'], bool) or bot['rows_per_cycle'] < 0:
            errors.append(f'{where}.rows_per_cycle: must be a whole number, 0 or more')
        if not _num(bot['mix_weight']) or bot['mix_weight'] < 0:
            errors.append(f'{where}.mix_weight: must be a number, 0 or more')
        elif bot['enabled']:
            total_weight += bot['mix_weight']
            enabled += 1
            if cap is not None and _num(cap) and bot['mix_weight'] > cap:
                errors.append(f'{where}.mix_weight: {bot["mix_weight"]} is above steering.max_bot_weight')
        if not isinstance(bot['max_tokens'], int) or isinstance(bot['max_tokens'], bool) or bot['max_tokens'] <= 0:
            errors.append(f'{where}.max_tokens: must be a positive integer')
        if not isinstance(bot['focus'], list) or not all(isinstance(x, str) for x in bot['focus']):
            errors.append(f'{where}.focus: must be a list of strings')
    if enabled == 0:
        errors.append('bots: at least one bot must be enabled')
    elif abs(total_weight - 1.0) > WEIGHT_TOLERANCE:
        errors.append(f'bots: mix_weight of enabled bots must add up to 1.0 (now {total_weight:.4f})')
    return errors


def warnings(cfg, contexts=None):
    """Advisory notes; never block a run. Owner order 2026-12-06: length is not a rejection, rows longer than the
    context are split into context-sized pieces and train in parts."""
    notes = []
    contexts = preset_contexts() if contexts is None else contexts
    preset = (cfg.get('trainer') or {}).get('preset')
    ctx = contexts.get(preset)
    for name, bot in (cfg.get('bots') or {}).items():
        mt = bot.get('max_tokens') if isinstance(bot, dict) else None
        if ctx is None or not isinstance(mt, int) or mt <= ctx - CTX_HEADROOM:
            continue
        fits = sorted((c, n) for n, c in contexts.items() if c - CTX_HEADROOM >= mt)
        whole = f'{fits[0][1]} (ctx {fits[0][0]}) would train them whole' if fits else 'no preset holds them whole yet'
        notes.append(f'bots.{name}.max_tokens {mt} > {preset} rows up to {ctx - CTX_HEADROOM}: '
                     f'longer rows will train split into pieces; {whole}')
    return notes


def _held_out(cfg):
    """What the mix builder must leave out of this mix: only the sealed seat instrument (owner ruling 2026-12-05 20:14 CST)."""
    seat = cfg.get('seat') or {}
    return {'seat_set': seat.get('seat_set'), 'seat_set_sha256': seat.get('seat_set_sha256'), 'sealed': seat.get('sealed') is True}


def next_turn(cfg, history=(), errors=None):
    """Rotation schedule: whose turn is the next run. history = earlier plans' (rotation, turn) pairs, oldest first.
    Every enabled bot gets one turn per rotation; within a rotation the worst-graded bot that has not had its turn goes
    next (ties: bots.json order). Returns (rotation_number, turn_bot, bots_done_this_rotation)."""
    enabled = [n for n, b in cfg['bots'].items() if b['enabled']]
    errors = errors or {}
    rotation = max((r for r, _ in history), default=1)
    done = [t for r, t in history if r == rotation and t in enabled]
    if set(enabled) <= set(done):
        rotation, done = rotation + 1, []
    left = [n for n in enabled if n not in done]
    turn = max(left, key=lambda n: (errors.get(n, 0.0), -enabled.index(n)))
    return rotation, turn, done


def plan_mix(cfg, failed_lanes=(), errors=None, history=()):
    """Rows per bot for the next run. Failed lanes are boosted, then every weight is capped and renormalised.

    With trainer.total_rows null (the default): no row budget. The run trains the full admitted pool; weights are the
    sampling weights per bot pool, and 'bots'/'base' are None. With a number: returns row counts per bot that add up
    to trainer.total_rows exactly.

    errors: optional {bot: error 0..1} from the last grade (mix_planner). Each bot's weight is multiplied by
    1 + steering.error_gain * error, so the share of the next mix follows where the model is failing.

    trainer.schedule 'rotation' (owner order 2026-12-06: the bots train the model individually, every subject): the run
    is one bot's turn (next_turn). That bot gets trainer.turn_share of the bot rows; the other bots split the rest by their
    weights as rehearsal so the model does not forget them; base_share still replays the prior mix. history: earlier plans'
    (rotation, turn) pairs.
    """
    trainer, steering = cfg['trainer'], cfg['steering']
    active = {n: b['mix_weight'] for n, b in cfg['bots'].items() if b['enabled']}
    failed = set(failed_lanes)
    unknown = sorted(failed - set(cfg['bots']))
    gain = steering.get('error_gain') or 0.0
    errors = errors or {}
    w = {n: v * (steering['failed_lane_boost'] if n in failed else 1.0) * (1 + gain * max(0.0, min(1.0, errors.get(n, 0.0))))
         for n, v in active.items()}
    cap = steering.get('max_bot_weight')
    if cap is None:
        cap = 1.0
    # Cap-and-redistribute until stable: no bot may take more than the cap, the excess goes to the uncapped bots.
    for _ in range(len(w) + 1):
        total = sum(w.values()) or 1.0
        w = {n: v / total for n, v in w.items()}
        over = {n for n, v in w.items() if v > cap + WEIGHT_TOLERANCE}
        if not over:
            break
        free = [n for n in w if n not in over]
        if not free:
            break
        spill = sum(w[n] - cap for n in over)
        free_total = sum(w[n] for n in free) or 1.0
        for n in over:
            w[n] = cap
        for n in free:
            w[n] += spill * w[n] / free_total

    # Owner order 2026-12-06: the bots train the model at all times; a benchmark is feedback, not a gate. With
    # wait_for_grade false the next run is planned from whatever grade is on the bus when the last run ends (none yet =
    # the bots.json weights), and a grade that lands mid-run steers the run after it.
    turn_info = {'schedule': trainer.get('schedule', 'mix'), 'waits_for_grade': bool(trainer.get('wait_for_grade', False))}
    if turn_info['schedule'] == 'rotation':
        rotation, turn, done = next_turn(cfg, history, errors)
        share = trainer['turn_share']
        rest = {n: v for n, v in w.items() if n != turn}
        rest_total = sum(rest.values())
        if rest and rest_total > 0:
            w = {n: (share if n == turn else (1 - share) * rest[n] / rest_total) for n in w}
        else:
            w = {n: (1.0 if n == turn else 0.0) for n in w}
        turn_info.update({'rotation': rotation, 'turn': turn, 'done_this_rotation': done,
                          'steps': trainer.get('turn_steps') or trainer['steps']})
    else:
        turn_info['steps'] = trainer['steps']

    total_rows = trainer.get('total_rows')
    if total_rows is None:
        return {**turn_info, 'mode': 'full_pool', 'trained_on_exam': not cfg['exam_guard']['enabled'], 'held_out': _held_out(cfg), 'base': None, 'bots': None, 'base_share': trainer['base_share'],
                'weights': {n: round(v, 6) for n, v in w.items()}, 'unknown_failed': unknown}
    bot_rows_total = total_rows - round(total_rows * trainer['base_share'])
    rows = {n: int(bot_rows_total * v) for n, v in w.items()}
    # Hand the rounding remainder to the largest weights so the plan adds up exactly.
    for n in sorted(w, key=lambda k: -w[k])[: bot_rows_total - sum(rows.values())]:
        rows[n] += 1
    return {**turn_info, 'mode': 'budget', 'trained_on_exam': not cfg['exam_guard']['enabled'], 'held_out': _held_out(cfg), 'base': total_rows - sum(rows.values()), 'bots': rows,
            'weights': {n: round(v, 6) for n, v in w.items()}, 'unknown_failed': unknown}


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('--config', default=DEFAULT_CONFIG)
    ap.add_argument('--plan', action='store_true', help='print the next run\'s row plan as JSON')
    ap.add_argument('--failed', default='', help='comma-separated lanes that failed the last grade (boosted)')
    ap.add_argument('--done', default='', help='rotation schedule: bots that already had their turn this rotation')
    args = ap.parse_args(argv)
    cfg = load_config(args.config)
    errors = validate(cfg)
    if errors:
        for e in errors:
            print(f'ERROR {e}', file=sys.stderr)
        print(f'bots.json REJECTED: {len(errors)} error(s); the loop must not use it', file=sys.stderr)
        return 1
    sha = config_sha256(args.config)
    for note in warnings(cfg):
        print(f'NOTE {note}', file=sys.stderr)
    if not args.plan:
        on = [n for n, b in cfg['bots'].items() if b['enabled']]
        print(f'bots.json OK sha256={sha} auto_chain={cfg["trainer"]["auto_chain"]} bots_enabled={len(on)} ({", ".join(on)})')
        if cfg['trainer']['auto_chain'] and not cfg['trainer'].get('wait_for_grade', False):
            print('FEEDBACK: the chain never waits for a benchmark. Each run starts as soon as the last one ends, planned from the '
                  'latest grade on the bus; grades steer the next plan and decide seats, they never pause training')
        if cfg['trainer'].get('schedule') == 'rotation':
            print(f'SCHEDULE rotation: each run is one bot\'s turn ({cfg["trainer"]["turn_share"]:.0%} of the bot rows on its subject, '
                  f'the rest rehearsal), worst-graded subject first, every bot once per rotation')
        seat = cfg['seat']
        sig = f' and p < {seat["alpha"]}' if seat['alpha'] < 1 else ''
        if seat.get('mode') == 'per_subject':
            print(f'SEAT RULE (per subject, owner ruling 2026-12-09): no frozen gate; every completed run moves the weights. '
                  f'The best run per subject takes that subject\'s seat: >= +{seat["min_gain"]} items over the subject\'s seat '
                  f'holder on {seat["seat_set"]}{sig}, fabrication <= {seat["max_fabrication"]:.1%} on the whole seat set '
                  f'(seat_check.py). {seat["seat_set"]} never trains. A seat item found in a mix '
                  + ('is dropped from both sides and the run judged on the rest' if seat.get('on_leak') == 'exclude' else 'holds the run'))
        else:
            print(f'SEAT RULE: seat whatever improves. {seat["seat_set"]} is the seat instrument and never trains (the mix builder '
                  f'leaves it out of every mix). Improves = >= +{seat["min_gain"]} items over the seated model{sig}, fabrication '
                  f'<= {seat["max_fabrication"]:.1%} (seat_check.py). A seat item found in a mix '
                  + ('is dropped from both sides and the run judged on the rest' if seat.get('on_leak') == 'exclude' else 'holds the run'))
        if not cfg['exam_guard']['enabled']:
            print('NOTE exam guard OFF (owner order 2026-12-06): runs from this config are TRAINED-ON-EXAM on every frozen '
                  f'suite except the sealed seat set ({cfg["seat"]["seat_set"]}); only its grade is a held-out measurement')
        return 0
    history = [(1, x) for x in args.done.split(',') if x]
    plan = plan_mix(cfg, [x for x in args.failed.split(',') if x], history=history)
    plan['config_sha256'] = sha
    print(json.dumps(plan, indent=2))
    if plan['trained_on_exam']:
        print('NOTE exam guard OFF: this mix is TRAINED-ON-EXAM', file=sys.stderr)
    if plan['unknown_failed']:
        print(f'WARNING failed lanes with no bot: {plan["unknown_failed"]} (not boosted)', file=sys.stderr)
    return 0


if __name__ == '__main__':
    sys.exit(main())
