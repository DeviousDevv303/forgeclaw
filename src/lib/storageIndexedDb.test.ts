// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getCorpusStorageStatus, readCorpusStorageSnapshot, resetCorpusStorageForTests, restartCorpusStorageForTests, safeSetItem, simulatePageReloadForTests } from './storage'

const RECORD_KEY = 'forgeclaw_nexus_record_v1:knowledge-legacy'
const INDEX_KEY = 'forgeclaw_nexus_index_v1'

async function freshStore() {
  await resetCorpusStorageForTests()
  localStorage.clear()
}

describe('Corpus IndexedDB migration', () => {
  beforeEach(async () => {
    await freshStore()
  })
  afterEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
  })

  it('moves a populated legacy corpus only after count and byte verification', async () => {
    const record = JSON.stringify({ id: 'knowledge-legacy', recordType: 'knowledge', admissionStatus: 'approved', content: 'legacy fact' })
    localStorage.setItem(RECORD_KEY, record)
    localStorage.setItem(INDEX_KEY, JSON.stringify(['knowledge-legacy']))

    await restartCorpusStorageForTests()
    const status = getCorpusStorageStatus()
    const snapshot = await readCorpusStorageSnapshot()

    expect(status.backend).toBe('indexeddb')
    expect(status.migration).toBe('migrated')
    expect(status.legacyCount).toBe(2)
    expect(status.migratedCount).toBe(2)
    expect(status.legacyChars).toBe((RECORD_KEY.length + record.length) + (INDEX_KEY.length + JSON.stringify(['knowledge-legacy']).length))
    expect(snapshot.getItem(RECORD_KEY)).toBe(record)
    expect(localStorage.getItem(RECORD_KEY)).toBeNull()
    expect(localStorage.getItem(INDEX_KEY)).toBeNull()
  })

  it('keeps the legacy store and surfaces a failure when legacy reads fail', async () => {
    const record = JSON.stringify({ id: 'knowledge-legacy', recordType: 'knowledge', admissionStatus: 'approved', content: 'legacy fact' })
    localStorage.setItem(RECORD_KEY, record)
    vi.spyOn(indexedDB, 'open').mockImplementation(() => { throw new DOMException('blocked', 'SecurityError') })

    await restartCorpusStorageForTests()
    expect(getCorpusStorageStatus().migration).toBe('failed')
    expect(localStorage.length).toBe(1)
  })
})

describe('Corpus startup-window writes', () => {
  beforeEach(async () => {
    await freshStore()
  })
  afterEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
  })

  it('adopts a write made before hydration in a later session over the older stored value', async () => {
    const STEERING_KEY = 'forgeclaw_nexus_steering_v1'
    // Session 1: migration completes and an older value reaches the durable store.
    await restartCorpusStorageForTests()
    safeSetItem(STEERING_KEY, JSON.stringify([]))
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(localStorage.getItem(STEERING_KEY)).toBeNull()
    // Session 2 (a page reload — the resumed turn's session): a write lands in the startup
    // window, before hydration, so it can only reach localStorage and the early cache.
    simulatePageReloadForTests()
    safeSetItem(STEERING_KEY, JSON.stringify(['steer-window']))
    expect(localStorage.getItem(STEERING_KEY)).toBe(JSON.stringify(['steer-window']))
    // Hydration must adopt the window write, not serve the stale stored value over it.
    await restartCorpusStorageForTests()
    const snapshot = await readCorpusStorageSnapshot()
    expect(snapshot.getItem(STEERING_KEY)).toBe(JSON.stringify(['steer-window']))
    expect(localStorage.getItem(STEERING_KEY)).toBeNull()
  })
})
