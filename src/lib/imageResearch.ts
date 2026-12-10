// ForgeClaw — "search the web, then make me an image".
//
// An image request that ALSO tells ForgeClaw to look something up first ("search the web for what
// Islam Makhachev looks like, then make me an image of him") used to skip the search entirely: the
// router's image intercept fired on the creation verb and sent the whole sentence — directive
// included — to the diffusion model as its prompt. This module is the deterministic half of the fix:
// recognise the directive, derive the search query, and fold what the search found into the image
// prompt. The router (providerRouter.ts) sequences the calls; executeTool still runs both, behind
// the same Guardian gate as every other call.
//
// Detection is deliberately narrow. A false positive spends a 15-40 s Actions search and can end the
// turn on a search failure, so only an explicit search instruction with a web/lookup object counts
// ("make an image of a research lab" must not).

const CREATION_VERBS = '(?:generate|create|make|draw|render|produce|design)'
const IMAGE_NOUNS = '(?:an?\\s+)?(?:image|picture|illustration|artwork|logo|portrait|icon|wallpaper)'

/** The explicit "go look it up first" phrases. */
const DIRECTIVE_PATTERNS: readonly RegExp[] = [
  /\b(?:search|browse|surf|scour|check)\s+(?:up\s+)?(?:the\s+)?(?:web|internet|net|online)\b/i,
  /\bsearch\s+(?:google|duckduckgo|ddg|bing)\b/i,
  /\b(?:do|run|perform|use)\s+(?:a\s+|the\s+)?(?:web|internet|online|google)\s*(?:search|research|lookup)?\b/i,
  /\bweb\s*search\b/i,
  /\bgoogle\s+(?:it|him|her|them|that|this|what|how|who|for|up)\b/i,
  /\blook\s+(?:it|him|her|them|that|this)\s+up\b/i,
  /\blook\s+up\b/i,
  /\bsearch\s+for\b/i,
  /\bresearch\s+(?:what|how|who|the\s+(?:real|actual))\b/i,
]

function stripEnvelope(text: string): string {
  // Same block markers as imageRequest.extractImagePrompt: everything from the first runtime envelope onward is app context.
  return text.replace(/\n\n\[(?:APPLICATION_IDENTITY|RUNTIME_STATE|FORGECLAW_RUNTIME_STATE|IMAGE_ATTACHMENT|Resumed\s+task)\b[\s\S]*$/i, '').trim()
}

function removeDirectives(text: string): string {
  let rest = text
  for (const pattern of DIRECTIVE_PATTERNS) rest = rest.replace(new RegExp(pattern.source, `${pattern.flags.replace('g', '')}g`), ' ')
  return rest
}

/** True when the text carries an explicit instruction to search/look something up. */
export function hasSearchDirective(text: string): boolean {
  const t = stripEnvelope(text)
  return DIRECTIVE_PATTERNS.some(pattern => pattern.test(t))
}

const CREATION_CLAUSE = new RegExp(`\\b${CREATION_VERBS}\\b\\s+(?:me\\s+|us\\s+)?${IMAGE_NOUNS}(?:\\s+(?:of|showing|depicting|with|that\\s+shows))?`, 'ig')
const FILLER = /\b(?:first|before(?:hand)?|and\s+then|then|and|so\s+(?:that\s+)?(?:it|you|the\s+(?:image|picture))\b[^,.;]*|to\s+(?:see|find\s+out|learn|check)\b|please|can\s+you|could\s+you|i\s+want\s+you\s+to|i\s+need\s+you\s+to)\b/ig

function tidy(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/^[\s,.;:!?-]+|[\s,.;:!?-]+$/g, '')
    .replace(/^(?:for|about|on|up)\b\s*/i, '')
    .trim()
}

/**
 * The search query for an image request that says to search first, or null when it does not.
 * The subject is what is left after the directive, the creation clause and the connecting filler are
 * removed; when nothing is left the whole request is the query rather than guessing a subject.
 */
