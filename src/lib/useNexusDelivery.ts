// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
//
// The reconciler for page-dispatched Nexus runs (nexusDelivery.ts holds the rules). It sweeps on mount (every app open), on
// every return to the app (visibilitychange, focus) and every SWEEP_MS while any record is open, and acts on what it finds:
// continue the turn on the Query Runner into the same reply, render a legible failure, or discharge a delivered record.

import { useCallback, useEffect, useRef } from 'react'
import type { ToolContext } from './forgeTools'
import {
  decideFromChat, decideFromRun, forgetNexusDelivery, loadNexusDeliveries, observeNexusRun, updateNexusDelivery,
  type DeliveryAction, type DeliveryState, type NexusDeliveryRecord,
} from './nexusDelivery'

const SWEEP_MS = 10_000

export interface NexusDeliveryDeps {
  /** The reply as the chat shows it now. */
  message: (messageId: string) => DeliveryState['message']
  loopAlive: (messageId: string) => boolean
  qwenOwns: (messageId: string) => boolean
  handoffPending: (runId: string) => boolean
  /** Read access for GitHub (null: no token on this device, nothing can be read). */
  toolContext: () => ToolContext | null
  /** Stops the page's own loop for this reply without touching the reply (the reconciler is taking it over). */
  stopLoopQuietly: (messageId: string) => void
  /** Starts the Query Runner continuation into the reply; resolves to its run id, or throws why it could not start. */
  continueOnRunner: (record: NexusDeliveryRecord, toolOutput: string, runUrl: string) => Promise<string>
  /** Ends the reply with this text (a legible failure). */
  renderFailure: (messageId: string, text: string) => void
  /** Every decision, for the execution panel (never silent). */
  log?: (record: NexusDeliveryRecord, action: DeliveryAction) => void
}

export function useNexusDelivery(deps: NexusDeliveryDeps) {
  const d = useRef(deps)
  d.current = deps
  const busy = useRef(new Set<string>())

  const reconcileOne = useCallback(async (record: NexusDeliveryRecord) => {
    if (busy.current.has(record.invocationId)) return
    busy.current.add(record.invocationId)
    try {
      const deps = d.current
      const state = (): DeliveryState => ({
        message: deps.message(record.messageId),
        loopAlive: deps.loopAlive(record.messageId),
        qwenOwns: deps.qwenOwns(record.messageId),
        handoffPending: record.handoffRunId ? deps.handoffPending(record.handoffRunId) : false,
      })
      let action = decideFromChat(record, state())
      if (action.kind === 'observe') {
        const ctx = deps.toolContext()
        if (!ctx) return
        const observed = await observeNexusRun(ctx, record)
        // The chat may have moved on while GitHub answered (the loop finished, STOP): decide again from the chat first.
        const now = state()
        const again = decideFromChat(record, now)
        action = again.kind === 'observe' ? decideFromRun(record, now, observed) : again
      }
      deps.log?.(record, action)
      switch (action.kind) {
        case 'discharge':
          forgetNexusDelivery(record.invocationId)
          return
        case 'fail':
          deps.renderFailure(record.messageId, action.text)
          forgetNexusDelivery(record.invocationId)
          return
        case 'take-over':
        case 'continue': {
          if (action.kind === 'take-over') deps.stopLoopQuietly(record.messageId)
          try {
            const runId = await deps.continueOnRunner(record, action.toolOutput, action.runUrl)
            updateNexusDelivery(record.invocationId, { handoffRunId: runId, handoffError: undefined })
          } catch (error) {
            updateNexusDelivery(record.invocationId, {
              handoffFailures: (record.handoffFailures ?? 0) + 1,
              handoffError: error instanceof Error ? error.message : String(error),
              firstHandoffFailureAt: record.firstHandoffFailureAt ?? Date.now(),
            })
          }
          return
        }
        default:
          return
      }
    } catch {
      // A failed read is not a failed delivery: the next sweep asks again. The record's own window bounds the waiting.
    } finally {
      busy.current.delete(record.invocationId)
    }
  }, [])

  const sweep = useCallback(() => {
    if (typeof document !== 'undefined' && document.hidden) return
    for (const record of loadNexusDeliveries()) void reconcileOne(record)
  }, [reconcileOne])

  useEffect(() => {
    // On every open: a reply left waiting by a page that was closed is picked up here.
    sweep()
    const timer = setInterval(() => { if (loadNexusDeliveries().length) sweep() }, SWEEP_MS)
    const onVisible = () => { if (!document.hidden) sweep() }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); window.removeEventListener('focus', onVisible) }
  }, [sweep])

  return { sweepNow: sweep }
}
