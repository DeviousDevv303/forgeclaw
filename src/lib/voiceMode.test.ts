import { describe, expect, it } from 'vitest'
import { createVoiceLoop, type VoiceRecognizer, type VoiceState } from './voiceMode'
import { diagnoseRecognition, formatRecognitionTrace } from './audioInput'

class FakeRec implements VoiceRecognizer {
  lang = ''; interimResults = false; continuous = true
  onresult: VoiceRecognizer['onresult'] = null
  onend: VoiceRecognizer['onend'] = null
  onerror: VoiceRecognizer['onerror'] = null
  onstart: (() => void) | null = null
  onaudiostart: (() => void) | null = null
  onsoundstart: (() => void) | null = null
  onspeechstart: (() => void) | null = null
  started = false; stopped = false; aborted = false
  throwOnStart: boolean
  constructor(throwOnStart = false) { this.throwOnStart = throwOnStart }
  start() { if (this.throwOnStart) throw new Error('not allowed outside a gesture'); this.started = true; this.onstart?.() }
  stop() { this.stopped = true; this.onend?.() }
  abort() { this.aborted = true }
  hear(text: string) { this.onaudiostart?.(); this.onsoundstart?.(); this.onspeechstart?.(); this.onresult?.({ results: [[{ transcript: text }]] }) }
  /** The Android "dead" shape: the service starts and ends without ever opening the mic. */
  dieSilently() { this.onend?.() }
  fail(code: string) { this.onerror?.({ error: code }); this.onend?.() }
}

function harness(opts: { permission?: 'granted' | 'denied' | 'prompt' | 'unknown'; noRecognizer?: boolean; sendOk?: boolean } = {}) {
  const recs: FakeRec[] = []
  let nextThrows = false
  const states: VoiceState[] = []
  const sent: string[] = []
  const heard: string[] = []
  const spoken: Array<{ text: string; done: () => void }> = []
  let stopSpeaking = 0
  const timers: Array<{ fn: () => void; ms: number; live: boolean }> = []
  let clock = 0
  const loop = createVoiceLoop({
    createRecognizer: () => {
      if (opts.noRecognizer) return null
      const r = new FakeRec(nextThrows)
      recs.push(r)
      return r
    },
    lang: () => 'en-US',
    sitePermission: () => opts.permission ?? 'granted',
    onHeard: t => heard.push(t),
    send: t => { sent.push(t); return opts.sendOk ?? true },
    speak: (text, done) => { spoken.push({ text, done }); return true },
    stopSpeaking: () => { stopSpeaking += 1 },
    onChange: s => states.push(s),
    schedule: (fn, ms) => { timers.push({ fn, ms, live: true }); return timers.length - 1 },
    cancel: h => { timers[h as number].live = false },
    now: () => clock,
  })
  const runTimers = () => { for (const t of timers) if (t.live) { t.live = false; t.fn() } }
  return {
    loop, recs, states, sent, heard, spoken, timers, runTimers,
    last: () => loop.state(), stopSpeakingCount: () => stopSpeaking,
    advance: (ms: number) => { clock += ms },
    throwOnNextStart: () => { nextThrows = true },
  }
}

