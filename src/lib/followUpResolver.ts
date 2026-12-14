// ForgeClaw — follow-up resolver: what a pronoun in a follow-up picture request refers to.
//
// Owner, 2026-12-14: "Generate image of it" (Query Runner 49247621808) drew the words themselves; the Generate Image run
// (49247665133) received the prompt "Generate image of it, realistic". The owner asked for an agent that teaches ForgeClaw
// how to handle follow-up questions. This is that agent's first rule, deterministic like the tool-call experts: an image
// request whose whole subject is a reference ("it", "that", "this one", "them", "him", "her") is resolved against the
// conversation before it is drawn: the previous question and the reply to it. Text follow-ups already carry the
// conversation to the model (qwenContext.ts); this covers the one path that sent the words alone.

import type { ImageAsk } from './imageRedraw'
import { historyContent, PICTURE_NOTE } from './historyHygiene'
import { extractImagePrompt, isImageGenerationRequest } from './imageRequest'
import { nexusHistoryText } from './ai/nexusIntelligenceContext'

const REFERENCE = String.raw`(?:it|that|this|them|those|these|him|her|that one|this one|the same|the last one)`
const LEAD = String.raw`^(?:(?:hey|ok|okay)\b[\s,]*)?(?:(?:please|pls|can you|could you|would you|will you|now|so|ok|okay|and)\s+)*`
const VERB = String.raw`(?:generate|create|make|draw|render|produce|paint|sketch|illustrate|show)`
const NOUN = String.raw`(?:an?\s+)?(?:image|picture|pic|photo|drawing|painting|sketch|illustration|artwork|portrait|wallpaper)s?`
/** "Generate image of it", "draw that", "make me a picture of this one please", "can you show me a picture of them?" */
const REFERENCE_IMAGE_ASK = new RegExp(
  `${LEAD}${VERB}\\s+(?:(?:me|us)\\s+)?(?:(?:${NOUN})\\s+(?:of\\s+)?)?${REFERENCE}(?:\\s+(?:for\\s+me|please|again|too|now))*\\s*[.!?]*$`, 'i')

/** Longest piece of the earlier reply carried into the prompt: the diffusion text encoder truncates, subject first. */
const REPLY_MAX_CHARS = 280
const QUESTION_MAX_CHARS = 200

function firstSentences(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim()
  if (t.length <= max) return t
  const cut = t.slice(0, max)
  const end = cut.lastIndexOf('. ')
  return (end > 60 ? cut.slice(0, end + 1) : cut).trim()
}

/** Whether `text` is a picture request whose only subject is a reference to the conversation. */
export function isReferenceImageAsk(text: string): boolean {
  const ask = extractImagePrompt(text).trim()
  return REFERENCE_IMAGE_ASK.test(ask)
}

/**
 * The picture a reference-only request means, from the turns before it (`history`, oldest first), or null when `text` is
 * not one or there is nothing earlier to resolve it against. The previous question leads (it names the subject); the
 * reply's opening sentences describe it. An earlier picture's own report is never the description (historyHygiene.ts).
 */
export function referenceImageAsk(history: ReadonlyArray<{ role: string; content: string }>, text: string): ImageAsk | null {
  if (!isReferenceImageAsk(text)) return null
  const users = history.filter(m => m.role === 'user')
  const previous = [...users].reverse().find(m => !isReferenceImageAsk(m.content))
  const question = previous ? firstSentences(extractImagePrompt(previous.content), QUESTION_MAX_CHARS) : ''
  const replyText = (content: string) => { const t = nexusHistoryText(historyContent('assistant', content)).trim(); return t === PICTURE_NOTE ? '' : t }
  const replyMessage = [...history].reverse().find(m => m.role === 'assistant' && replyText(m.content))
  const reply = replyMessage ? firstSentences(replyText(replyMessage.content), REPLY_MAX_CHARS) : ''
  if (!question && !reply) return null
  // An earlier image request names its own subject: drawing "it" again means that subject.
  if (previous && isImageGenerationRequest(previous.content)) return { draw: question, subject: question }
  const draw = [question, reply].filter(Boolean).join('. It looks like this: ')
  return { draw, subject: question || reply }
}
