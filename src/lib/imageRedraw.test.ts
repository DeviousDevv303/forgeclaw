import { describe, expect, it } from 'vitest'
import { isRedrawFollowUp, isRedrawRequest, redrawImageAsk, redrawNamedSubject } from './imageRedraw'
import { isImageGenerationRequest } from './imageRequest'

const ANALYSIS = "The image depicts a hand holding a small, glowing object that appears to be a miniature device or component. The object is surrounded by a few other similar objects, suggesting a cluster or group. The background is dark, which helps to highlight the glowing object and the hand holding it.\n\nPhoto analyzed by ForgeClaw's vision workflow (Qwen/Qwen2-VL-2B-Instruct · run https://github.com/DeviousDevv303/forgeclaw/actions/runs/47606769233); the text-only Nexus checkpoint was not asked to interpret the image.\n— ForgeClaw"
const ASK = 'Make me an image of smart dust high tech iots'

describe('isRedrawRequest', () => {
  it.each(['Re render your version of it', 'Re render it', 'rerender it', 're-render it please', 'redraw it', 'redraw this picture', 'regenerate it', 'redo it',
    'draw it again', 'render it again', 'do it again', 'make another one', 'can you redraw your version of it?', 'Draw your own version'])('"%s" is a redraw', text => {
    expect(isRedrawRequest(text)).toBe(true)
  })
  it.each(['regenerate the report', 'redo the last commit', 'rerender the React component tree', 'do it', 'what is smart dust?', 'thanks, that is perfect',
    'draw conclusions from the build log', 'make it again with the tests passing first and then push'])('"%s" is not', text => {
    expect(isRedrawRequest(text)).toBe(false)
  })
})

describe('redrawImageAsk (owner report 2026-12-06)', () => {
  it('after a photo analysis: the earlier subject first, then what the photo shows', () => {
    const history = [
      { role: 'user', content: ASK }, { role: 'assistant', content: '' },
      { role: 'user', content: 'This is what we were aiming for' }, { role: 'assistant', content: ANALYSIS },
    ]
    const ask = redrawImageAsk(history, 'Re render your version of it')
    expect(ask?.subject).toBe(ASK)
    expect(ask?.draw.startsWith(`${ASK}. It should look like this: The image depicts a hand holding a small, glowing object`)).toBe(true)
    expect(ask?.draw).not.toMatch(/ForgeClaw|workflow|https?:|aiming for|Re render/i)
    expect(ask!.draw.length).toBeLessThanOrEqual(ASK.length + 330)
  })

  it('right after an image request: the same subject again', () => {
    const ask = redrawImageAsk([{ role: 'user', content: ASK }, { role: 'assistant', content: 'Searched the web first ("smart dust high tech iots") and used what it found as reference for this picture.' }], 'do it again')
    expect(ask).toEqual({ draw: ASK, subject: ASK })
  })

  it('chained redraws keep the original subject', () => {
    const history = [{ role: 'user', content: ASK }, { role: 'assistant', content: '' }, { role: 'user', content: 'Re render it' }, { role: 'assistant', content: '' }]
    expect(redrawImageAsk(history, 'again please')).toBeNull() // "again" alone is too loose to be a redraw
    expect(redrawImageAsk(history, 'redraw it')).toEqual({ draw: ASK, subject: ASK })
  })

  it('a photo with no earlier image request draws from the photo alone, with nothing to search for', () => {
    const ask = redrawImageAsk([{ role: 'user', content: 'what is this?' }, { role: 'assistant', content: ANALYSIS }], 'Draw your own version')
    expect(ask?.subject).toBe('')
    expect(ask?.draw.startsWith('Make an image of this: The image depicts')).toBe(true)
  })

  it('nothing earlier, or something else just before: not a picture request', () => {
    expect(redrawImageAsk([], 'Re render it')).toBeNull()
    expect(redrawImageAsk([{ role: 'user', content: 'run the tests' }, { role: 'assistant', content: 'Ran npx vitest run: all passed.' }], 'do it again')).toBeNull()
    expect(redrawImageAsk([{ role: 'user', content: ASK }, { role: 'assistant', content: '' }, { role: 'user', content: 'run the tests' }, { role: 'assistant', content: 'All passed.' }], 'do it again')).toBeNull()
  })
})

// Incident #002 (owner, 2026-12-13): "Generate me ur version of the jaggernaut", sent after a photo analysis, registered as no
// image intent and ended in prose. The grammar broke on "me" before "version" and on the named subject.
describe('Incident #002: an indirect object and a named subject', () => {
  const OWNER = 'Generate me ur version of the jaggernaut'
  const PHOTO_ANALYSIS = "The image shows a large armored figure standing in a ruined street, rubble and cracked concrete around its boots.\n\nPhoto analyzed by ForgeClaw's vision workflow (Qwen/Qwen2-VL-2B-Instruct · run https://github.com/DeviousDevv303/forgeclaw/actions/runs/1); the text-only Nexus checkpoint was not asked to interpret the image."
  const PHOTO_CHAT = [{ role: 'user', content: 'Me. A jaggernaut.' }, { role: 'assistant', content: PHOTO_ANALYSIS }]

  it("the owner's exact sentence is a redraw of the conversation's picture, named after its subject", () => {
    const ask = redrawImageAsk(PHOTO_CHAT, OWNER)
    expect(ask).not.toBeNull()
    expect(ask?.subject).toBe('')
    expect(ask?.draw.startsWith('jaggernaut. It should look like this: The image shows a large armored figure')).toBe(true)
    expect(ask?.draw).not.toMatch(/ForgeClaw|workflow|https?:|Generate me/i)
  })

  it('a chat with no picture gains nothing: no redraw, and the ungated detector is unchanged', () => {
    expect(redrawImageAsk([], OWNER)).toBeNull()
    expect(redrawImageAsk([{ role: 'user', content: 'tell me about juggernauts' }, { role: 'assistant', content: 'A juggernaut is an unstoppable force.' }], OWNER)).toBeNull()
    // isRedrawRequest also decides the web_search offer with no history check (App.tsx), so it does not widen.
    expect(isRedrawRequest(OWNER)).toBe(false)
    expect(isRedrawFollowUp(OWNER)).toBe(true)
  })

  it.each([
    ['Generate me your version', ''],
    ['make us your own version of that robot please', 'robot'],
    ['draw me ur take of the dragon', 'dragon'],
    ['Re render your version of it', ''],
  ])('"%s" is a redraw follow-up naming %j', (text, named) => {
    expect(isRedrawFollowUp(text)).toBe(true)
    expect(redrawNamedSubject(text)).toBe(named)
  })

  it('controls: the image request, the old redraw, photo questions and plain chat behave as before', () => {
    expect(isImageGenerationRequest('Generate me an image of majin Vegeta')).toBe(true)
    expect(isRedrawFollowUp('Generate me an image of majin Vegeta')).toBe(false)
    expect(isRedrawRequest('Re render your version of it')).toBe(true)
    for (const text of ['what is he holding?', 'tell me a joke', 'regenerate the report', 'give me your version of events', 'generate me a summary of the report']) {
      expect(redrawImageAsk(PHOTO_CHAT, text), text).toBeNull()
    }
  })
})
