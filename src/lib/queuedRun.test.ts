// Owner supervision 2026-12-07: a Nexus run sat queued (GitHub had no runner) and the app reported
// "workflow run was not visible yet" after 2 minutes. Queued runs list without their run-name.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { hasQueuedUntitledRun, QUEUED_WAIT_MAX_MS } from './queuedRun'
import { waitForNexusRun } from './nexusArtifact'
import { formatUserFacingError } from './userFacingErrors'
import type { ToolContext } from './forgeTools'

const ctx: ToolContext = { ghToken: 't', ghOwner: 'DeviousDevv303', ghRepo: 'forgeclaw' }

describe('hasQueuedUntitledRun', () => {
  const t0 = Date.parse('2026-12-07T19:21:00Z')
  it('recognizes a queued run still titled with the bare workflow name', () => {
    expect(hasQueuedUntitledRun([{ status: 'queued', name: 'Nexus Intelligence', display_title: 'Nexus Intelligence', created_at: '2026-12-07T19:21:18Z' }], t0)).toBe(true)
  })
  it('ignores titled, running, and older queued runs', () => {
    expect(hasQueuedUntitledRun([{ status: 'queued', name: 'Nexus Intelligence', display_title: 'Nexus Intelligence nexus-1', created_at: '2026-12-07T19:21:18Z' }], t0)).toBe(false)
    expect(hasQueuedUntitledRun([{ status: 'in_progress', name: 'Nexus Intelligence', display_title: 'Nexus Intelligence', created_at: '2026-12-07T19:21:18Z' }], t0)).toBe(false)
    expect(hasQueuedUntitledRun([{ status: 'queued', name: 'Nexus Intelligence', display_title: 'Nexus Intelligence', created_at: '2026-12-07T18:00:00Z' }], t0)).toBe(false)
  })
})

describe('Nexus discovery waits through a GitHub queue', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  function stubRuns(list: () => object[]) {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => String(input).includes('/actions/runs/9')
      ? Response.json({ id: 9, status: 'completed', conclusion: 'success', run_number: 1, name: 'Nexus Intelligence nexus-abc', display_title: 'Nexus Intelligence nexus-abc' })
      : Response.json({ workflow_runs: list() })) as unknown as typeof fetch)
  }

  it('keeps waiting past 2 minutes while the run is queued, then finds it once it starts', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-07T19:21:00Z') })
    const dispatchedAt = Date.now()
    stubRuns(() => Date.now() < dispatchedAt + 5 * 60_000
      ? [{ id: 9, status: 'queued', name: 'Nexus Intelligence', display_title: 'Nexus Intelligence', event: 'workflow_dispatch', created_at: new Date(dispatchedAt + 1000).toISOString() }]
      : [{ id: 9, status: 'in_progress', name: 'Nexus Intelligence nexus-abc', display_title: 'Nexus Intelligence nexus-abc', event: 'workflow_dispatch', head_branch: 'main', created_at: new Date(dispatchedAt + 1000).toISOString() }])
    const pending = waitForNexusRun(ctx, 'DeviousDevv303', 'forgeclaw', 'nexus-abc', dispatchedAt)
    await vi.advanceTimersByTimeAsync(6 * 60_000)
    await expect(pending).resolves.toMatchObject({ id: 9, status: 'completed' })
  })

  it('reports "queued on GitHub", not "not found", when no runner ever picks it up', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-07T19:21:00Z') })
    const dispatchedAt = Date.now()
    stubRuns(() => [{ id: 9, status: 'queued', name: 'Nexus Intelligence', display_title: 'Nexus Intelligence', event: 'workflow_dispatch', created_at: new Date(dispatchedAt + 1000).toISOString() }])
    const pending = waitForNexusRun(ctx, 'DeviousDevv303', 'forgeclaw', 'nexus-abc', dispatchedAt).catch(e => e as Error)
    await vi.advanceTimersByTimeAsync(QUEUED_WAIT_MAX_MS + 2 * 60_000)
    const error = await pending
    expect(String(error)).toMatch(/still queued on GitHub/)
    expect(formatUserFacingError(String((error as Error).message))).toMatch(/^Queued on GitHub/)
  })
})
