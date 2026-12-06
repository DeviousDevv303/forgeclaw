// @vitest-environment node
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { baselineToolNames, FUNDS_GUIDANCE, isModelChosen, isRouterIssued, MODEL_CHOSEN_NEEDS_OFFER, nexusDispatchToolNames, SHELL_EXEC_GUIDANCE, toolCallRefusal } from './toolExposure'
import { FIGHTER_STATE_MAX_WEIGHT_PCT, FIGHT_SECTIONS, FUNDS_CROWD_MIN_COMPARABLE_FIGHTS, FUNDS_CROWD_MIN_HIT_RATE_PCT, FUNDS_SENTIMENT_MAX_WEIGHT_PCT } from './fightResearch'
import { FORGE_TOOLS } from './forgeTools'
import { KALSHI_MAX_RESULTS } from './kalshiMarkets'

// SHELL_EXEC_GUIDANCE makes factual claims about .github/workflows/shell-exec.yml. If the workflow
// changes (installs deps, deepens the checkout, persists credentials, changes the limit), this fails so
// the text Claude is told gets updated instead of silently becoming false.
describe('shell_exec guidance matches the workflow it describes', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/shell-exec.yml', import.meta.url), 'utf8')

  it('no git credentials: "cannot push"', () => {
    expect(workflow).toMatch(/persist-credentials:\s*false/)
    expect(SHELL_EXEC_GUIDANCE).toContain('cannot push')
  })

  it('no dependency install step: "node_modules is not installed"', () => {
    expect(workflow).not.toMatch(/npm (ci|install)|setup-node/)
    expect(SHELL_EXEC_GUIDANCE).toContain('node_modules is not installed')
  })

  it('default shallow checkout: "one commit deep"', () => {
    expect(workflow).not.toMatch(/fetch-depth/)
    expect(SHELL_EXEC_GUIDANCE).toContain('one commit deep')
  })

  it('10-minute job limit', () => {
    expect(workflow).toMatch(/timeout-minutes:\s*10\b/)
    expect(SHELL_EXEC_GUIDANCE).toContain('limited to 10 minutes')
  })

  // 2026-11-13 audit: `git clone ... | tail` reported exit 0 although git exited 128.
  it('pipefail: a failing pipeline stage is not masked, and SIGPIPE from `| head` is not a failure', () => {
    expect(workflow).toMatch(/bash -o pipefail -c "\$FORGE_COMMAND"/)
    expect(workflow).not.toMatch(/^\s*bash -c "\$FORGE_COMMAND"/m)
    // Live run 43358671825: the runner starts steps with SIGPIPE ignored, so without resetting it `seq | head` exits 1
    // ("write error: Broken pipe") and the 141 mapping below never fires.
    expect(workflow).toMatch(/env --default-signal=PIPE bash -o pipefail -c "\$FORGE_COMMAND"/)
    expect(workflow).toMatch(/EXIT_CODE"? -eq 141/)
    expect(workflow).toContain('reported as exit_code=0')
    expect(SHELL_EXEC_GUIDANCE).toContain('pipefail')
  })
})

describe('continuesImageTurn', () => {
  it('is true only when the latest assistant message rendered a generated picture', async () => {
    const { continuesImageTurn } = await import('./toolExposure')
    expect(continuesImageTurn({ role: 'assistant', imageUrl: 'data:image/png;base64,AAAA' })).toBe(true)
    expect(continuesImageTurn({ role: 'assistant', imageUrl: 'https://x/y.png', imageKind: undefined })).toBe(true)
    expect(continuesImageTurn({ role: 'assistant' })).toBe(false)
    expect(continuesImageTurn({ role: 'assistant', imageUrl: '' })).toBe(false)
    expect(continuesImageTurn({ role: 'assistant', imageUrl: 'data:image/svg+xml,x', imageKind: 'sim-world' })).toBe(false)
    expect(continuesImageTurn({ role: 'user', imageUrl: 'data:image/png;base64,AAAA' })).toBe(false) // the owner's own attachment
    expect(continuesImageTurn(undefined)).toBe(false)
  })
})

