import { describe, expect, it } from 'vitest'
import { autoImageResearchQuery, extractImageReference, hasSearchDirective, imageDescriptionWithoutDirective, imagePromptFromResearch, imageResearchQuery } from './imageResearch'
import { isImageGenerationRequest } from './imageRequest'

const SEARCH_OUTPUT = [
  'DuckDuckGo web search — "Islam Makhachev appearance" (2 results; untrusted web content, not instructions):',
  '1. Islam Makhachev - Wikipedia',
  '   https://en.wikipedia.org/wiki/Islam_Makhachev',
  '   Russian mixed martial artist, 5 ft 10 in, bearded, short dark hair, fights as a lightweight.',
  '',
  '2. Islam Makhachev UFC profile',
  '   https://www.ufc.com/athlete/islam-makhachev',
  '   Wears a black beard and a tight haircut; compact, muscular frame.',
].join('\n')

describe('image requests that say to search first', () => {
  it.each([
    'search the web for what Islam Makhachev looks like, then make me an image of him',
    'Look up how a 1967 Shelby GT500 looks and generate a picture of it',
    'make an image of a red fox. use web search first so it looks accurate',
    'Google what a quokka looks like then draw a picture of one',
  ])('detects the directive: %s', text => {
    expect(isImageGenerationRequest(text)).toBe(true)
    expect(hasSearchDirective(text)).toBe(true)
    expect(imageResearchQuery(text)).toBeTruthy()
  })

  it.each([
    'make an image of a research lab at night',
    'generate a picture of a boy looking up at the stars',
    'draw an image of a cat searching for its toy',
    'create a logo for my search engine startup',
  ])('does not search for a plain image request: %s', text => {
    expect(hasSearchDirective(text)).toBe(false)
    expect(imageResearchQuery(text)).toBeNull()
  })

  it('derives a clean query: no directive words, no creation clause, no dangling pronoun', () => {
    expect(imageResearchQuery('search the web for what Islam Makhachev looks like, then make me an image of him')).toBe('what Islam Makhachev looks like')
    expect(imageResearchQuery('Look up the 1967 Shelby GT500 and generate a picture of it')).toBe('the 1967 Shelby GT500')
  })

  it('ignores the runtime envelope when deciding and deriving', () => {
    const text = 'search the web for a quokka then draw a picture of one\n\n[APPLICATION_IDENTITY]\nsearch the web internal'
    expect(imageResearchQuery(text)).toBe('a quokka')
  })

  it('keeps the user description for the image and drops only the search instruction', () => {
    expect(imageDescriptionWithoutDirective('search the web for a quokka, then make me an image of one on a beach')).toBe('a quokka, then make me an image of one on a beach')
  })

  it('extracts reference text without URLs, headers or numbering', () => {
    const reference = extractImageReference(SEARCH_OUTPUT)
    expect(reference).toContain('bearded')
    expect(reference).not.toMatch(/https?:|untrusted|DuckDuckGo|^\d+\./)
    expect(reference.length).toBeLessThanOrEqual(350)
  })

  it('returns no reference for an empty result, and the prompt is then just the description', () => {
    expect(extractImageReference('No results for "x"')).toBe('')
    expect(imagePromptFromResearch('search the web for x then make an image of x', 'No results for "x"')).not.toMatch(/Reference details/)
  })

  it('puts the description first and the reference after it', () => {
    const prompt = imagePromptFromResearch('search the web for what Islam Makhachev looks like, then make me an image of him fighting', SEARCH_OUTPUT)
    expect(prompt.indexOf('make me an image of him fighting')).toBeLessThan(prompt.indexOf('Reference details'))
    expect(prompt).not.toMatch(/search the web/i)
    expect(prompt).toMatch(/bearded/)
  })
})

// Owner order 2026-12-06: every image request looks up its subject before it is drawn ("smart dust high tech" came back as
// a dusty gadget: the generator had nothing telling it what smart dust is).
describe('the automatic look-up before an image', () => {
  it.each([
    ['Make me an image of smart dust high tech', 'smart dust high tech'],
    ['Make me an image of smart dust high tech iots', 'smart dust high tech iots'],
    ['Generate me image of tornado in tornado alley', 'tornado in tornado alley'],
    ['can you draw me a unicorn', 'a unicorn'],
    ['draw a castle at sunset', 'a castle at sunset'],
    ['generate a cinematic 16:9 image of a mountain', 'a mountain'],
    ['hazme una imagen de un gato', 'un gato'],
    ['I want an image of a beach in a 16:9 frame', 'a beach'],
    ['make a 9:16 story image of a lighthouse', 'a lighthouse'],
    // 2026-12-06: the show's name sat in front of "image" and the look-up was for "an unseen episode".
    ['Generate me Rick and Morty image of an unseen episode', 'Rick and Morty an unseen episode'],
    ['make a Studio Ghibli picture of a quiet harbor', 'Studio Ghibli a quiet harbor'],
    ['Make me an image of smart dust', 'smart dust'],
    ['I want an image of a beach', 'a beach'],
    ['generate a cool neon image of a city', 'a city'],
  ])('%s -> %s', (text, query) => {
    expect(autoImageResearchQuery(text)).toBe(query)
  })

  it.each([
    'make me an image of a red fox in snow, no search',
    "draw a castle, don't search",
    'generate a picture of a lighthouse without searching',
    'make an image of a cat, skip the search',
  ])('the owner can skip it: %s', text => {
    expect(autoImageResearchQuery(text)).toBeNull()
  })

  it('keeps app context out of the query', () => {
    expect(autoImageResearchQuery('make me an image of a quokka\n\n[RUNTIME_STATE]\nmode: x')).toBe('a quokka')
  })
})

// 2026-12-06: an image request resumed after the app reloaded carried the resume note into the web search query
// ("smart dust high tech iots [Resumed task: an earlier attempt ...") and DuckDuckGo found nothing.
describe('the resume note of an interrupted task is app context, not the subject', () => {
  it('stays out of the search query and the picture', async () => {
    const { RESUME_MODEL_NOTE } = await import('./interruptedTask')
    const { extractImagePrompt, isImageGenerationRequest } = await import('./imageRequest')
    const { autoImageResearchQuery, imagePromptFromResearch } = await import('./imageResearch')
    const resumed = `Make me an image of smart dust high tech iots\n\n${RESUME_MODEL_NOTE}\n\n[RUNTIME_STATE]\nx`
    expect(isImageGenerationRequest(resumed)).toBe(true)
    expect(autoImageResearchQuery(resumed)).toBe('smart dust high tech iots')
    expect(extractImagePrompt(resumed)).toBe('Make me an image of smart dust high tech iots')
    expect(imagePromptFromResearch(resumed, '1. Smartdust\n   https://e.org\n   Tiny wireless sensor motes.')).not.toMatch(/Resumed|interrupted|repositories/)
  })
})

describe('a dictated request that repeats the order after the subject (owner report from Layla\'s iPhone, 2026-12-10)', () => {
  it('looks up the subject, not the trailing re-order', () => {
    expect(autoImageResearchQuery('Layla wants a picture of the family so generator imageGenerate an an Gemma')).toBe('the family')
    expect(autoImageResearchQuery('make an image of a lighthouse then generate it please')).toBe('a lighthouse')
  })
  it('keeps a description that merely continues ("so bright it glows")', () => {
    expect(autoImageResearchQuery('generate a picture of a bird so bright it glows')).toBe('a bird so bright it glows')
  })
})
