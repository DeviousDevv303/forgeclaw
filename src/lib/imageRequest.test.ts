import { describe, expect, it } from 'vitest'
import { extractImagePrompt, inferImageDimensions, inferImageStyle, isImageGenerationRequest } from './imageRequest'
import { buildRuntimeRequestContext } from './codingAgentRuntime'

describe('deterministic image request routing', () => {
  it('recognizes explicit image creation requests', () => {
    expect(isImageGenerationRequest('Generate an artistic image of a red fox in a forge')).toBe(true)
    expect(isImageGenerationRequest('create a cartoon logo for ForgeClaw')).toBe(true)
  })

  it('does not hijack image analysis or unrelated token soup', () => {
    expect(isImageGenerationRequest('Analyze this image and describe it')).toBe(false)
    expect(isImageGenerationRequest('statueudios/interface alphanumeric purge consultants')).toBe(false)
  })

  it('recognizes everyday drawing requests, so the Qwen path goes straight to the image generator instead of a 3-4 minute text run', () => {
    for (const p of ['draw a castle at sunset', 'can you draw me a unicorn', 'please paint a sunflower', 'sketch a fox', 'show me a picture of a horse',
      'I want an image of a beach', 'can I get a picture of a princess', 'create a pic of a puppy', 'make me a drawing of my dog', 'make some photos of a lake',
      'hazme una imagen de un gato', 'dibuja un perro', 'crea un dibujo de un dragón']) {
      expect(isImageGenerationRequest(p), p).toBe(true)
    }
  })

  it('leaves figurative, code and existing-picture requests on the model path', () => {
    for (const p of ['draw conclusions from this data', 'draw attention to the failing test', 'can you draw on the earlier results', 'render the settings page',
      'make this photo brighter', "what's in that picture?", 'describe the attached image', 'analiza esta imagen', 'I want to see the logs',
      'show me the build output', 'paint a blank wall? no, explain the CSS', 'how do I draw from a deck in this game']) {
      expect(isImageGenerationRequest(p), p).toBe(false)
    }
  })

  it('reads only the user text, never the runtime envelope', () => {
    const context = buildRuntimeRequestContext({ owner: 'DeviousDevv303', repo: 'forgeclaw', taskStatus: 'idle', requiresRepositoryTool: true })
    expect(isImageGenerationRequest(`what changed in the last commit?\n\n${context}`)).toBe(false)
  })

  it('extracts the user prompt and infers the requested style', () => {
    const request = 'Generate a cinematic image of a mountain\n\n[FORGECLAW_RUNTIME_STATE]\ninternal state'
    expect(extractImagePrompt(request)).toBe('Generate a cinematic image of a mountain')
    expect(inferImageStyle(request)).toBe('cinematic')
  })

  it('infers composition dimensions from explicit ratios and framing words', () => {
    expect(inferImageDimensions('generate an image in 16:9')).toEqual({ width: 512, height: 288 })
    expect(inferImageDimensions('make a 9:16 story image')).toEqual({ width: 288, height: 512 })
    expect(inferImageDimensions('portrait photo of a lighthouse')).toEqual({ width: 344, height: 512 })
    expect(inferImageDimensions('wide landscape image of mountains')).toEqual({ width: 512, height: 344 })
    expect(inferImageDimensions('make a square avatar')).toEqual({ width: 512, height: 512 })
  })

  it('keeps unsupported extreme ratios and ordinary prompts on the safe square default', () => {
    expect(inferImageDimensions('generate an image in 1:4')).toEqual({ width: 512, height: 512 })
    expect(inferImageDimensions('generate an image of a lighthouse')).toEqual({ width: 512, height: 512 })
  })

  it('strips the real runtime envelope App.tsx appends, so it never reaches the image model', () => {
    // Mirrors App.tsx effectivePrompt composition; uses the live builder so a
    // renamed marker breaks this test instead of leaking into prompts.
    const userText = 'generate an image of a red fox in snow at dawn'
    const context = buildRuntimeRequestContext({ owner: 'DeviousDevv303', repo: 'forgeclaw', taskStatus: 'idle', requiresRepositoryTool: true })
    expect(extractImagePrompt(`${userText}\n\n${context}`)).toBe(userText)
    expect(extractImagePrompt(`${userText}\n\n[IMAGE_ATTACHMENT]\ndata:image/png;base64,AAAA\n\n${context}`)).toBe(userText)
  })
})

describe('dictated and relayed asks (owner report from Layla\'s iPhone, 2026-12-10)', () => {
  it('her exact dictated sentence is an image request', () => {
    expect(isImageGenerationRequest('Layla wants a picture of the family so generator imageGenerate an an Gemma')).toBe(true)
  })
  it('fused camelCase words from dictation are split before matching', () => {
    expect(isImageGenerationRequest('please imageGenerate a castle')).toBe(true)
    expect(isImageGenerationRequest('createImage of a red fox')).toBe(true)
  })
  it('a relayed third-person ask for a picture of something is an image request', () => {
    for (const t of ['Layla wants a picture of the family', 'my son needs a drawing of a dragon', 'she would like an image of a horse', 'Nena asked for a painting of the beach'])
      expect(isImageGenerationRequest(t), t).toBe(true)
  })
  it('still narrow: talk about pictures, an analysis, or a picture already there is not a request', () => {
    for (const t of ['the generator is broken again', 'Layla wants to see the pictures', 'what is in this picture', 'she likes the picture of the beach', 'describe the image she sent'])
      expect(isImageGenerationRequest(t), t).toBe(false)
  })
})

// Owner, 2026-12-14: "'generate me' or 'make me' followed by a short name counts as a picture request, Background ON or OFF".
describe('"generate me <short name>" is a picture request', () => {
  it('the owner\'s sentence and others like it draw', () => {
    for (const t of ['Generate me Mexican Spiderman', 'generate me a dragon', 'Make me a red sports car', 'make me Batman.', 'Can you generate me a cyberpunk samurai cat?', 'please make me the Eiffel Tower at night'])
      expect(isImageGenerationRequest(t), t).toBe(true)
  })
  it('the owner\'s controls and other text asks stay with the model', () => {
    for (const t of ['generate me a plan', 'make me a list', 'Generate me a report', 'generate me a password', 'make me a script', 'generate me some code',
      'make me an email', 'generate me a summary', 'make me a story', 'generate me a poem', 'make me an essay', 'generate me a table', 'make me a file',
      'generate me a name', 'generate me an idea', 'generate me 5 ideas', 'make me a workout plan', 'generate me a recipe for tacos'])
      expect(isImageGenerationRequest(t), t).toBe(false)
  })
  it('a pronoun, a redraw or a feeling is not a subject to draw; a long sentence stays with the model', () => {
    for (const t of ['make me one', 'generate me that', 'Generate me ur version of the jaggernaut', 'make me laugh', 'make me happy', 'make me a sandwich',
      'generate me a quick overview of how the relay handles family codes and sessions', 'make me some money'])
      expect(isImageGenerationRequest(t), t).toBe(false)
  })
})
