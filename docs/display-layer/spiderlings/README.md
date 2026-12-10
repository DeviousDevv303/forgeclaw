# Spiderlings on the throne rig (v1, with the amended brief)

Built by the Claude lane at the owner's directive (2026-11-04). Spiders live on the existing `ThroneRig` — since 2026-11-10 the rig is
mounted by default in the app (the `?rig=1` preview flag was removed by owner order); painted onto the
backdrop. They leave the chair, run the painted cables to their task cubes, and climb back to the circle at the throne's chest when the
tool answers. App path only: nothing under `.github/`, no workflow, no file the exam anchor pins.

## See it
- Default (no parameters): live. Spiders appear only for real tool events from the running app. Idle means nothing is drawn.
- `?spiders=demo`: a **scripted demo**, labelled `DEMO · simulated events · not live` on the panel and `data-source=demo`.
  It feeds its own ledger and never reads, or mixes into, the live one.

## Two kinds of spider (claim-to-diff)
| Kind | Code | Reads | Counted | Look |
|---|---|---|---|---|
| **Event spider** | `drawSpiders` (`spiderDraw.ts`) from the ledger (`src/lib/spiderlings.ts`) | the ForgeOps tool events only | yes: every counter traces to a ledger line | coloured halo = state (working blue, returned green, flagged red, unknown grey and dashed) |
| **Ambient spider** | `drawAmbient` from `spiderAmbient.ts` | nothing but (seed, time) — a test asserts the module imports no event or ledger code | never | no halo, no tag; labelled on the panel "ambient life · seed N · not tool events, not counted" |

The canvas publishes them separately: `data-spiders-drawn` (event spiders, compared with the ledger by the browser tests) and
`data-ambient-drawn` / `data-ambient-sig` (ambient).

**Look** (v4, built to the owner's reference photos (since removed by owner ruling); renderer `src/components/spiderRender.ts`): a furred creature, not line art — no outline anywhere, the lit edge is rim light on hair; hundreds of fine strands in a fixed hashed pattern (no flicker); filled, tapered, crouched legs (femur rising from the body, tibia down, pair I raised forward) with fuzzy white joint bands; red abdomen with white front band and spots; black velvet cephalothorax with broad white side bands; glossy eyes. Two morphs: *carneus* (7511) and *red* (7509: red cephalothorax and abdomen, blue-black legs). Authorship and the dated directives: `docs/spiderlings/AUTHORSHIP.md`. **At rest it turns to face the viewer** (`drawSpiderFront`): two huge glossy forward eyes with catchlights, smaller laterals, a white fringe under the eyes, blue-green chelicerae, fuzzy white-tipped palps, the red abdomen rising behind the head, legs planted wide in an alert stance — the face is what makes it a character; travelling, it is drawn from above. **Silk** is not a neural line: thin, pale, slight sag, normal compositing, no glow, no pulse.

**Ambient behaviour** is a seeded, weighted behaviour tree per 7 s epoch (idle, groom, hop to another painted node, build a web), with a
counter-based hash of (seed, actor, epoch), never a running RNG, plus one wall spider on the chair's left rail that climbs, slips,
catches itself on a line of silk, and comes back down. The scene is a pure function of (seed, time).
- `?spiderSeed=N` names the seed (default **11**); `?spiderFreeze=MS` freezes the ambient clock (a reproducible frame);
  `?ambient=0` turns ambient off; `prefers-reduced-motion` turns it off too.
- **Screenshots `9-ambient-seed11-t2500`, `-t11000`, `-t19500` and `9-ambient-seed12-t11000` are captured under those exact
  parameters**: load `?rig=1&spiderSeed=11&spiderFreeze=2500` and the ambient scene is the same (the A1 check compares the scene
  signature across two loads). Close-ups `10-anatomy-hopper` (from above, mid-jump), `11-anatomy-wall` and `12-anatomy-face` (at rest, facing the viewer) are seed 11 at 2.5 s, 3x.

## Behaviour (owner's terrain, realism and stealth passes, 2026-11-04)
- **Stalking, saccadic:** an outbound spider creeps low in 3–5 bursts with statue freezes between them (legs stop in a freeze); never
  constant speed (`saccade` in `spiderRoutes.ts`). Paths keep to the painted cables and cube edges.
- **Outcome-encoded return:** clean returns are calm and direct; flagged returns are fast (60% of the time), in short jerky bursts,
  weaving across the line, trailing red silk.
- **Terrain:** `surfaceAt` tells the throne's faces from the network floor; climbing a face of the throne pitches the body (foreshortened,
  pair I reaching over the edge, pair IV pushing). Contact shadows follow the surface: a wide flat pool on the floor, a tight offset
  shadow on a vertical face (the wall spider, the throne).
- **Jumps:** a crouch before takeoff, a silk dragline on every hop, landing compression that settles.
- **Escape reflex:** a big state change (objective received, mission complete or blocked, reset, a tool failure) makes every ambient
  spider drop on its dragline and hang motionless, then climb back cautiously. Ambient receives only the TIMES of those events, never
  what they were, so it still claims nothing and stays a pure function of (seed, time, startle times).
- **Attention:** a resting spider turns its head toward the owner's pointer while it moves, otherwise toward the turning cube.
- **Life at rest:** statue-still is the resting state (idle is weighted far above hopping); palps wave slowly, groom now and then; the
  abdomen breathes; eyeshine catchlights take the scene's light colour (the same tone as the cube and cables).
