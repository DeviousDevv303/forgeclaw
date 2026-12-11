import { beforeEach, describe, expect, it } from 'vitest'
import { __resetHistoryEvictionsForTests, IMAGE_EVICTED_NOTE, persistChatHistory } from './chatHistoryPersist'
import { requestPersistentStorage } from './storage'

const quota = (limit: number) => {
  const writes: string[] = []
  return { writes, write: (v: string) => (v.length <= limit ? (writes.push(v), { ok: true }) : { ok: false, error: 'QuotaExceededError' }) }
}
const img = (n: number) => `data:image/png;base64,${'A'.repeat(n)}`

beforeEach(() => __resetHistoryEvictionsForTests())

describe('persistChatHistory', () => {
  it('writes everything when it fits', () => {
    const q = quota(10_000)
    expect(persistChatHistory([{ id: 'a', content: 'hi', imageUrl: img(100) }], q.write)).toEqual({ ok: true, evictedImages: 0, droppedMessages: 0 })
  })

  it('drops the oldest pictures first and marks them, keeping all text', () => {
    const q = quota(1_800)
    const r = persistChatHistory([{ id: 'a', content: 'one', imageUrl: img(1_000) }, { id: 'b', content: 'two', imageUrl: img(1_000) }, { id: 'c', content: 'new question' }], q.write)
    expect(r).toMatchObject({ ok: true, evictedImages: 1, droppedMessages: 0 })
    const saved = JSON.parse(q.writes.at(-1)!) as Array<{ id: string; imageUrl?: string; content: string }>
    expect(saved.map(m => m.id)).toEqual(['a', 'b', 'c'])
    expect(saved[0].imageUrl).toBeUndefined()
    expect(saved[0].content).toContain(IMAGE_EVICTED_NOTE)
    expect(saved[1].imageUrl).toBeDefined()
  })

  it('remembers evictions so the next save starts small instead of failing again', () => {
    const q = quota(1_800)
    const list = [{ id: 'a', content: 'one', imageUrl: img(1_000) }, { id: 'b', content: 'two', imageUrl: img(1_000) }, { id: 'c', content: 'q' }]
    persistChatHistory(list, q.write)
    const before = q.writes.length
    expect(persistChatHistory([...list, { id: 'd', content: 'next' }], q.write).ok).toBe(true)
    expect(q.writes.length).toBe(before + 1)
  })

  it('drops the oldest messages when text alone is too large, always keeping the newest', () => {
    const q = quota(300)
    const list = Array.from({ length: 8 }, (_, i) => ({ id: `m${i}`, content: 'x'.repeat(60) }))
    const r = persistChatHistory(list, q.write)
    expect(r.ok).toBe(true)
    expect(r.droppedMessages).toBeGreaterThan(0)
    const saved = JSON.parse(q.writes.at(-1)!) as Array<{ id: string }>
    expect(saved.at(-1)!.id).toBe('m7')
  })

  it('reports a failure that remains instead of swallowing it', () => {
    const r = persistChatHistory([{ id: 'a', content: 'x'.repeat(500) }], () => ({ ok: false, error: 'SecurityError' }))
    expect(r).toMatchObject({ ok: false, error: 'SecurityError' })
  })
})

describe('requestPersistentStorage', () => {
  it('asks once when not yet persistent, and is harmless where the API is missing or throws', async () => {
    let asked = 0
    expect(await requestPersistentStorage({ storage: { persisted: async () => false, persist: async () => { asked++; return true } } })).toBe(true)
    expect(asked).toBe(1)
    expect(await requestPersistentStorage({ storage: { persisted: async () => true, persist: async () => { asked++; return true } } })).toBe(true)
    expect(asked).toBe(1)
    expect(await requestPersistentStorage({})).toBeNull()
    expect(await requestPersistentStorage({ storage: { persist: async () => { throw new Error('x') } } })).toBeNull()
  })
})
