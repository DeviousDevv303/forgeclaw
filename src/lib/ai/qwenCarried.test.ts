import { describe, expect, it } from 'vitest'
import { carriedByQwen } from './qwenCarried'

const nexusFailed = { name: 'nexus_reason', ok: false }
const qwenOk = { name: 'qwen_reason', ok: true }

describe('carriedByQwen', () => {
  it('a failed Nexus step followed by Qwen\'s answer is carried', () => {
    expect(carriedByQwen([nexusFailed, qwenOk], 0, true)).toBe(true)
  })
  it('not when the turn\'s answer is not Qwen\'s', () => {
    expect(carriedByQwen([nexusFailed, qwenOk], 0, false)).toBe(false)
  })
  it('not when Qwen failed or came first', () => {
    expect(carriedByQwen([nexusFailed, { name: 'qwen_reason', ok: false }], 0, true)).toBe(false)
    expect(carriedByQwen([qwenOk, nexusFailed], 1, true)).toBe(false)
  })
  it('never for any other tool', () => {
    expect(carriedByQwen([{ name: 'web_search', ok: false }, qwenOk], 0, true)).toBe(false)
    expect(carriedByQwen([{ name: 'generate_image', ok: false }, qwenOk], 0, true)).toBe(false)
  })
  it('a successful attempt is not a failure to carry', () => {
    expect(carriedByQwen([{ name: 'nexus_reason', ok: true }, qwenOk], 0, true)).toBe(false)
  })
})
