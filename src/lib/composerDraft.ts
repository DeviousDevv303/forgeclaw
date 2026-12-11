// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
// ─── The composer's unsent text outranks anything automatic ──────────────────
// Owner report 2026-12-11: text pasted into the chat box vanished. The auto-update check (App.tsx) reloads the page
// into a newer deploy on return to the app and stood down only for a run in progress; the family-setup pull
// reloaded with no guard at all. The composer was plain React state, saved nowhere, so a reload erased it, and a
// phone discarding a backgrounded tab did the same.
//
// Now: the draft is saved on this device as it is typed and restored on start, and no automatic reload happens
// while the composer holds text. A restored draft also stops an interrupted task from re-running by itself: the
// owner is mid-message, so the task waits for a RESUME tap instead.

import { safeGetItem, safeRemoveItem, safeSetItem } from './storage'

export const DRAFT_KEY = 'forgemind_draft'

export function loadDraft(): string {
  return safeGetItem(DRAFT_KEY) || ''
}

/** An empty composer removes the saved draft, so a sent message is never restored. */
export function saveDraft(text: string): void {
  if (text.trim()) safeSetItem(DRAFT_KEY, text)
  else safeRemoveItem(DRAFT_KEY)
}

/** An automatic reload may go ahead only with no run in progress and nothing unsent in the composer. */
export function mayAutoReload(state: { running: boolean; draft: string }): boolean {
  return !state.running && !state.draft.trim()
}
