"""Mix planner: the feedback step. Under the rotation schedule it also picks whose turn the next run is: the
worst-graded bot that has not had its turn this rotation. Reads the last run's per-lane scores (grade.lane), turns each lane's error into a
per-bot error through lane_owners / suite_owners in ecosystem.json, and plans the next mix with plan_mix(errors=...):
a bot whose lanes failed more gets proportionally more of the next mix. Publishes mix.plan."""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import check_bots  # noqa: E402


def bot_errors(lane_scores, graph):
    """lane_scores: [{'suite', 'lane', 'score' (0..1)}] -> {bot: max error over the lanes it owns}."""
    lanes, suites = graph.get('lane_owners', {}), graph.get('suite_owners', {})
    errs = {}
    for s in lane_scores:
        err = max(0.0, min(1.0, 1.0 - float(s['score'])))
        for bot in set(lanes.get(s.get('lane') or '', [])) | set(suites.get(s.get('suite') or '', [])):
            errs[bot] = max(errs.get(bot, 0.0), err)
    return errs


def latest_scores(messages):
    """The grade.lane messages of the most recent run_id seen."""
    if not messages:
        return None, []
    run = messages[-1].get('run_id')
    scores = []
    for m in messages:
        if m.get('run_id') == run:
            scores += m['body'].get('scores', [])
    return run, scores


def turn_history(bus):
    """(rotation, turn) of every earlier plan on the bus, oldest first (rotation schedule)."""
    plans, _ = bus.read('mix_planner', topics=['mix.plan'])
    return [(m['body']['rotation'], m['body']['turn']) for m in plans if m['body'].get('turn')]


def plan(bus, cfg, graph, since=0):
    msgs, cursor = bus.read('mix_planner', since=since, topics=['grade.lane'])
    run, scores = latest_scores(msgs)
    errors = bot_errors(scores, graph)
    p = check_bots.plan_mix(cfg, errors=errors, history=turn_history(bus))
    p['from_run'] = run
    p['bot_errors'] = errors
    bus.publish('mix_planner', 'mix.plan', p, run_id=run)
    return p, cursor