describe('diagnoseRecognition (the Android "never works" evidence)', () => {
  it('a session that ends without ever opening the mic, site permission granted, is the speech service\'s own mic permission', () => {
    expect(diagnoseRecognition({ events: ['start', 'end'], heardChars: 0, durationMs: 120, sitePermission: 'granted' })).toBe('serviceMic')
  })
  it('not-allowed with the site permission granted is the service, not the site', () => {
    expect(diagnoseRecognition({ events: ['start', 'error:not-allowed', 'end'], heardChars: 0, durationMs: 40, sitePermission: 'granted' })).toBe('serviceMic')
  })
  it('not-allowed with the site permission denied is the site', () => {
    expect(diagnoseRecognition({ events: ['error:not-allowed', 'end'], heardChars: 0, durationMs: 40, sitePermission: 'denied' })).toBe('blocked')
  })
  it('a mic that opened but heard no sound is a silent mic', () => {
    expect(diagnoseRecognition({ events: ['start', 'audiostart', 'error:no-speech', 'end'], heardChars: 0, durationMs: 8000, sitePermission: 'granted' })).toBe('silentMic')
  })
  it('sound but no words is noWords', () => {
    expect(diagnoseRecognition({ events: ['start', 'audiostart', 'soundstart', 'end'], heardChars: 0, durationMs: 3000 })).toBe('noWords')
  })
  it('network and dead services keep their own names, and words are ok', () => {
    expect(diagnoseRecognition({ events: ['error:network', 'end'], heardChars: 0, durationMs: 10 })).toBe('network')
    expect(diagnoseRecognition({ events: ['error:service-not-allowed', 'end'], heardChars: 0, durationMs: 10 })).toBe('unsupported')
    expect(diagnoseRecognition({ events: ['start', 'result', 'end'], heardChars: 5, durationMs: 10 })).toBe('ok')
  })
  it('formats one line of evidence', () => {
    expect(formatRecognitionTrace({ events: ['start', 'end'], heardChars: 0, durationMs: 140.4, sitePermission: 'granted' })).toBe('start→end · 140 ms · site mic granted')
  })
})

