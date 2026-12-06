// ForgeClaw — "re-render it": an image follow-up whose subject is earlier in the conversation.
//
// Owner report 2026-12-06: after "Make me an image of smart dust high tech iots" and a photo of the picture he wanted
// ("This is what we were aiming for", answered by the vision workflow), "Re render your version of it" named no subject
// of its own. The image intercept did not fire, and the Nexus language model answered with a garbled spawn_agent call.
// A redraw follow-up is resolved here from the conversation itself: the subject of the latest image request, plus the
// photo's description when the reply just before was a photo analysis. Deterministic, and nothing is guessed: with no
// picture earlier in the conversation, the message is not treated as an image request.

import { extractImagePrompt, isImageGenerationRequest } from './imageRequest'
import { isPhotoAnalysisReply, nexusHistoryText } from './ai/nexusIntelligenceContext'

const LEAD = String.raw`^(?:(?:ok|okay|now|so|please|pls|hey|can\s+you|could\s+you|would\s+you|will\s+you)[\s,]+)*`
const RE_VERB = String.raw`re[-\s]?(?:render|draw|generate|do|make|create|paint)`
const PLAIN_VERB = String.raw`(?:render|draw|make|generate|paint|create|do)`
const NOUN = String.raw`(?:image|picture|pic|photo|drawing|render)`
const VERSION = String.raw`(?:your|ur)\s+(?:own\s+)?version(?:\s+of\s+(?:it|that|this|the\s+${NOUN}))?`
const OBJECT = String.raw`(?:it|that|this|one|(?:the|that|this|your)\s+${NOUN}|${VERSION}|another\s+(?:one|version))`
const AGAIN = String.raw`(?:again|over|once\s+more|one\s+more\s+time)`
const TAIL = String.raw`(?:\s+(?:again|please|for\s+me))*\s*[.!?]*$`
const REDRAW = new RegExp(
  `${LEAD}(?:${RE_VERB}(?:\\s+${OBJECT})?|${PLAIN_VERB}\\s+(?:it|that|this|the\\s+${NOUN})\\s+${AGAIN}|${PLAIN_VERB}\\s+${VERSION}|${PLAIN_VERB}\\s+another\\s+(?:one|version))${TAIL}`,
  'i',
)

/** True for a bare redraw follow-up: "re-render it", "redraw your version of it", "draw it again", "make another one". */
export function isRedrawRequest(text: string): boolean {
  const t = extractImagePrompt(text).trim().replace(/\s+/g, ' ')
  return t.length > 0 && t.length <= 120 && REDRAW.test(t)
}

export interface ImageAsk {
  /** What the picture shows: the words its prompt is built from. */
  draw: string
  /** The request the subject came from: the web search query and the framing are read from it ('' when there is none). */
  subject: string
}

/** Longest photo description carried into the prompt: the diffusion text encoder truncates, and the subject stays first. */
const PHOTO_DESCRIPTION_MAX_CHARS = 300

function upToSentence(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim()
  if (t.length <= max) return t
  const cut = t.slice(0, max)
  const end = cut.lastIndexOf('. ')
  return (end > 80 ? cut.slice(0, end + 1) : cut).trim()
}

/**
 * The picture a redraw follow-up refers to, from the turns before it (`history`, oldest first), or null when `text` is not
 * a redraw or nothing earlier is a picture. It is a follow-up to a picture when the reply just before was a photo analysis,
 * or the message just before was an image request (or an earlier redraw of one).
 */
export function redrawImageAsk(history: ReadonlyArray<{ role: string; content: string }>, text: string): ImageAsk | null {
  if (!isRedrawRequest(text)) return null
  const users = history.filter(m => m.role === 'user')
  const previous = users[users.length - 1]
  const lastReply = [...history].reverse().find(m => m.role === 'assistant')
  const photo = lastReply && isPhotoAnalysisReply(lastReply.content) ? upToSentence(nexusHistoryText(lastReply.content), PHOTO_DESCRIPTION_MAX_CHARS) : ''
  const followsPicture = Boolean(photo) || Boolean(previous && (isImageGenerationRequest(previous.content) || isRedrawRequest(previous.content)))
  if (!followsPicture) return null
  const request = [...users].reverse().find(m => isImageGenerationRequest(m.content))
  const subject = request ? extractImagePrompt(request.content) : ''
  if (photo) return { draw: subject ? `${subject}. It should look like this: ${photo}` : `Make an image of this: ${photo}`, subject }
  return subject ? { draw: subject, subject } : null
}
