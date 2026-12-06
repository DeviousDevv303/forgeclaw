"""One authoring cycle of the repo-side bots, wired through the bus.

  cd nexus-llm/curriculum && python3 -m ecosystem.cycle --out ~/workspace/ecosystem [--extra-pools DIR ...] [--seed N]

For each enabled repo bot in bots.json: read its inbox (coverage gaps, grade failures, repair notes) since its last cursor,
author rows_per_cycle rows steered by that inbox and its focus, pass them through the format doctor, append them to
<out>/pools/<bot>.jsonl and announce rows.authored. Then the coverage scout reads every pool (plus --extra-pools, e.g. the
VM bots' pools) and sends coverage.gap to the bots that own under-taught tools — which steers their next cycle.
Refuses to run if bots.json or the wiring in ecosystem.json does not check out. Training is not started here: the VM
orchestrator runs the trainer (one at a time) and the mutator owns weight changes.
"""
import argparse
import hashlib
import importlib
import json
import os
import sys
import time

CURRICULUM = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, CURRICULUM)
import check_bots  # noqa: E402

from . import coverage_scout, format_doctor  # noqa: E402
from .bots import base  # noqa: E402
from .bus import Bus, check_graph, load_graph  # noqa: E402


def _row_key(r):
    return hashlib.sha1((r['prompt'] + '\x00' + r['text']).encode('utf-8')).hexdigest()


def _keys_paths(pool):
    """Hidden files beside the pool (`.<bot>.keys`, `.<bot>.keys.meta`): no `*` or `*.jsonl` glob of the pools directory,
    here or on the VM, ever reads them as rows."""
    d, base_name = os.path.split(pool)
    stem = base_name[:-len('.jsonl')] if base_name.endswith('.jsonl') else base_name
    return os.path.join(d, f'.{stem}.keys'), os.path.join(d, f'.{stem}.keys.meta')


def _in_step(pool):
    """True while the sidecar's meta records the pool's and the sidecar's current sizes (nothing else wrote either)."""
    keys_path, meta_path = _keys_paths(pool)
    try:
        with open(meta_path, encoding='utf-8') as f:
            meta = json.load(f)
        return meta.get('pool_bytes') == os.path.getsize(pool) and meta.get('keys_bytes') == os.path.getsize(keys_path)
    except (OSError, ValueError, AttributeError):
        return False


def _write_meta(pool):
    keys_path, meta_path = _keys_paths(pool)
    with open(meta_path, 'w', encoding='utf-8') as f:
        json.dump({'pool_bytes': os.path.getsize(pool), 'keys_bytes': os.path.getsize(keys_path)}, f)


def _rebuild_keys(pool):
    keys = []
    with open(pool, encoding='utf-8') as f:
        for line in f:
            try:
                keys.append(_row_key(json.loads(line)))
            except (ValueError, KeyError, TypeError):
                continue
    with open(_keys_paths(pool)[0], 'w', encoding='utf-8') as f:
        f.write(''.join(k + '\n' for k in keys))
    _write_meta(pool)
    return keys


def pool_keys(pool):
    """The row keys a pool holds. Read from a sidecar of keys (about 40 bytes a row, no JSON to parse) while it is in step
    with the pool; rebuilt from the pool once when it is not (first run, or something other than append_pool wrote the
    pool, e.g. a VM sync). The per-cycle cost stays small as the pool grows."""
    if not os.path.exists(pool):
        return set()
    if _in_step(pool):
        with open(_keys_paths(pool)[0], encoding='utf-8') as f:
            return {line.strip() for line in f if line.strip()}
    return set(_rebuild_keys(pool))


def append_pool(pool, rows):
    """Append rows to the pool and their keys to its sidecar, keeping the two in step."""
    keys_path = _keys_paths(pool)[0]
    if not os.path.exists(pool):
        open(keys_path, 'w').close()  # a sidecar left from a deleted pool describes nothing
    elif not _in_step(pool):
        _rebuild_keys(pool)
    with open(pool, 'a', encoding='utf-8') as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + '\n')
    with open(keys_path, 'a', encoding='utf-8') as f:
        f.write(''.join(_row_key(r) + '\n' for r in rows))
    _write_meta(pool)


def diversity(rows, pool):
    """How varied this cycle's rows are, and how many the pool did not already hold. A report only: the owner's NO LIMITS
    ruling (2026-12-06) stands, so nothing is dropped here or at admission. It makes a thin bot visible (the audit that
    day found 23-37 distinct prompts per 1,000 rows in three bots) so the fix goes where it belongs, into the bot."""
    seen = pool_keys(pool)
    keys = {_row_key(r) for r in rows}
    return {'distinct_prompts': len({r['prompt'] for r in rows}), 'distinct_rows': len(keys), 'new_to_pool': len(keys - seen)}


