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

export function isImageGenerationRequest(text: string): boolean {
  const normalized = extractImagePrompt(text).trim().replace(/\s+/g, ' ')
  if (!normalized || /\b(?:analyze|analyse|describe|inspect|edit|modify|analiza|describe|describir)\b.{0,40}\b(?:image|imagen|photo|foto|picture)\b/i.test(normalized)) return false
  // A picture the user already has ("make this photo brighter", "what's in that picture") is analysis or editing, not a new image.
  if (/\b(?:this|that|these|those|attached|esta|esa)\s+(?:image|picture|pic|photo|drawing|painting|imagen|foto)s?\b/i.test(normalized)) return false
  return new RegExp(`\\b${CREATION_VERBS}\\b.{0,80}\\b${IMAGE_NOUNS}\\b`, 'i').test(normalized)
    || new RegExp(`\\b${IMAGE_NOUNS}\\b.{0,40}\\b${CREATION_VERBS}\\b`, 'i').test(normalized)
    || new RegExp(`\\b${REQUEST_PHRASES}\\b.{0,20}\\b${IMAGE_NOUNS}\\s+of\\b`, 'i').test(normalized)
    || DRAW_IMPERATIVE.test(normalized)
    || SPANISH.test(normalized)
}

// Everything from the first runtime envelope block onward is application
// context (identity, runtime state, attachments), never part of the user's
// image description. The legacy FORGECLAW_RUNTIME_STATE name is kept so older
// stored prompts still strip cleanly.
const RUNTIME_ENVELOPE = /\n\n\[(?:APPLICATION_IDENTITY|RUNTIME_STATE|FORGECLAW_RUNTIME_STATE|IMAGE_ATTACHMENT)\b[\s\S]*$/i

export function extractImagePrompt(text: string): string {
  return text.replace(RUNTIME_ENVELOPE, '').trim()
}

export function inferImageStyle(text: string): string {
  const styles = ['realistic', 'artistic', 'cartoon', 'anime', 'watercolor', 'oil painting', 'pixel art', 'cinematic']
  const match = styles.find(style => new RegExp(`\\b${style.replace(' ', '\\s+')}\\b`, 'i').test(text))
  return match ?? 'realistic'
}
