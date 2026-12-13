// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
//
// Follows this device's background query runs (client.ts) while the page is open: on mount it picks up every run
// a previous page started, polls while visible, polls at once when the page comes back, and hands each change to
// the caller (App.tsx owns the chat bubbles).

import { useCallback, useEffect, useRef } from 'react'
import type { BranchStore } from './branchStore'
import {
  cancelQueryRun, findQueryRunWorkflow, forgetRun, loadPendingRuns, progressText, QUERY_RUN_MAX_AGE_MS, readQueryRun, rememberRun, startQueryRun,
  type PendingQueryRun,
} from './client'
import type { QueryRunFinal, QueryRunRequest, QueryRunStep } from './protocol'

export interface QueryRunCallbacks {
  onProgress: (run: PendingQueryRun, text: string) => void
  onFinal: (run: PendingQueryRun, final: QueryRunFinal, steps: QueryRunStep[]) => void
  onFailed: (run: PendingQueryRun, message: string) => void
}

const POLL_MS = 6000
/** After the workflow has ended, how long to wait for its final file before calling the run lost. */
const FINAL_GRACE_MS = 45_000

export function useQueryRuns(getStore: () => BranchStore | null, callbacks: QueryRunCallbacks) {
  const cb = useRef(callbacks)
  cb.current = callbacks
  const steps = useRef(new Map<string, QueryRunStep[]>())
  const busy = useRef(new Set<string>())
  const endedAt = useRef(new Map<string, number>())

  const pollOne = useCallback(async (run: PendingQueryRun) => {
    const store = getStore()
    if (!store || busy.current.has(run.runId)) return
    busy.current.add(run.runId)
    try {
      const seen = steps.current.get(run.runId) ?? []
      const progress = await readQueryRun(store, run.runId, seen.length)
      const all = [...seen, ...progress.steps]
      steps.current.set(run.runId, all)
      if (progress.final) {
        forgetRun(run.runId)
        steps.current.delete(run.runId)
        cb.current.onFinal(run, progress.final, all)
        return
      }
      cb.current.onProgress(run, progressText(all, run.startedAt))
      // No final yet: is the workflow still alive? A cancelled or crashed job never writes one.
      const workflow = await findQueryRunWorkflow(store, run.runId)
      if (workflow?.status === 'completed') {
        const first = endedAt.current.get(run.runId) ?? Date.now()
        endedAt.current.set(run.runId, first)
        if (Date.now() - first > FINAL_GRACE_MS || workflow.conclusion === 'cancelled') {
          forgetRun(run.runId)
          cb.current.onFailed(run, workflow.conclusion === 'cancelled'
            ? 'The background run was stopped.'
            : `The background run ended (${workflow.conclusion ?? 'unknown'}) without an answer. Its log: ${workflow.url}`)
        }
      } else if (Date.now() - run.startedAt > QUERY_RUN_MAX_AGE_MS) {
        forgetRun(run.runId)
        cb.current.onFailed(run, 'The background run did not finish within two hours, so this device stopped waiting for it.')
      }
    } catch (error) {
      // A failed read is not a failed run: the next poll tries again. Only a refusal with no way forward ends it.
      const message = error instanceof Error ? error.message : String(error)
      if (/no payload key/i.test(message)) { forgetRun(run.runId); cb.current.onFailed(run, message) }
    } finally {
      busy.current.delete(run.runId)
    }
  }, [getStore])

  const pollAll = useCallback(() => {
    if (typeof document !== 'undefined' && document.hidden) return
    for (const run of loadPendingRuns()) void pollOne(run)
  }, [pollOne])

  useEffect(() => {
    pollAll()
    const timer = setInterval(pollAll, POLL_MS)
    const onVisible = () => { if (!document.hidden) pollAll() }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); window.removeEventListener('focus', onVisible) }
  }, [pollAll])

  const start = useCallback(async (run: PendingQueryRun, request: QueryRunRequest) => {
    const store = getStore()
    if (!store) throw new Error('Background run not started: no GitHub token on this device.')
    await startQueryRun(store, request)
    rememberRun(run)
    steps.current.set(run.runId, [])
    cb.current.onProgress(run, progressText([], run.startedAt))
  }, [getStore])

  const stop = useCallback(async (runId: string) => {
    const store = getStore()
    if (!store) return false
    return cancelQueryRun(store, runId)
  }, [getStore])

  return { start, stop, pollNow: pollAll }
}
