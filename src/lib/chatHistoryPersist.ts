// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
// ─── Chat history persistence that cannot silently stop ──────────────────────
// Owner report 2026-12-11: a chat turn vanished after the owner left the app and came back — the query was nowhere in
// the chat. The whole conversation is saved as ONE localStorage value (forgemind_history), and every generated
// picture and attached photo rides inside it as a base64 data URL with no cap. Once that value outgrows the browser's
// localStorage quota (~5 MB), every save throws; App.tsx swallowed the throw, so from then on nothing new was saved.
// When the phone discarded the backgrounded tab, the reload restored the last save that fit — without the new query,
// and without the streaming reply findInterruptedTask needs to resume it.
//
// Now: when the full history does not fit, the oldest pictures' data is dropped from the SAVED copy (the message keeps
// a note saying so) until it fits; if text alone is still too large, the oldest messages go. The current screen keeps
// everything. Text always wins over old pictures, and a failure that still remains is reported, never swallowed.

import type { StorageResult } from './storage'

export const HISTORY_KEY = 'forgemind_history'
export const IMAGE_EVICTED_NOTE = '(This picture was removed from the chat saved on this device to make room: browser storage was full.)'

export interface PersistableMessage {
  id: string
  content: string
  imageUrl?: string
}

export interface HistoryPersistResult {
  ok: boolean
  /** Messages whose picture data was left out of the saved copy, this write. */
  evictedImages: number
  /** Oldest messages left out of the saved copy, this write. */
  droppedMessages: number
  error?: string
}

/** Message ids whose picture already had to be left out: later saves start from there instead of failing again. */
const evicted = new Set<string>()

function withoutImage<T extends PersistableMessage>(m: T): T {
  const content = m.content.includes(IMAGE_EVICTED_NOTE) ? m.content : `${m.content ? `${m.content}\n\n` : ''}${IMAGE_EVICTED_NOTE}`
  return { ...m, imageUrl: undefined, content }
}

const hasInlineImage = (m: PersistableMessage) => typeof m.imageUrl === 'string' && m.imageUrl.startsWith('data:')

export function persistChatHistory<T extends PersistableMessage>(
  messages: T[],
  write: (value: string) => StorageResult<void>,
): HistoryPersistResult {
  let list = messages.map(m => (evicted.has(m.id) && hasInlineImage(m) ? withoutImage(m) : m))
  let evictedImages = list.filter((m, i) => m !== messages[i]).length
  let result = write(JSON.stringify(list))
  if (result.ok) return { ok: true, evictedImages, droppedMessages: 0 }

  // Oldest pictures first; the newest stays as long as anything older can go instead.
  for (let i = 0; i < list.length && !result.ok; i++) {
    if (!hasInlineImage(list[i])) continue
    evicted.add(list[i].id)
    list = list.map((m, j) => (j === i ? withoutImage(m) : m))
    evictedImages++
    result = write(JSON.stringify(list))
  }
  if (result.ok) return { ok: true, evictedImages, droppedMessages: 0 }

  // Text alone is too large: drop the oldest messages, halving the cut each time so this stays a handful of writes.
  let droppedMessages = 0
  let cut = Math.max(1, Math.floor(list.length / 2))
  while (!result.ok && list.length > 1) {
    const take = Math.min(cut, list.length - 1)
    list = list.slice(take)
    droppedMessages += take
    result = write(JSON.stringify(list))
    cut = Math.max(1, Math.floor(cut / 2))
  }
  return result.ok
    ? { ok: true, evictedImages, droppedMessages }
    : { ok: false, evictedImages, droppedMessages, error: result.error ?? 'storage_write_failed' }
}

/** Tests only. */
export function __resetHistoryEvictionsForTests(): void {
  evicted.clear()
}