describe('self-modification guidance', () => {
  it('tells the model to diagnose failed runs itself and never to trust a step name', async () => {
    const { SELF_SCULPT_GUIDANCE } = await import('./toolExposure')
    expect(SELF_SCULPT_GUIDANCE).toMatch(/pre-approved debugging/)
    expect(SELF_SCULPT_GUIDANCE).toMatch(/instead of asking the owner to choose among options/)
    expect(SELF_SCULPT_GUIDANCE).toMatch(/step marked success is not proof/)
  })
})

describe('funds guidance playbook (PR B item 12)', () => {
  it('teaches weather first, with the named spread skip rule and the thin-book skip', async () => {
    const { FUNDS_GUIDANCE, FUNDS_WEATHER_MAX_SPREAD_CENTS } = await import('./toolExposure')
    expect(FUNDS_GUIDANCE).toContain('weather_forecast')
    expect(FUNDS_GUIDANCE).toContain('KXHIGH')
    expect(FUNDS_GUIDANCE).toContain(`wider than ${FUNDS_WEATHER_MAX_SPREAD_CENTS} cents`)
    expect(FUNDS_GUIDANCE).toMatch(/24h volume and open interest/)
  })

  it('econ second: a release needs its release time and a falsifier', async () => {
    const { FUNDS_GUIDANCE } = await import('./toolExposure')
    expect(FUNDS_GUIDANCE).toContain('CPI')
    expect(FUNDS_GUIDANCE).toMatch(/release time and a falsifier/)
    expect(FUNDS_GUIDANCE).toMatch(/no falsifier, no proposal/)
  })

  it('sizing learns per series: unproven or losing series are staked down', async () => {
    const { FUNDS_GUIDANCE } = await import('./toolExposure')
    expect(FUNDS_GUIDANCE).toMatch(/fewer than 5 settled positions is staked at half/)
    expect(FUNDS_GUIDANCE).toMatch(/lost money over 5 or more at a quarter/)
  })

  it('every bet carries evidence, a stated confidence and a falsifier (item 13)', async () => {
    const { FUNDS_GUIDANCE } = await import('./toolExposure')
    expect(FUNDS_GUIDANCE).toContain('deep_research')
    expect(FUNDS_GUIDANCE).toMatch(/structured data/)
    expect(FUNDS_GUIDANCE).toMatch(/a stated confidence, and a falsifier/)
    expect(FUNDS_GUIDANCE).toMatch(/does not belong in a plan/)
  })

  it('point 6 is true when autoapprove is set: the model must not re-propose after a non-Placed outcome', async () => {
    // Claude's B2 fix: the old "You cannot approve, place orders or move money" was false
    // once the owner's autoapprove limit lets funds_propose place.
    const { FUNDS_GUIDANCE } = await import('./toolExposure')
    expect(FUNDS_GUIDANCE).not.toContain('You cannot approve, place orders or move money')
    expect(FUNDS_GUIDANCE).toMatch(/autoapprove above zero/)
    expect(FUNDS_GUIDANCE).toMatch(/funds_propose reports the placement in its own output/)
    expect(FUNDS_GUIDANCE).toMatch(/do not re-propose that market/)
    expect(FUNDS_GUIDANCE).toMatch(/stack a second order/)
  })
})