export function imageResearchQuery(text: string): string | null {
  const task = stripEnvelope(text)
  if (!task || !hasSearchDirective(task)) return null
  // "Search the web for X, then make me an image of Y doing Z": the search is about X, so the creation clause and
  // everything after it stay out of the query. When the instruction comes after the clause, the whole request is the subject.
  const creation = new RegExp(CREATION_CLAUSE.source, 'i').exec(task)
  const before = creation ? task.slice(0, creation.index) : ''
  const scoped = hasSearchDirective(before) ? tidy(removeDirectives(before).replace(FILLER, ' ')) : ''
  if (scoped.length >= 3) return scoped.slice(0, 200)
  let rest = removeDirectives(task)
  rest = rest.replace(CREATION_CLAUSE, ' ').replace(FILLER, ' ')
  // A trailing object pronoun ("... of him") points back at the searched subject; it is no query term.
  rest = tidy(rest).replace(/\b(?:of\s+)?(?:him|her|them|it|that|this|one)$/i, '')
  const query = tidy(rest)
  return (query.length >= 3 ? query : tidy(task)).slice(0, 200)
}

/**
 * Owner ruling 2026-12-06 (replacing the 2026-11-22 directive "search-then-render only when I say so"): every image
 * request searches for its subject first. The generator renders only the words it is given, and no rule can tell which
 * subjects it does not know: the first "smart dust high tech" render came back as a gadget covered in dust, because
 * nothing told the generator that smart dust is a swarm of microscopic sensor chips; with a description it drew them.
 * A request can opt out ("no search"); unlike an explicit "search the web first", a failed or empty automatic search does
 * not stop the picture (providerRouter.nextImageResearchStep draws from the description and the chat says the search
 * found nothing usable).
 */
export const AUTO_IMAGE_RESEARCH = true

/** "no search", "don't search", "without searching", "skip the search": the owner opts a request out of the automatic search. */
const NO_SEARCH = /\b(?:no|without|skip(?:\s+the)?|don'?t|do\s+not)\s+(?:web\s+|online\s+)?(?:search(?:ing)?|look(?:ing)?\s+(?:it\s+)?up|research)\b/i
const DRAW_LEAD = /^(?:(?:hey|ok|okay)\b[\s,]*)?(?:(?:please|pls|can\s+you|could\s+you|would\s+you|will\s+you)\s+)*(?:draw|paint|sketch|illustrate|render)\b\s*(?:me\s+|us\s+)?/i
const SUBJECT_AFTER_NOUN = /\b(?:image|picture|pic|photo|illustration|artwork|drawing|painting|portrait|wallpaper|imagen|dibujo|foto|ilustración)s?\s+(?:of|showing|depicting|de)\s+([\s\S]+)$/i
const FRAMING = /\b(?:in\s+(?:a\s+)?)?\d{1,2}\s*:\s*\d{1,2}(?:\s+(?:frame|format|ratio|aspect(?:\s+ratio)?))?\b|\b(?:landscape|portrait|square|widescreen|vertical|horizontal)\s+(?:frame|format|orientation)\b/gi

/**
 * A dictated request often repeats the order after the subject: "a picture of the family so generator imageGenerate an an Gemma"
 * (owner's report from Layla's iPhone, 2026-12-10) searched the web for the whole tail. The subject ends where a clause that
 * only re-orders the picture begins (it carries a creation verb, "generator" or an image noun, camelCase split); a description
 * ("a bird so bright it glows") has none and is kept.
 */
const TRAILING_ORDER = /\s+(?:so|then|and\s+then|and|please|now)\b(?=[\s\S]*\b(?:generat\w*|creat\w*|make|draw|render|image|picture|pic|photo)\b|[\s\S]*[a-z](?:Generate|Create|Image|Picture))[\s\S]*$/i

/**
 * The search query for the automatic look-up before an image is drawn: the request's subject, with the creation clause,
 * the politeness and the framing removed. Null when the owner opted out, the switch is off, or no subject is left.
 */
export function autoImageResearchQuery(text: string): string | null {
  const task = stripEnvelope(text)
  if (!AUTO_IMAGE_RESEARCH || !task || NO_SEARCH.test(task)) return null
  // "a cinematic 16:9 image of a mountain": the subject is what the picture is OF; without that phrase, drop the verb.
  const of = SUBJECT_AFTER_NOUN.exec(task)
  const rest = (of ? of[1] : task.replace(CREATION_CLAUSE, ' ').replace(DRAW_LEAD, ' ')).replace(TRAILING_ORDER, '')
  const name = of ? nameBeforeNoun(task.slice(0, of.index)) : ''
  const query = tidy(`${name} ${rest.replace(FRAMING, ' ').replace(FILLER, ' ')}`)
  return query.length >= 3 ? query.slice(0, 200) : null
}

/** Capitalised words, joined only by connectors: a name ("Rick and Morty", "Studio Ghibli"), not a style ("cinematic 16:9"). */
const NAME_ONLY = /^[A-Z0-9][\w'’.-]*(?:\s+(?:and|&|of|the|de|y|[A-Z0-9][\w'’.-]*))*$/
const LEADING_CREATION = new RegExp(`^[\\s\\S]*?\\b${CREATION_VERBS}\\b\\s+(?:me\\s+|us\\s+)?`, 'i')

