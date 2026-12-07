// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest'
import { CorpusRepository } from '../corpus'
import { authorizationPayload, RFC8032_TEST_KEY_ID } from '../corpusAdmissionAuth'
import { ANSWER_FORM_INSTRUCTIONS, buildQwenTaskPayload, formatQwenConversation, FORGECLAW_ARCHITECTURE_CONTEXT, splitAnswerFormInstructions } from './qwenContext'
import { QWEN_FALLBACK_CHECKPOINT, QWEN_PRIMARY_CHECKPOINT } from '../qwenCheckpoints'
import { DEFAULT_PROVIDER } from '../providerDefaults'
import { readFileSync } from 'node:fs'
import { buildRuntimeRequestContext } from '../codingAgentRuntime'

class MemoryStorage implements Storage {
  private values = new Map<string, string>()
  get length() { return this.values.size }
  clear() { this.values.clear() }
  getItem(key: string) { return this.values.get(key) ?? null }
  key(index: number) { return Array.from(this.values.keys())[index] ?? null }
  removeItem(key: string) { this.values.delete(key) }
  setItem(key: string, value: string) { this.values.set(key, value) }
}

const storage = new MemoryStorage()
Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true })

const RFC8032_PRIVATE_SEED = '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60'
const RFC8032_PKCS8_PREFIX = '302e020100300506032b657004220420'
const hexBytes = (value: string) => Uint8Array.from({ length: value.length / 2 }, (_, index) => Number.parseInt(value.slice(index * 2, index * 2 + 2), 16))
const bufferSource = (value: Uint8Array) => value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as ArrayBuffer