describe('voice loop', () => {
  it('listens, sends what was said, speaks the reply, then reopens the mic', () => {
    const h = harness()
    h.loop.start()
    expect(h.last().phase).toBe('listening')
    expect(h.recs[0].continuous).toBe(false)
    h.recs[0].hear('what is the weather')
    expect(h.heard).toEqual(['what is the weather'])
    h.recs[0].stop()
    expect(h.sent).toEqual(['what is the weather'])
    expect(h.last().phase).toBe('waiting')
    h.loop.replyFinished('Sunny and warm.')
    expect(h.last().phase).toBe('speaking')
    expect(h.spoken[0].text).toBe('Sunny and warm.')
    expect(h.recs).toHaveLength(1) // the mic is not open while the reply is spoken
    h.spoken[0].done()
    h.runTimers()
    expect(h.recs).toHaveLength(2)
    expect(h.last().phase).toBe('listening')
  })

  it('sends after the silence backstop when the engine keeps the session open', () => {
    const h = harness()
    h.loop.start()
    h.recs[0].hear('hello')
    expect(h.sent).toEqual([])
    h.runTimers()
    expect(h.sent).toEqual(['hello'])
    expect(h.recs[0].aborted).toBe(true)
  })

  it('a late onend from the finished session sends nothing twice', () => {
    const h = harness()
    h.loop.start()
    const rec = h.recs[0]
    rec.hear('one')
    rec.stop()
    rec.onend?.()
    expect(h.sent).toEqual(['one'])
  })

  it('the Android dead-service shape turns voice mode OFF with the diagnosis and the evidence — never a fake listening state', () => {
    const h = harness({ permission: 'granted' })
    h.loop.start()
    h.advance(90)
    h.recs[0].dieSilently()
    expect(h.last()).toEqual({ phase: 'off', reason: 'serviceMic', trace: 'start→end · 90 ms · site mic granted' })
    expect(h.sent).toEqual([])
  })

  it('an engine that reports no audio stages but lived for seconds is a quiet room, not a dead mic', () => {
    expect(diagnoseRecognition({ events: ['start', 'end'], heardChars: 0, durationMs: 6000, sitePermission: 'granted' })).toBe('noWords')
    expect(diagnoseRecognition({ events: ['start', 'error:no-speech', 'end'], heardChars: 0, durationMs: 500, sitePermission: 'granted' })).toBe('noWords')
  })

  it('a mic that opens but never hears sound pauses with that evidence after one retry', () => {
    const h = harness()
    h.loop.start()
    const silent = (r: FakeRec) => { r.onaudiostart?.(); r.fail('no-speech') }
    silent(h.recs[0])
    expect(h.recs).toHaveLength(2)
    silent(h.recs[1])
    expect(h.last().phase).toBe('paused')
    expect(h.last().reason).toBe('silentMic')
    expect(h.last().trace).toMatch(/audiostart/)
  })

  it('a quiet room re-listens once, then pauses for a tap instead of keeping the mic hot', () => {
    const h = harness()
    h.loop.start()
    h.recs[0].hear('first')
    h.recs[0].stop()
    h.loop.replyFinished(null)
    h.runTimers()
    const quiet = (r: FakeRec) => { r.onaudiostart?.(); r.onsoundstart?.(); r.fail('no-speech') }
    quiet(h.recs[1])
    expect(h.recs).toHaveLength(3)
    quiet(h.recs[2])
    expect(h.last().phase).toBe('paused')
    expect(h.last().reason).toBe('heardNothing')
    h.loop.tap()
    expect(h.recs).toHaveLength(4)
    expect(h.last().phase).toBe('listening')
  })

  it('an automatic re-open refused outside a tap (the iOS shape) pauses for a tap, not off', () => {
    const h = harness()
    h.loop.start()
    h.recs[0].hear('hi')
    h.recs[0].stop()
    h.loop.replyFinished('Hello.')
    h.throwOnNextStart()
    h.spoken[0].done()
    h.runTimers()
    expect(h.last()).toMatchObject({ phase: 'paused', reason: 'tapToTalk' })
  })

  it('a re-open the service refuses after it already worked also pauses for a tap', () => {
    const h = harness()
    h.loop.start()
    h.recs[0].hear('hi')
    h.recs[0].stop()
    h.loop.replyFinished(null)
    h.runTimers()
    h.recs[1].fail('not-allowed')
    expect(h.last()).toMatchObject({ phase: 'paused', reason: 'tapToTalk' })
  })

  it('a start refused inside the toggle tap is off with startFailed', () => {
    const h = harness()
    h.throwOnNextStart()
    h.loop.start()
    expect(h.last()).toEqual({ phase: 'off', reason: 'startFailed' })
  })

  it('no recognizer in this browser is off with unsupported', () => {
    const h = harness({ noRecognizer: true })
    h.loop.start()
    expect(h.last()).toEqual({ phase: 'off', reason: 'unsupported' })
  })

  it('tapping while the reply is spoken cuts it short and listens', () => {
    const h = harness()
    h.loop.start()
    h.recs[0].hear('tell me a story')
    h.recs[0].stop()
    h.loop.replyFinished('Once upon a time.')
    h.loop.tap()
    expect(h.stopSpeakingCount()).toBe(1)
    expect(h.last().phase).toBe('listening')
    // The cut-short reply's own end must not open a second mic.
    h.spoken[0].done()
    h.runTimers()
    expect(h.recs).toHaveLength(2)
  })

  it('turning it off mid-reply stops speech and nothing reopens later', () => {
    const h = harness()
    h.loop.start()
    h.recs[0].hear('hi')
    h.recs[0].stop()
    h.loop.replyFinished('Hello there.')
    h.loop.stop()
    expect(h.stopSpeakingCount()).toBe(1)
    h.spoken[0].done()
    h.runTimers()
    expect(h.recs).toHaveLength(1)
    expect(h.last().phase).toBe('off')
  })

  it('a send that was refused pauses for a tap', () => {
    const h = harness({ sendOk: false })
    h.loop.start()
    h.recs[0].hear('hi')
    h.recs[0].stop()
    expect(h.last()).toMatchObject({ phase: 'paused', reason: 'tapToTalk' })
  })

  it('replyFinished is ignored unless a voice turn is waiting', () => {
    const h = harness()
    h.loop.replyFinished('stray')
    expect(h.spoken).toEqual([])
  })
})