/**
 * The name in front of the image noun, when there is one. "Generate me Rick and Morty image of an unseen episode" (owner,
 * 2026-12-06) looked up "an unseen episode": the show's name sat before "image", and only the words after "image of" were
 * kept. A search helps most with names, so a capitalised name there joins the query; style words there do not.
 */
function nameBeforeNoun(before: string): string {
  const words = before.replace(LEADING_CREATION, '').trim().replace(/^(?:an?|the)\s+/i, '').replace(/^(?:an?|the)$/i, '').trim()
  return NAME_ONLY.test(words) ? words : ''
}

/** The user's request with only the search directive removed: the image description as the diffusion model should see it. */
export function imageDescriptionWithoutDirective(text: string): string {
  let rest = removeDirectives(stripEnvelope(text))
  rest = rest.replace(/\b(?:and\s+then|and|then|first|before(?:hand)?)\b(?=\s*[,.;]|\s*$)/ig, ' ')
  return tidy(rest.replace(/\s*,\s*,+/g, ','))
}

/** Longest reference text folded into the prompt: diffusion text encoders truncate, and the user's own words must stay first. */
export const IMAGE_REFERENCE_MAX_CHARS = 350

const HEADER_LINE = /^(?:DuckDuckGo\b[^\n]*|\[[^\]\n]*\]|No results for\b[^\n]*|Older results\b[^\n]*)$/i

/**
 * Reference text from a web_search result: the hits' titles and snippets, with URLs, the
 * "untrusted web content" header and workflow notes removed. Empty when the result held no hits.
 */
export function extractImageReference(searchOutput: string, maxChars = IMAGE_REFERENCE_MAX_CHARS): string {
  const parts: string[] = []
  let current = ''
  const flush = () => { if (current.trim()) parts.push(current.trim()); current = '' }
  for (const raw of searchOutput.split('\n')) {
    const line = raw.trim()
    if (!line) { flush(); continue }
    if (HEADER_LINE.test(line) || /^https?:\/\/\S+$/i.test(line)) continue
    const entry = /^\d+\.\s+(.*)$/.exec(line)
    if (entry) { flush(); current = entry[1]; continue }
    current = current ? `${current} — ${line.replace(/^[•\-*]\s*/, '')}` : line.replace(/^(?:Summary:\s*)?[•\-*]?\s*/, '')
  }
  flush()
  const cleaned = parts
    .map(part => part.replace(/https?:\/\/\S+/g, '').replace(/\p{Cc}/gu, ' ').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
  let out = ''
  for (const part of cleaned) {
    const next = out ? `${out} | ${part}` : part
    if (next.length > maxChars) {
      if (!out) out = part.slice(0, maxChars).replace(/\s+\S*$/, '')
      break
    }
    out = next
  }
  return out.trim()
}

/** The prompt generate_image receives: the user's description first, then the search's reference details. */
export function imagePromptFromResearch(text: string, searchOutput: string): string {
  const description = imageDescriptionWithoutDirective(text) || stripEnvelope(text)
  const reference = extractImageReference(searchOutput)
  return reference ? `${description}. Reference details from a web search (use them for accuracy): ${reference}` : description
}
