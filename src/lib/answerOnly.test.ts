import { describe, expect, it } from 'vitest'
import { answerOnly } from './answerOnly'
import { NEXUS_IMAGE_GENERATOR_NOTE, NEXUS_QWEN_ANSWER_NOTE } from './ai/nexusIntelligenceContext'

const ANSWER = 'The weather in Guymon is clear.'

describe('answerOnly', () => {
  it('drops the routing note and the sign-off', () => {
    expect(answerOnly(`${ANSWER}\n\n${NEXUS_QWEN_ANSWER_NOTE}\n\n— ForgeClaw`)).toBe(ANSWER)
  })
  it('drops status notices and call counts', () => {
    const blocked = `${ANSWER}\n\nSTATUS: BLOCKED\nA requested tool execution failed and was not successfully resolved; the task was not accepted as complete.\n\n2 calls blocked\n\n— ForgeClaw`
    expect(answerOnly(blocked)).toBe(ANSWER)
  })
  it('keeps a reply that is only an app line', () => {
    expect(answerOnly(`${NEXUS_IMAGE_GENERATOR_NOTE}\n\n— ForgeClaw`)).toBe(NEXUS_IMAGE_GENERATOR_NOTE)
  })
  it('leaves a plain answer alone', () => {
    expect(answerOnly(ANSWER)).toBe(ANSWER)
  })
})
