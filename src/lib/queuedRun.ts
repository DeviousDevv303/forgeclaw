// Queued-run patience (owner supervision 2026-12-07). While GitHub has not given a run a runner, its run-name is not
// evaluated yet: the run lists under the bare workflow name ("Nexus Intelligence"), without the invocation id the app
// correlates on. Discovery used to give up after 2 minutes and report an error while the run sat in the queue — it
// still executed later, unseen. Now discovery keeps waiting while such a queued, untitled run from this dispatch window
// exists, up to QUEUED_WAIT_MAX_MS, and a run still queued at that point gets a clear "queued" message, not "not found".

export const QUEUED_WAIT_MAX_MS = 30 * 60_000
const QUEUED_STATUSES = new Set(['queued', 'waiting', 'pending', 'requested'])

interface ListedRun { status?: string | null; name?: string | null; display_title?: string | null; created_at?: string | null }

/** A queued run created since this dispatch whose title is still the bare workflow name (run-name not evaluated yet). */
export function hasQueuedUntitledRun(runs: ReadonlyArray<ListedRun>, dispatchedAt: number): boolean {
  return runs.some(run => {
    if (!QUEUED_STATUSES.has(String(run.status || ''))) return false
    const created = Date.parse(String(run.created_at || ''))
    if (!Number.isFinite(created) || created < dispatchedAt - 60_000) return false
    const title = String(run.display_title || '').trim()
    return !title || title === String(run.name || '').trim()
  })
}

/** Error text for a run still waiting for a runner when patience runs out (mapped in userFacingErrors.ts). */
export function stillQueuedError(stage: string, invocationId: string): Error {
  return new Error(`${stage}: run "${invocationId}" is still queued on GitHub with no runner after ${QUEUED_WAIT_MAX_MS / 60_000} minutes.`)
}
