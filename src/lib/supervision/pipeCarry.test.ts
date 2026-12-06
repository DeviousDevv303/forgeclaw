// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./steering', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./steering')>()
  return { ...actual, importSteeringDirectives: vi.fn(), listSteeringDirectives: vi.fn() }
})

import { carryDirectiveDocument, readPipeReceipts } from './pipe'
import { importSteeringDirectives, listSteeringDirectives, type SteeringDirective } from './steering'

/**
 * The pipe's half of the resumed-turn steering loss: carryDirectiveDocument used to
 * record an `imported` receipt — and mark the id seen, which bars it from ever being
 * carried again — for every screened directive, whether or not the import actually
 * landed in the pending store. The ledger then claimed a directive had arrived that
 * no turn could ever take. These tests pin the verified carry: only a directive that
 * is pending after the import counts as imported; an unlanded one is carried again
 * on the next pull.
 */

const importMock = vi.mocked(importSteeringDirectives)
const listMock = vi.mocked(listSteeringDirectives)

const DIRECTIVE: SteeringDirective = {
  id: 'steer-carry-1', turnId: '*', kind: 'note', note: 'answer directly', source: 'regulator',
  createdAt: '2026-12-06T05:56:07.000Z', expiresAt: '2026-12-06T06:26:07.000Z',
}
const DOC = JSON.stringify({
  format: 'forgeclaw-steering-directives', version: 1, exportedAt: '2026-12-06T05:57:10.000Z', directives: [DIRECTIVE],
})
const NOW = Date.parse('2026-12-06T05:57:10.000Z')

describe('pipe carry — a directive is imported only when it lands', () => {
  beforeEach(() => {
    localStorage.clear()
    importMock.mockReset()
    listMock.mockReset()
  })

  it('an import that does not land is not receipted, not marked seen, and is carried again on the next pull', () => {
    importMock.mockReturnValue(0)
    listMock.mockReturnValue([])
    expect(carryDirectiveDocument(DOC, NOW)).toEqual({ imported: 0, refused: 0 })
    expect(readPipeReceipts().imported).toEqual([])
    expect(readPipeReceipts().seen).not.toContain('steer-carry-1')
    // Next pull: this time the import lands in the pending store.
    importMock.mockReturnValue(1)
    listMock.mockReturnValue([DIRECTIVE])
    expect(carryDirectiveDocument(DOC, NOW)).toEqual({ imported: 1, refused: 0 })
    expect(readPipeReceipts().imported.map(r => r.id)).toEqual(['steer-carry-1'])
    expect(readPipeReceipts().seen).toContain('steer-carry-1')
  })

  it('a directive already pending counts as imported even when the import itself adds nothing', () => {
    importMock.mockReturnValue(0)
    listMock.mockReturnValue([DIRECTIVE])
    expect(carryDirectiveDocument(DOC, NOW)).toEqual({ imported: 1, refused: 0 })
    expect(readPipeReceipts().seen).toContain('steer-carry-1')
  })
})