- **Head tilt, lean, crouch (owner, 2026-11-04):** the head turns on its own at the neck, holding an angle and snapping to the next
  (a jumping spider's scan), forward while it travels; the weight shifts side to side (near legs fold, far legs reach, feet planted);
  it gathers into a deep crouch before every jump and sometimes sits in a watching crouch. Outbound event spiders stalk crouched and
  scan with their heads in each freeze. All seeded and pure (`scanHead`, `leanAt`).
- Pose sheets: `docs/spiderlings/v4-poses.png` (standing, climbing, landing, attending) and `v4-poses-head-lean-crouch.png`.
- **Not built (said plainly):** leg-by-leg inverse kinematics over real ledge geometry (feet at different heights on the armrest and
  platform) and hiding behind a cube edge. The painting carries no depth map, so v4 classifies surfaces by region and pitches the body;
  per-foot terrain contact needs ledge geometry traced on the painting first.

## What a spider is
| Ledger line | Comes from (already emitted, `src/types/forgeOps.ts`) | On screen |
|---|---|---|
| `out` | `TOOL_START` | a spider leaves the seat, runs the cable to its node, works there |
| `returned` | `TOOL_SUCCESS` | climbs the thigh-light back to the chest circle; green ring on docking |
| `flagged` | `TOOL_FAILURE` | same journey trailing red thread; red ring |
| `unresolved` | `MISSION_COMPLETE` / `MISSION_BLOCKED` / `RESET` with the tool unanswered | grey marker that fades (not counted as returned) |
| unknown (derived, not stored) | a start unanswered past its tool's timeout | grey dashed marker, still; never drawn as working |

Channels: `browser_run` → browser; `shell_exec`, `shell_patch`, `sculpt_self`, `run_js` → sandbox; `qwen_reason`, `ask_qwen`,
`github_*`, `web_search`, `http_fetch`, … → network. Local tools (`memory_*`, `funds_*`, `spawn_agent`, …) get no spider.
Timeouts come from the repo's own limits (browser-agent 12 min, shell-exec 10 min, qwen3-8b 30 min).

## Surface laws
- **No decorative spiders.** A spider exists only for a ledger run; the canvas publishes what it drew (`data-spiders-drawn`,
  `data-spider-phases`) and the browser tests compare that with the ledger.
- **Every number traces to lines.** The counters are counted from the ledger lines (never a separate tally); the panel lists the
  lines with their times and says `showing the newest 12 of N lines` when it truncates.
- **"As of" and "since".** The panel states when it was computed and when counting started (this session).
- **Staleness.** An unanswered start past its timeout reads UNKNOWN, with the reason in its line.

## Anchors (backdrop pixels, 1536×1024)
Seat (770, 505) → cable sockets (572,610) browser / (770,540) network / (958,610) sandbox → task cube. Far nodes are painted floor cubes
(browser 440,655; sandbox 1104,660; network 1335,548); near nodes (548,690; 996,692; 772,648) are used when a phone's `cover` crop hides
the far one. Return: up the thigh-light (580,548 / 955,548) to the chest circle (760,298).

## Limits (said plainly)
- Events carry no run id yet (v2): an end event is paired with the OLDEST unanswered start of the same tool. Two concurrent runs of one
  tool can swap outcomes; counts stay correct.
- The rig canvas sits behind the chat, so during a real turn the message cards cover much of the painting (most of it on a phone); the
  panel and the node tags are the readout there. The demo shows the spiders unobstructed.
- Muse-runner feeds (grading, training) are v2; there is no event for them in the app.

## Tests
- Unit: `src/lib/spiderlings.test.ts` (ledger, counters, staleness, invariants), `src/components/spiderRoutes.test.ts` (anchors, paths, poses), `src/components/spiderAmbient.test.ts` (seeded determinism, behaviour tree, wall spider, silk sag, webs, the import boundary),
  `src/components/spiderPanel.test.tsx` (panel and rig wiring, idle canary, DEMO flag, ambient note, reduced motion).
- Browser: `e2e.cjs` here, against the production build, desktop 1100×900 and phone 443×853, GitHub stubbed with the real runner result
  files; results in `e2e-results.json`, screenshots next to it (`1-idle` … `8-demo-final`, `9-ambient-*`, `-desktop` / `-phone`; close-ups `10-`, `11-` desktop).
  `node docs/display-layer/spiderlings/e2e.cjs docs/display-layer/spiderlings` after `vite build && vite preview --port 4173`.

## The tab rider (owner, 2026-12-10: "climb that down and ride their little web down")
The first spider on the app itself rather than the painting. `src/components/spiderUI.ts` (pure behaviour) and
`SpiderRiderOverlay.tsx` (a `pointer-events: none` canvas in FRONT of the UI, z 25). Any element marked `data-spider-perch="<id>"`
is a perch; the tab buttons are marked today, so a restored Nexus tab is a perch with no extra code.
- **Moves:** walks the tabs' underline in stalking bursts when close, jumps with a dragline when far; perches facing the viewer;
  rappels down its silk below the bar (drop with a silk-stretch bounce, pendulum sway, slow twist), then climbs back hand over hand.
- **Reacts:** goes to the active tab most often; while the agent is busy (executing/streaming) rides more often and ~45% deeper;
  a tab switch or a big event (tool failure, mission end, reset, new objective) is a startle: it reels straight up and freezes.
- **Law:** ambient; claims nothing, counted nowhere, imports no ledger or event type (test-enforced). Pure in (seed, time, perches,
  history, startles); `?spiderFreeze=MS` reproduces a frame; off with `?ambient=0` and reduced motion; hidden while a
  `data-spider-hush` view (the picture lightbox) is open.
- Screenshots: `13-rider-hang-phone.png` (seed 11, `?spiderFreeze=11150`, 443 px), `13-rider-perch-desktop.png` (`?spiderFreeze=300`).
