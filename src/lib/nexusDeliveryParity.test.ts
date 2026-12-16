// @vitest-environment jsdom
// Parity pin: the delivery reconciler rebuilds the nexus_reason tool result itself (forgeTools.ts is a protected path and
// is not changed for it). This runs the REAL executeTool('nexus_reason') against a scripted GitHub and requires the
// reconciler's text to match it byte for byte, so the two can never drift apart unnoticed. It also proves the dispatch is
// visible through the run journal, which is how the page records it (watchNexusDispatches).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NEXUS_CHECKPOINT_SHA256 } from './ai/nexusSeat'
import { executeTool, type ToolContext } from './forgeTools'
import { nexusToolResultText, watchNexusDispatches } from './nexusDelivery'
import { createRunJournal, setActiveRunJournal } from './runRollback'

const SEGMENT = '<|route:direct|><|answer|>Life records itself.<|/answer|><|end|>'
const RUN_URL = 'https://github.com/DeviousDevv303/forgeclaw/actions/runs/49880346858'
let invocation = ''
let sha = NEXUS_CHECKPOINT_SHA256

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input)
    if (url.includes('/nexus-intelligence.yml/dispatches')) { invocation = JSON.parse(String(init.body)).inputs.invocation_id; return new Response(null, { status: 204 }) }
    const run = { id: 49880346858, run_number: 412, name: 'Nexus Intelligence', display_title: `Nexus Intelligence ${invocation}`, event: 'workflow_dispatch', head_branch: 'main', status: 'completed', conclusion: 'success', created_at: new Date().toISOString(), updated_at: new Date().toISOString(), html_url: RUN_URL }
    if (url.includes('/nexus-intelligence.yml/runs')) return Response.json({ workflow_runs: [run] })
    if (url.endsWith('/actions/runs/49880346858')) return Response.json(run)
    if (url.includes(`/nexus-results/${invocation}.meta.txt`)) return new Response(`model=nexus-run39\ncheckpoint_sha256=${sha}\n`)
    if (url.includes(`/nexus-results/${invocation}.txt`)) return new Response(SEGMENT)
    return new Response('{}', { status: 404 })
  }))
})
afterEach(() => { vi.unstubAllGlobals(); setActiveRunJournal(null); sha = NEXUS_CHECKPOINT_SHA256 })

async function runRealTool() {
  const journal = createRunJournal()
  setActiveRunJournal(journal)
  const seen: string[] = []
  const watch = watchNexusDispatches(journal, id => { seen.push(id) })
  const ctx = { ghToken: 'test-token', ghOwner: 'DeviousDevv303', ghRepo: 'forgeclaw' } as ToolContext
  const output = await executeTool({ id: 'bootstrap-nexus-1', name: 'nexus_reason', input: { task: "What's your theory on life" } }, ctx)
  return { output, seen, stopped: watch.stop() }
}

describe('nexus_reason result parity with the real tool', () => {
  it('a verified result reads exactly as the tool wrote it; the dispatch is seen through the journal', async () => {
    const { output, seen, stopped } = await runRealTool()
    expect(output.startsWith('✓ Nexus Intelligence completed as')).toBe(true)
    expect(seen).toEqual([invocation])
    expect(stopped).toEqual([invocation])
    expect(nexusToolResultText(invocation, 'DeviousDevv303', 'forgeclaw', 'main', {
      run: { html_url: RUN_URL, conclusion: 'success' }, result: SEGMENT, source: 'mirror', model: 'nexus-run39', checkpointSha256: sha,
    })).toBe(output)
  })
  it('an unverified checkpoint is refused with the same text', async () => {
    sha = 'f'.repeat(64)
    const { output } = await runRealTool()
    expect(output.startsWith('[TOOL ERROR]')).toBe(true)
    expect(nexusToolResultText(invocation, 'DeviousDevv303', 'forgeclaw', 'main', {
      run: { html_url: RUN_URL, conclusion: 'success' }, result: SEGMENT, source: 'mirror', model: 'nexus-run39', checkpointSha256: sha,
    })).toBe(output)
  })
})
