// ForgeClaw — deterministic image request routing.
// Image generation is an external workflow side effect, so intent detection is
// deliberately narrow: only explicit creation verbs paired with image nouns
// qualify. Ordinary discussion or image-analysis prompts stay on the model path.

const CREATION_VERBS = '(?:generate|create|make|draw|render|produce|design|paint|sketch|illustrate)'
const IMAGE_NOUNS = '(?:an?\\s+)?(?:image|picture|pic|photo|drawing|painting|sketch|illustration|artwork|logo|portrait|icon|wallpaper)s?'
// A request verb plus an image noun: "I want an image of", "can I get a picture of", "show me a picture of".
const REQUEST_PHRASES = '(?:i\\s+(?:want|need|would\\s+like)|i\'d\\s+like|can\\s+i\\s+(?:get|have|see)|could\\s+i\\s+(?:get|have|see)|give\\s+me|show\\s+me|send\\s+me)'
// Imperative drawing verbs need no noun ("draw a castle", "can you paint me a sunflower") — but not their figurative uses.
const DRAW_IMPERATIVE = /^(?:(?:hey|ok|okay)\b[\s,]*)?(?:(?:please|pls|can you|could you|would you|will you)\s+)*(?:draw|paint|sketch|illustrate)\b(?!\s+(?:conclusions?|attention|comparisons?|parallels?|lessons?|on\b|from\b|up\b|out\b|back\b|near\b|a\s+line\b|the\s+line\b|a\s+blank\b))/i
// Spanish (the app ships an es locale): "hazme una imagen de", "crea un dibujo de", "dibuja un perro".
const SPANISH = /\b(?:hazme|haz|crea|creame|créame|genera|generame|genérame|dibuja|dibújame|dibujame|pinta|píntame|pintame)\b.{0,60}\b(?:imagen|imágenes|dibujo|foto|fotografía|ilustración|retrato|logo|fondo de pantalla)\b|^(?:(?:por favor|puedes)\s+)*(?:dibuja|dibújame|dibujame|pinta|píntame|pintame)\b/i

// "Generate me Mexican Spiderman" (owner, 2026-12-14): "generate me" or "make me" followed by a short name, and nothing
// else, asks for a picture of it, Background ON or OFF. The whole message is the request (at most five words after "me"),
// so a longer sentence stays with the model. Text, code and documents stay with the model (the owner's list, plus more
// words of the same kind), as do a pronoun or "your version" (a redraw, imageRedraw.ts, needs the conversation's picture)
// and "make me <feeling>" ("make me laugh"), which is not a thing to draw.
const GENERATE_ME = /^(?:(?:hey|ok|okay)\b[\s,]*)?(?:(?:please|pls|can you|could you|would you|will you)\s+)*(?:generate|make)\s+(?:me|us)\s+(?:an?\s+|the\s+|some\s+)?([a-z0-9][\w'-]*(?:\s+[a-z0-9][\w'-]*){0,4})\s*[.!?]*$/i
const GENERATE_ME_TEXT = new RegExp(`\\b(?:${[
  // the owner's list
  'report', 'list', 'password', 'code', 'script', 'email', 'summary', 'plan', 'story', 'poem', 'essay', 'table', 'file', 'name', 'idea',
  // more text, code and documents
  'program', 'app', 'website', 'site', 'function', 'query', 'regex', 'spreadsheet', 'document', 'doc', 'pdf', 'letter', 'message', 'text',
  'tweet', 'post', 'caption', 'title', 'bio', 'resume', 'outline', 'article', 'blog', 'paragraph', 'sentence', 'description', 'prompt',
  'question', 'quiz', 'answer', 'response', 'reply', 'joke', 'song', 'lyrics', 'recipe', 'quote', 'schedule', 'workout', 'routine',
  'number', 'username', 'key', 'token', 'uuid', 'json', 'csv', 'sql', 'html', 'readme', 'note', 'notes', 'speech',
  // a pronoun or a redraw: the subject is in the conversation, not in the message
  'it', 'that', 'this', 'one', 'them', 'those', 'these', 'something', 'anything', 'your', 'ur', 'version', 'take', 'copy',
  // "make me <feeling or state>", and things to make rather than draw
  'laugh', 'smile', 'cry', 'happy', 'sad', 'rich', 'proud', 'feel', 'better', 'money', 'sandwich', 'coffee', 'breakfast', 'lunch', 'dinner', 'food', 'drink',
].join('|')})s?\\b`, 'i')

function isGenerateMeRequest(text: string): boolean {
  const match = GENERATE_ME.exec(text)
  return Boolean(match && !GENERATE_ME_TEXT.test(match[1]))
}

// Someone else's ask, relayed: "Layla wants a picture of the family", "my son needs a drawing of a dragon".
const THIRD_PERSON_ASK = '(?:wants|needs|would\\s+like|asked\\s+for|asks\\s+for)'

