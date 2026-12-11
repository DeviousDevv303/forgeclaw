# `/osint` command traceability

Base commit: `d023ce399a650dc0ca207600c9f399c4a5bc4ab8`
Branch: `feat/osint-command`

## Claim → diff

| Directive claim | Implementation evidence |
| --- | --- |
| Whole-message `/osint <target>` parser with usage and target classification | `src/lib/osint.ts`: `parseOsintCommand`, `classifyOsintTarget`, six target types, 1,200-character cap |
| Pruned OSINT Framework source map with MIT attribution | `src/lib/osintSources.json`: username, email, phone, domain/IP, person name and topic sources; upstream attribution and license URL retained |
| Hosted planning → parallel read-only agents → synthesis | `src/lib/osintRunner.ts`: `runOsintRequest`; uses the existing hosted provider picker and `runSubAgent`, then one synthesis call |
| `web_search` plus GET-only `http_fetch` | `OSINT_CHILD_TOOLS` in `src/lib/osint.ts`; `ToolContext.readOnlyHttpGet` and the `http_fetch` guard in `src/lib/forgeTools.ts` reject non-GET/body requests for the child context |
| Honest evidence labels and unchecked account-gated sources | OSINT planner/child/synthesis prompts plus `formatOsint`; every report explicitly defines confirmed finding, claim and unchecked source |
| Owner/family-only command | `src/App.tsx` visitor gate beside `/swarm`; `src/appOsint.test.tsx` verifies no provider/research request is made for a public visitor |
| CORPUS provider/model attribution | `src/App.tsx` records child results and the final OSINT report with the hosted provider/model that actually ran it |

## Verification

- `npm run build` — passed; existing App hook-dependency warnings remain unchanged.
- `npm run test:run` — passed: 3,608 passed, 14 skipped, 1 skipped file.
- Focused OSINT/swarm suite — passed: 19 tests.
- `git diff --check` — passed.

Mobile shell smoke captures are checked in at `artifacts/screenshots/osint-375x667.png` and `artifacts/screenshots/osint-412x915.png`. They verify the responsive ForgeClaw surface at the requested sizes. A completed hosted-model report screenshot is not claimed because this sandbox has no live provider response to reproduce; the visitor gate and provider orchestration are covered by automated tests instead.

The local full-suite verification identifier is `local-vitest-2026-12-11T04:49:09Z` (the run began at that timestamp). A GitHub Actions gate run ID should be added to the pull request after the remote workflow completes.

## Scope limit

Version 1 never logs in, submits forms, performs bulk scraping, or treats a search snippet as a fetched page. Account-gated sources remain visible as unchecked links. The bundled map is intentionally a pruned subset of the upstream framework.