def run_cycle(out, cfg_path=check_bots.DEFAULT_CONFIG, seed=None, extra_pools=(), only=None, bus_path=None):
    cfg = check_bots.load_config(cfg_path)
    errs = check_bots.validate(cfg)
    graph = load_graph()
    errs += check_graph(graph, list(cfg['bots']))
    if errs:
        raise SystemExit('refusing to run:\n  ' + '\n  '.join(errs))
    out = os.path.expanduser(out)
    pools = os.path.join(out, 'pools')
    os.makedirs(pools, exist_ok=True)
    state_path = os.path.join(out, 'state.json')
    state = {'cycle': 0, 'cursors': {}}
    if os.path.exists(state_path):
        with open(state_path, encoding='utf-8') as f:
            state = json.load(f)
    state['cycle'] += 1
    cycle_id = f'c{state["cycle"]:05d}'
    seed = state['cycle'] if seed is None else seed
    bus = Bus(bus_path or os.path.join(out, 'bus.jsonl'), graph)
    cfg_sha = check_bots.config_sha256(cfg_path)
    summary = {'cycle': cycle_id, 'config_sha256': cfg_sha, 'bots': {}, 'started': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())}

    for name, node in graph['nodes'].items():
        bot_cfg = cfg['bots'].get(name)
        if node['kind'] != 'subject' or node['where'] != 'repo' or not bot_cfg or not bot_cfg['enabled']:
            continue
        if only and name not in only:
            continue
        mod = importlib.import_module(f'ecosystem.{node["module"]}')
        if not mod.FAMILIES:
            summary['bots'][name] = {'skipped': 'no families available (source facts missing)'}
            continue
        inbox, cursor = bus.read(name, since=state['cursors'].get(name, 0))
        rows, stats = base.author(name, mod.FAMILIES, bot_cfg['rows_per_cycle'], seed=hash((seed, name)) & 0xFFFFFFFF,
                                  focus=bot_cfg['focus'], max_tokens=bot_cfg['max_tokens'], inbox=inbox, cycle=cycle_id)
        good, repaired, bounced = format_doctor.examine(rows)
        format_doctor.report(bus, name, bounced, run_id=cycle_id)
        pool = os.path.join(pools, f'{name}.jsonl')
        variety = diversity(good, pool)
        append_pool(pool, good)
        bus.publish(name, 'rows.authored', {'count': len(good), 'pool': pool, 'by_family': stats['by_family'],
                                            'over_max_tokens': stats['over_max_tokens'], 'tokens_exact': stats['exact_tokens'],
                                            'inbox_used': len(inbox), 'config_sha256': cfg_sha, 'diversity': variety}, run_id=cycle_id)
        state['cursors'][name] = cursor
        summary['bots'][name] = {'rows': len(good), 'repaired': repaired, 'bounced': len(bounced), 'inbox': len(inbox),
                                 'over_max_tokens': stats['over_max_tokens'], 'weights_moved': {k: v for k, v in stats['weights'].items() if v != 1.0},
                                 'diversity': variety}

    scout = coverage_scout.scout(bus, coverage_scout.pools_in(pools, *extra_pools), graph, run_id=cycle_id, cache_dir=pools)
    summary['coverage'] = {'rows': scout['counts']['rows'], 'routes': scout['counts']['routes'], 'floor': scout['floor'],
                           'gaps': {b: [i['tool'] for i in items] for b, items in scout['gaps'].items()}, 'unowned': scout['unowned']}
    with open(state_path, 'w') as f:
        json.dump(state, f, indent=2)
    with open(os.path.join(out, f'cycle-{cycle_id}.json'), 'w') as f:
        json.dump(summary, f, indent=2)
    return summary


def main(argv=None):
    ap = argparse.ArgumentParser(description='Run one authoring cycle of the repo-side ecosystem bots.')
    ap.add_argument('--out', default=os.path.expanduser('~/workspace/ecosystem'))
    ap.add_argument('--config', default=check_bots.DEFAULT_CONFIG)
    ap.add_argument('--seed', type=int)
    ap.add_argument('--extra-pools', nargs='*', default=[], help='other pool directories to count (e.g. the VM bots\' pools)')
    ap.add_argument('--only', nargs='*', help='run only these bots')
    ap.add_argument('--bus', help='bus file (default <out>/bus.jsonl, or $NEXUS_BUS)')
    a = ap.parse_args(argv)
    s = run_cycle(a.out, a.config, a.seed, a.extra_pools, a.only, a.bus or os.environ.get('NEXUS_BUS'))
    print(json.dumps(s, indent=2))
    return 0


if __name__ == '__main__':
    sys.exit(main())