export function isImageGenerationRequest(text: string): boolean {
  // Voice dictation fuses words ("imageGenerate", owner's report from Layla's iPhone, 2026-12-10): split camelCase before matching.
  const normalized = extractImagePrompt(text).trim().replace(/([a-z])([A-Z])/g, '$1 $2').replace(/\s+/g, ' ')
  if (!normalized || /\b(?:analyze|analyse|describe|inspect|edit|modify|analiza|describe|describir)\b.{0,40}\b(?:image|imagen|photo|foto|picture)\b/i.test(normalized)) return false
  // A picture the user already has ("make this photo brighter", "what's in that picture") is analysis or editing, not a new image.
  if (/\b(?:this|that|these|those|attached|esta|esa)\s+(?:image|picture|pic|photo|drawing|painting|imagen|foto)s?\b/i.test(normalized)) return false
  return new RegExp(`\\b${CREATION_VERBS}\\b.{0,80}\\b${IMAGE_NOUNS}\\b`, 'i').test(normalized)
    || new RegExp(`\\b${IMAGE_NOUNS}\\b.{0,40}\\b${CREATION_VERBS}\\b`, 'i').test(normalized)
    || new RegExp(`\\b${REQUEST_PHRASES}\\b.{0,20}\\b${IMAGE_NOUNS}\\s+of\\b`, 'i').test(normalized)
    || new RegExp(`\\b${THIRD_PERSON_ASK}\\s+${IMAGE_NOUNS}\\s+of\\b`, 'i').test(normalized)
    || DRAW_IMPERATIVE.test(normalized)
    || SPANISH.test(normalized)
    || isGenerateMeRequest(normalized)
}

// Everything from the first runtime envelope block onward is application
// context (identity, runtime state, attachments, the resume note of an
// interrupted task), never part of the user's image description. 2026-12-06: a
// resumed "Make me an image of smart dust high tech iots" sent the resume note
// to the web search, which found nothing for it. The legacy FORGECLAW_RUNTIME_STATE name is kept so older
// stored prompts still strip cleanly.
const RUNTIME_ENVELOPE = /\n\n\[(?:APPLICATION_IDENTITY|RUNTIME_STATE|FORGECLAW_RUNTIME_STATE|IMAGE_ATTACHMENT|Resumed\s+task)\b[\s\S]*$/i

export function extractImagePrompt(text: string): string {
  return text.replace(RUNTIME_ENVELOPE, '').trim()
}

export function inferImageStyle(text: string): string {
  const styles = ['realistic', 'artistic', 'cartoon', 'anime', 'watercolor', 'oil painting', 'pixel art', 'cinematic']
  const match = styles.find(style => new RegExp(`\\b${style.replace(' ', '\\s+')}\\b`, 'i').test(text))
  return match ?? 'realistic'
}

export interface ImageDimensions {
  width: number
  height: number
}

/**
 * Infer a composition ratio from an explicit ratio or common framing language.
 * Keep the longest side at 512px so the default FLUX.2 klein path stays within
 * its runner-verified budget; dimensions are rounded to the model's multiple of 8.
 */
export function inferImageDimensions(text: string): ImageDimensions {
  const explicitRatio = /(?:aspect\s*(?:ratio)?\s*)?(\d{1,2})\s*:\s*(\d{1,2})/i.exec(text)
  if (explicitRatio) {
    const first = Number(explicitRatio[1])
    const second = Number(explicitRatio[2])
    if (first > 0 && second > 0 && first / second >= 0.5 && first / second <= 2) {
      return dimensionsForRatio(first, second)
    }
  }

  if (/\b(?:square|1\s*:\s*1|avatar|profile\s+picture)\b/i.test(text)) return { width: 512, height: 512 }
  if (/\b(?:story|reel|tiktok|9\s*:\s*16)\b/i.test(text)) return dimensionsForRatio(9, 16)
  if (/\b(?:widescreen|cinematic\s+frame|16\s*:\s*9)\b/i.test(text)) return dimensionsForRatio(16, 9)
  if (/\b(?:banner|wide\s+banner|2\s*:\s*1)\b/i.test(text)) return dimensionsForRatio(2, 1)
  if (/\b(?:portrait|vertical|book\s+cover|full[- ]body)\b/i.test(text)) return dimensionsForRatio(2, 3)
  if (/\b(?:landscape|horizontal|wide\s+shot|3\s*:\s*2)\b/i.test(text)) return dimensionsForRatio(3, 2)
  return { width: 512, height: 512 }
}

function dimensionsForRatio(widthRatio: number, heightRatio: number): ImageDimensions {
  const longest = Math.max(widthRatio, heightRatio)
  const shortSide = Math.max(256, Math.round((512 * Math.min(widthRatio, heightRatio) / longest) / 8) * 8)
  return widthRatio >= heightRatio
    ? { width: 512, height: shortSide }
    : { width: shortSide, height: 512 }
}