describe('Qwen task/context boundary', () => {
  beforeEach(() => storage.clear())

  it('preserves the user task and supplies relevant ForgeClaw architecture separately from runtime state', () => {
    const task = "Explain ForgeClaw's default reasoning flow. Tell me which model is primary and which is secondary."
    const payload = buildQwenTaskPayload(`${task}\n\n[RUNTIME_STATE repository="DeviousDevv303/forgeclaw" taskStatus="idle"]\nRepository evidence comes from GitHub tools; never infer or preload contents.\n[/RUNTIME_STATE]`)

    expect(payload.task).toBe(task)
    expect(payload.context).toContain('ForgeClaw architecture facts')
    expect(payload.context).toContain('the Qwen/Qwen3-8B GitHub Actions workflow (provider id `qwen`) is the default reasoning runtime')
    expect(payload.context).toContain('Moonshot/Kimi, Anthropic and local llama.cpp are explicit selectable alternatives')
    expect(payload.context).toContain('There is no browser-local model fallback')
    expect(payload.context).toContain('not repository evidence')
    expect(payload.context).not.toContain('[/RUNTIME_STATE]\n\n[RUNTIME_STATE')
  })

  it('includes only approved CORPUS records and preserves actual tool results as separately labelled evidence', async () => {
    const repository = new CorpusRepository({ mode: 'test' })
    await repository.appendInteraction({
      input: 'ForgeClaw runtime flow',
      context: '',
      result: 'PENDING-CORPUS-FACT',
      runtime: 'test',
      model: 'test',
    })
    const approved = await repository.appendInteraction({
      input: 'ForgeClaw default reasoning flow',
      context: '',
      result: 'APPROVED-CORPUS-FACT',
      runtime: 'test',
      model: 'test',
    })
    const unsigned = { keyId: RFC8032_TEST_KEY_ID, candidateId: approved.candidate.id, candidateIntegrity: approved.candidate.integrity, issuedAt: '2026-01-01T00:00:00.000Z', expiresAt: '2030-01-01T00:00:00.000Z' }
    const key = await globalThis.crypto.subtle.importKey('pkcs8', bufferSource(hexBytes(`${RFC8032_PKCS8_PREFIX}${RFC8032_PRIVATE_SEED}`)), { name: 'Ed25519' }, false, ['sign'])
    const signature = new Uint8Array(await globalThis.crypto.subtle.sign({ name: 'Ed25519' }, key, new TextEncoder().encode(authorizationPayload(unsigned))))
    await repository.admitCandidate(approved.candidate.id, { ...unsigned, signature: Array.from(signature, byte => byte.toString(16).padStart(2, '0')).join('') })

    const payload = buildQwenTaskPayload(
      'Explain ForgeClaw default reasoning flow.',
      'github_repo_state result:\nHEAD: 0123456789abcdef',
    )
    expect(payload.context).toContain('APPROVED-CORPUS-FACT')
    expect(payload.context).not.toContain('PENDING-CORPUS-FACT')
    expect(payload.context).toContain('Actual ForgeTools results from this turn')
    expect(payload.context).toContain('HEAD: 0123456789abcdef')
  })

  it('keeps a fresh but off-domain approved record out of the payload (2026-10-30 bleed fix)', async () => {
    const repository = new CorpusRepository({ mode: 'test' })
    const admit = async (input: string, result: string) => {
      const appended = await repository.appendInteraction({ input, context: '', result, runtime: 'test', model: 'test' })
      const unsigned = { keyId: RFC8032_TEST_KEY_ID, candidateId: appended.candidate.id, candidateIntegrity: appended.candidate.integrity, issuedAt: '2026-01-01T00:00:00.000Z', expiresAt: '2030-01-01T00:00:00.000Z' }
      const key = await globalThis.crypto.subtle.importKey('pkcs8', bufferSource(hexBytes(`${RFC8032_PKCS8_PREFIX}${RFC8032_PRIVATE_SEED}`)), { name: 'Ed25519' }, false, ['sign'])
      const signature = new Uint8Array(await globalThis.crypto.subtle.sign({ name: 'Ed25519' }, key, new TextEncoder().encode(authorizationPayload(unsigned))))
      await repository.admitCandidate(appended.candidate.id, { ...unsigned, signature: Array.from(signature, byte => byte.toString(16).padStart(2, '0')).join('') })
    }
    // retrieve() returns this for the trading task below (shared tokens: should/with/the/no),
    // and the old guidance gate would have passed it too (shared >=4-letter words: should, with).
    // It shares zero topic words with the task, so neither payload lane may carry it.
    await admit('entity extraction rerun for the game packet', 'EXTRACTION-RULE: the extraction should rerun with an override when the entity pass leaves the home team and the visitors unnamed; that is the standing rule for the process.')
    await admit('BTC window tape break discipline', 'WINDOW-RULE: for a BTC window, check the tape and the break against the mandate before taking a side; the ask must clear the repricing hurdle.')

    const payload = buildQwenTaskPayload('Should I take the NO side on this window, with the mandate at 7.40 and the ask at 84, tape at minus 22 bps and the break intact?')
    expect(payload.context ?? '').not.toContain('EXTRACTION-RULE')
    expect(payload.context ?? '').toContain('WINDOW-RULE')
  })

  it('does not add ForgeClaw architecture context to an unrelated user task', () => {
    const payload = buildQwenTaskPayload('What is 2 + 2?')
    expect(payload.task).toBe('What is 2 + 2?')
    expect(payload.context ?? '').not.toContain('ForgeClaw architecture facts')
  })

  it('carries the owner answer-form law first in every dispatch context (2026-10-31)', () => {
    const payload = buildQwenTaskPayload('What is 2 + 2?')
    expect(payload.context?.startsWith(ANSWER_FORM_INSTRUCTIONS)).toBe(true)
    expect(ANSWER_FORM_INSTRUCTIONS).toContain('Never restate, describe, or frame the task')
    expect(ANSWER_FORM_INSTRUCTIONS).toContain('No sign-off')
  })

  it('splits the answer-form law back out of an assembled context', () => {
    const assembled = `${ANSWER_FORM_INSTRUCTIONS}\n\nNEXUS GUIDANCE block\n\nstale context`
    expect(splitAnswerFormInstructions(assembled)).toEqual({
      form: ANSWER_FORM_INSTRUCTIONS,
      rest: 'NEXUS GUIDANCE block\n\nstale context',
    })
    expect(splitAnswerFormInstructions('no law here')).toEqual({ form: '', rest: 'no law here' })
    expect(splitAnswerFormInstructions(ANSWER_FORM_INSTRUCTIONS)).toEqual({ form: ANSWER_FORM_INSTRUCTIONS, rest: '' })
  })

  it('keeps the APPLICATION_IDENTITY block out of the task the model is asked to answer', () => {
    // Exactly what App.tsx sends: the question, then buildRuntimeRequestContext().
    const envelope = buildRuntimeRequestContext({ owner: 'DeviousDevv303', repo: 'forgeclaw', taskStatus: 'idle' })
    const payload = buildQwenTaskPayload(`What causes rainbows to form after rain?\n\n${envelope}`)
    expect(payload.task).toBe('What causes rainbows to form after rain?')
    expect(payload.task).not.toMatch(/APPLICATION_IDENTITY|RUNTIME_STATE/)
    // Still available to the model, but labelled as context, not as the question.
    expect(payload.context).toContain('[APPLICATION_IDENTITY application="ForgeClaw"')
    expect(payload.context).toContain('[RUNTIME_STATE repository="DeviousDevv303/forgeclaw"')
  })

  it('leaves an identity block the user typed mid-question in the task', () => {
    const envelope = buildRuntimeRequestContext({ owner: 'DeviousDevv303', repo: 'forgeclaw', taskStatus: 'idle' })
    const typed = 'Explain this tag: [APPLICATION_IDENTITY application="X"] then more words [/APPLICATION_IDENTITY] and why it matters'
    expect(buildQwenTaskPayload(`${typed}\n\n${envelope}`).task).toBe(typed)
  })

  it('tells the model the real default provider and the checkpoints the workflow actually runs', () => {
    // The model answers "what is ForgeClaw running?" from these facts, so they must match the source.
    // They had drifted: they claimed DEFAULT_PROVIDER `moonshot` and a 6.7B coder checkpoint.
    const workflow = readFileSync(new URL('../../../.github/workflows/qwen3-8b.yml', import.meta.url), 'utf8')
    expect(workflow).toContain(`PRIMARY_MODEL = '${QWEN_PRIMARY_CHECKPOINT}'`)
    expect(workflow).toContain(`FALLBACK_MODEL = '${QWEN_FALLBACK_CHECKPOINT}'`)
    expect(FORGECLAW_ARCHITECTURE_CONTEXT).toContain(`DEFAULT_PROVIDER is \`${DEFAULT_PROVIDER}\``)
    expect(FORGECLAW_ARCHITECTURE_CONTEXT).toContain(QWEN_PRIMARY_CHECKPOINT)
    expect(FORGECLAW_ARCHITECTURE_CONTEXT).not.toMatch(/moonshot`; Moonshot\/Kimi K2\.6 is the primary|deepseek-coder-6\.7b/)
  })
})

// Owner report 2026-12-07: "Tell me something you think I'd find interesting" was answered with the earlier UFC
// exchange, because the history ended on an unresolved correction and a garbled checkpoint-alone reply.
describe('history cannot hijack a fresh question', () => {
  const prior = [
    { role: 'user', content: "What's the next UFC event" },
    { role: 'assistant', content: 'The next UFC event is UFC 298, March 16, 2024.\nNote: Nexus Intelligence (Run 39) chose to answer in text, which it cannot do reliably yet, so Qwen3-8B wrote this answer. Nexus made the routing decision; Qwen\'s answers are Nexus\'s training data.\n\n— ForgeClaw' },
    { role: 'user', content: "Thats wrong we're in 2026 sir" },
    { role: 'assistant', content: 'Ver2026, so noDuck from the plainly.\nNote: this is the Nexus checkpoint answering alone. It is a small tool-call specialist and is not reliable on general questions yet; for those, switch to Qwen or Kimi in Settings.\n\n— ForgeClaw' },
  ]

  it('drops checkpoint-alone replies and attribution notes from the history', () => {
    const history = formatQwenConversation(prior)
    expect(history).not.toContain('noDuck')
    expect(history).not.toContain('Note: ')
    expect(history).toContain('Assistant: The next UFC event is UFC 298, March 16, 2024.')
  })

  it('restates the current message after the history when it is not a follow-up', () => {
    const payload = buildQwenTaskPayload("Tell me something you think I'd find interesting", '', formatQwenConversation(prior))
    const ctx = JSON.stringify(payload)
    expect(ctx).toContain("CURRENT MESSAGE (answer this one): Tell me something you think I'd find interesting")
  })

  it('does not restate it for a genuine follow-up', () => {
    const payload = buildQwenTaskPayload('why is that?', '', formatQwenConversation(prior))
    expect(JSON.stringify(payload)).not.toContain('CURRENT MESSAGE (answer this one)')
  })
})