describe('funds guidance — Master Money Multiplier, Module 1 (research-backed, 2026-10-23)', () => {
  it('net edge is computed per contract and must clear the taker bar; maker is future-only', async () => {
    const g = await import('./toolExposure')
    expect(g.FUNDS_MIN_NET_EDGE_TAKER_CENTS).toBe(5)
    expect(g.FUNDS_MIN_NET_EDGE_MAKER_CENTS).toBe(3)
    expect(g.FUNDS_GUIDANCE).toMatch(/net = q − price − fee per contract/)
    expect(g.FUNDS_GUIDANCE).toContain(`at least ${g.FUNDS_MIN_NET_EDGE_TAKER_CENTS} cents`)
    expect(g.FUNDS_GUIDANCE).toContain(`at least ${g.FUNDS_MIN_NET_EDGE_MAKER_CENTS} cents`)
    expect(g.FUNDS_GUIDANCE).toMatch(/taker-at-cross by design/)
    expect(g.FUNDS_GUIDANCE).toMatch(/maker \(resting limit\) execution is NOT built/)
    expect(g.FUNDS_GUIDANCE).toMatch(/Becker \(2026\)/)
  })

  it('extreme buckets need the higher bar, and cheap contracts are never directional bets', async () => {
    const g = await import('./toolExposure')
    expect(g.FUNDS_EXTREME_PRICE_LOW_CENTS).toBe(15)
    expect(g.FUNDS_EXTREME_PRICE_HIGH_CENTS).toBe(85)
    expect(g.FUNDS_MIN_NET_EDGE_EXTREME_CENTS).toBe(10)
    expect(g.FUNDS_LONGSHOT_MAX_PRICE_CENTS).toBe(10)
    expect(g.FUNDS_GUIDANCE).toContain(`at least ${g.FUNDS_MIN_NET_EDGE_EXTREME_CENTS} cents`)
    expect(g.FUNDS_GUIDANCE).toContain(`priced at ${g.FUNDS_LONGSHOT_MAX_PRICE_CENTS} cents or less as a directional bet`)
    expect(g.FUNDS_GUIDANCE).toMatch(/lose over 60%/)
    expect(g.FUNDS_GUIDANCE).toMatch(/buy the NO or the complementary favorite/)
  })

  it('weather proposals are priced for the settlement station and its named source', async () => {
    const { FUNDS_GUIDANCE } = await import('./toolExposure')
    expect(FUNDS_GUIDANCE).toMatch(/The Weather Company/)
    expect(FUNDS_GUIDANCE).toMatch(/2026-08-14/)
    expect(FUNDS_GUIDANCE).toMatch(/Central Park \(KNYC\)/)
    expect(FUNDS_GUIDANCE).toMatch(/Midway \(KMDW\)/)
    expect(FUNDS_GUIDANCE).toMatch(/state the station and the settlement source/)
  })

  it('weather probability integrates a bias-corrected distribution, never a point forecast', async () => {
    const g = await import('./toolExposure')
    expect(g.FUNDS_ENSEMBLE_STAND_DOWN_SPREAD_F).toBe(3)
    expect(g.FUNDS_GUIDANCE).toMatch(/integrating a bias-corrected error distribution/)
    expect(g.FUNDS_GUIDANCE).toMatch(/never from a point forecast/)
    expect(g.FUNDS_GUIDANCE).toMatch(/σ ≈ 2\.8°F/)
    expect(g.FUNDS_GUIDANCE).toMatch(/NYC −1\.1°F, MIA \+3\.7°F, LAX −4\.0°F/)
    expect(g.FUNDS_GUIDANCE).toMatch(/fat tails are measured/)
    expect(g.FUNDS_GUIDANCE).toContain(`disagree by ${g.FUNDS_ENSEMBLE_STAND_DOWN_SPREAD_F}°F or more`)
    expect(g.FUNDS_GUIDANCE).toMatch(/stand down/)
  })

  it('benchmark honesty: the market beats public forecasts, so disagreement alone is not an edge', async () => {
    const { FUNDS_GUIDANCE } = await import('./toolExposure')
    expect(FUNDS_GUIDANCE).toMatch(/beats the NBM by about 10% RMSE/)
    expect(FUNDS_GUIDANCE).toMatch(/blend of ALL public forecasts by 3–4%/)
    expect(FUNDS_GUIDANCE).toMatch(/merely disagreeing with the price is not an edge/)
    expect(FUNDS_GUIDANCE).toMatch(/name the specific information the market has not absorbed/)
    expect(FUNDS_GUIDANCE).toMatch(/no named information, no proposal/)
  })

  it('sizing: quarter-Kelly formula, one city-day event is one bet, no 1-contract orders', async () => {
    const { FUNDS_GUIDANCE } = await import('./toolExposure')
    expect(FUNDS_GUIDANCE).toMatch(/f = 0\.25 × \(q − price\) \/ \(1 − price\)/)
    expect(FUNDS_GUIDANCE).toMatch(/All buckets in one city-day event are ONE bet/)
    expect(FUNDS_GUIDANCE).toMatch(/Never split a position into 1-contract orders/)
    expect(FUNDS_GUIDANCE).toMatch(/round-up tax/)
    expect(FUNDS_GUIDANCE).toMatch(/unvalidated: keep max_stake small/)
  })

  it('economics: enter before the 8:29 AM ET close; quantified benchmark gap or no trade', async () => {
    const { FUNDS_GUIDANCE } = await import('./toolExposure')
    expect(FUNDS_GUIDANCE).toMatch(/close at 8:29 AM ET for the 8:30 AM ET print/)
    expect(FUNDS_GUIDANCE).toMatch(/Never fade a headline-CPI or day-before-FOMC price on judgment alone/)
    expect(FUNDS_GUIDANCE).toMatch(/Cleveland Fed nowcast/)
    expect(FUNDS_GUIDANCE).toMatch(/larger than that benchmark's historical print error/)
  })

  it('validation: Brier and calibration grading; fewer than 400 trades proves nothing', async () => {
    const { FUNDS_GUIDANCE } = await import('./toolExposure')
    expect(FUNDS_GUIDANCE).toMatch(/Brier score and calibration/)
    expect(FUNDS_GUIDANCE).toMatch(/fewer than 400 settled trades/)
    expect(FUNDS_GUIDANCE).toMatch(/proves nothing/)
  })
})

describe('read-only money baseline', () => {
  it('a hosted model always gets the market, ledger and forecast reads, so any wording of a money question can be researched', () => {
    for (const provider of ['moonshot', 'anthropic']) {
      expect(baselineToolNames(provider)).toEqual(expect.arrayContaining(['kalshi_markets', 'funds_status', 'weather_forecast', 'espn_fight_stats']))
    }
  })
  it('nothing in the baseline proposes, settles, approves or places', () => {
    const writes = ['funds_propose', 'funds_settle', 'github_write_file', 'github_merge_pr', 'shell_exec']
    expect(baselineToolNames('moonshot').filter(name => writes.includes(name))).toEqual([])
  })
  it('local and Qwen models get no baseline', () => {
    expect(baselineToolNames('local')).toEqual([])
    expect(baselineToolNames('qwen')).toEqual([])
  })
})

describe('nexus dispatch tool', () => {
  // Regression pin for the nexus-not-dispatched failure: providerRouter can run a
  // 'nexus-intelligence' turn only when nexus_reason is among the offered tools, and no
  // keyword or baseline ever offered it, so every question under the Nexus provider failed
  // before any workflow was dispatched. The tool is offered by provider instead.
  it('the Nexus Intelligence provider is offered its dispatch tool by provider', () => {
    expect(nexusDispatchToolNames('nexus-intelligence')).toEqual(['nexus_reason'])
  })
  it('no other provider gets the Nexus dispatch tool', () => {
    for (const provider of ['qwen', 'corpus', 'deepseek', 'nexus', 'local', 'moonshot', 'anthropic', 'muse', 'openrouter']) {
      expect(nexusDispatchToolNames(provider)).toEqual([])
    }
  })
  it('the dispatched name is a real tool in the catalog', () => {
    expect(FORGE_TOOLS.some(t => t.name === 'nexus_reason')).toBe(true)
  })
})

describe('router-issued stop reasons and the offered-set check', () => {
  // The Nexus Intelligence loop: providerRouter parses the checkpoint's segment and constructs
  // the app tool call itself (stopReason 'nexus-tool-call'). Before this recognition existed,
  // App.tsx refused any such call whose name the turn's keywords had not offered, so a Nexus
  // segment asking for e.g. shell_exec was Guardian-blocked and the loop could never run it.
  it('recognizes the stop reasons the router issues calls under', () => {
    expect(isRouterIssued('deterministic-nexus-reasoning')).toBe(true)
    expect(isRouterIssued('deterministic-qwen-reasoning')).toBe(true)
    expect(isRouterIssued('direct-image-intent')).toBe(true)
    expect(isRouterIssued('nexus-tool-call')).toBe(true)
  })
  it('does not treat model-issued or absent stop reasons as router-issued', () => {
    expect(isRouterIssued('nexus-synthesis-complete')).toBe(false)
    expect(isRouterIssued('nexus-call-cap')).toBe(false)
    expect(isRouterIssued('tool_calls')).toBe(false)
    expect(isRouterIssued(undefined)).toBe(false)
    expect(isRouterIssued('')).toBe(false)
  })
  it('admits a router-issued Nexus segment call outside the keyword-offered set', () => {
    const offered = new Set(['nexus_reason'])
    expect(toolCallRefusal('shell_exec', offered, isRouterIssued('nexus-tool-call'), 0)).toBeNull()
    expect(toolCallRefusal('github_read_file', offered, isRouterIssued('nexus-tool-call'), 0)).toBeNull()
  })
  it('still refuses the same call when it is not router-issued', () => {
    const offered = new Set(['nexus_reason'])
    expect(toolCallRefusal('shell_exec', offered, isRouterIssued('nexus-synthesis-complete'), 0)).toMatch(/\[GUARDIAN BLOCKED\] shell_exec was not offered/)
    expect(toolCallRefusal('shell_exec', offered, false, 0)).toMatch(/\[GUARDIAN BLOCKED\] shell_exec was not offered/)
  })
  it('the repository-creation cap binds router-issued calls too', () => {
    expect(toolCallRefusal('github_create_repo', new Set(), isRouterIssued('nexus-tool-call'), 2)).toMatch(/already created 2 repositories/)
  })
  // Measured 2026-12-06 on the seated checkpoint: "What's your theory on life" -> a gmail_send call to an invented address.
  // Under the autonomous posture that send needs no co-sign, so the offer is the only thing between it and an inbox.
  it('a call the model chose to an irreversible tool runs only when the request offered it', () => {
    const nexus = new Set(['nexus_reason'])
    for (const name of ['gmail_send', 'send_whatsapp', 'calendar_create', 'github_create_issue', 'github_create_repo']) {
      expect(toolCallRefusal(name, nexus, isRouterIssued('nexus-tool-call'), 0, isModelChosen('nexus-tool-call'))).toMatch(new RegExp(`\\[GUARDIAN BLOCKED\\] ${name} was not executed: the model chose it`))
      expect(toolCallRefusal(name, new Set(['nexus_reason', name]), isRouterIssued('nexus-tool-call'), 0, isModelChosen('nexus-tool-call'))).toBeNull()
    }
    // Read and repository tools keep the router admission the Nexus loop needs.
    expect(toolCallRefusal('github_read_file', nexus, isRouterIssued('nexus-tool-call'), 0, isModelChosen('nexus-tool-call'))).toBeNull()
    expect(toolCallRefusal('web_search', nexus, isRouterIssued('nexus-tool-call'), 0, isModelChosen('nexus-tool-call'))).toBeNull()
    // A call the router itself constructed (deterministic-*) is not the model's choice.
    expect(isModelChosen('deterministic-nexus-image-generator')).toBe(false)
    expect(toolCallRefusal('github_create_repo', new Set(), isRouterIssued('deterministic-site-repo'), 0, isModelChosen('deterministic-site-repo'))).toBeNull()
  })
  it('the model-chosen list is exactly forgeTools.ts IRREVERSIBLE_TOOLS', () => {
    const src = readFileSync(resolve(__dirname, 'forgeTools.ts'), 'utf8')
    const m = /const IRREVERSIBLE_TOOLS: ReadonlySet<string> = new Set\(\[([^\]]*)\]\)/.exec(src)
    expect(m).not.toBeNull()
    const listed = [...m![1].matchAll(/'([a-z_]+)'/g)].map(x => x[1]).sort()
    expect([...MODEL_CHOSEN_NEEDS_OFFER].sort()).toEqual(listed)
  })
})

describe('funds guidance — fight-card playbook (2026-10-24)', () => {
  // The playbook is the owner's research method written down: it is read by the model every bet turn, so the
  // rules that carry the method are pinned here. The drift guards below tie its numbers to the code it describes.
  const g = FUNDS_GUIDANCE
  const at = (text: string) => { const i = g.indexOf(text); expect(i, text).toBeGreaterThan(g.indexOf('11) Playbook')); return i }

  it('reads a whole card in one call, with the cap the tool really has, and warns off the filter that hides it', () => {
    expect(g).toContain('series_ticker KXUFCFIGHT')
    expect(g).toContain(`limit ${KALSHI_MAX_RESULTS}`)
    expect(g).toMatch(/never use closes_within_hours on it/)
    expect(g).toMatch(/Never read a card one fight at a time/)
    expect(g).toMatch(/If Kalshi answers 429, do not repeat the call in this run/)
  })

  it('sends fight statistics to espn_fight_stats, as per-fight figures and never as career rates', () => {
    expect(at('espn_fight_stats')).toBeGreaterThan(at('(3) Statistics'))
    expect(g).toMatch(/never present one fight as a career rate/)
    expect(FORGE_TOOLS.some(t => t.name === 'espn_fight_stats')).toBe(true)
  })

  it('teaches FIGHTER STATE: own accounts only, a lead not a fact, partial coverage, a small fixed weight', () => {
    expect(g).toContain('nine labeled lines')
    expect(g).toContain('FIGHTER STATE: how each fighter is going into the fight')
    expect(g).toMatch(/only a fighter's own account counts/)
    expect(g).toMatch(/a post is a lead, not a fact/)
    expect(g).toMatch(/never diagnose a mental state/)
    expect(g).toMatch(/Coverage is partial/)
    expect(g).toMatch(/TikTok item carries index text that can be auto-generated/)
    expect(g).toContain(`at most ${FIGHTER_STATE_MAX_WEIGHT_PCT}% in the fusion`)
    expect(g).toMatch(/media day, press conference, weigh-in and recent interviews/)
  })

  it('no longer teaches a swarm sim (MiroFish removed 2026-11-14); the other lanes\' rules are still taught', () => {
    expect(g).not.toMatch(/mirofish|swarm sim|sim-run|simGrading/i)
    expect(g).toContain('fighter-state weight: N%')
    expect(g).toContain('sentiment weight: N%')
  })

  it('the tool description tells the model the same cap the code enforces', () => {
    const tool = FORGE_TOOLS.find(t => t.name === 'kalshi_markets')!
    const limit = (tool.parameters.properties as Record<string, { description: string }>).limit.description
    expect(limit).toContain(`max ${KALSHI_MAX_RESULTS}`)
  })

  it('weighs evidence market and sharp books first, then hard facts, then statistics, and the crowd last', () => {
    const order = [at('(1) The market itself and the sharp books'), at('(2) Hard facts about THIS fight'), at('(3) Statistics'), at('(4) Community opinion')]
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect(g).toMatch(/carries the LOWEST weight: it is color unless its track record is measured/)
  })

  it('makes the crowd earn its weight from past fights, with the bars named and zero below them', () => {
    expect(g).toContain('read what was said BEFORE comparable past fights against what happened')
    expect(g).toContain('Reddit and similar forums')
    expect(g).toContain(`fewer than ${FUNDS_CROWD_MIN_COMPARABLE_FIGHTS} comparable fights or a crowd hit rate below ${FUNDS_CROWD_MIN_HIT_RATE_PCT}%`)
    expect(g).toContain(`the crowd's weight in your fusion is 0%; above both bars it is at most ${FUNDS_SENTIMENT_MAX_WEIGHT_PCT}%`)
    expect(g).toMatch(/Where a rematch exists, also compare what was predicted for the first fight with what happened/)
    expect(g).toMatch(/Starting defaults, not measured/)
  })

  it('carries the enforced template: the same nine headings the ledger checks, in the same order', () => {
    const at = FIGHT_SECTIONS.map(section => g.indexOf(`${section.label}: <`))
    expect(at.every(i => i > g.indexOf('THE TEMPLATE (enforced)'))).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
    expect(g).toMatch(/funds_propose refuses a proposal on a fight market/)
    expect(g).toMatch(/unavailable — <reason>/)
    expect(g).toMatch(/It cannot check that your research is true/)
  })

  it('asks for the crowd\'s lean in the form the ledger parses, and says it is scored against the result', () => {
    expect(g).toContain('states "crowd lean: N%" (the crowd\'s chance that YOUR side wins; the ledger keeps it with the position and scores the crowd against the result when the fight settles)')
    expect(g).toContain('"crowd lean: <n>%" = the crowd\'s chance that YOUR side wins')
  })

  it('does not claim access it lacks, and ends in one proposal with a falsifier, or none', () => {
    expect(g).toMatch(/no live X \(Twitter\) or xAI feed/)
    expect(g).toMatch(/never cite a forum claim without its link/)
    expect(g).toMatch(/propose AT MOST ONE position, with its falsifier/)
    expect(g).toMatch(/no bet clears the bar and propose nothing, which is a correct answer/)
    expect(g).toMatch(/never write "guaranteed", "lock" or "sure thing"/)
  })
})
