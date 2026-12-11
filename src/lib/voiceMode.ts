// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.

/**
 * Hands-free voice mode (owner directive 2026-12-10): listen → send what was said → read the
 * reply aloud → listen again, until the toggle is turned off. Built on the two pieces the chat
 * already has: the browser's speech recognition (the 🎤 dictation path) and the read-aloud
 * controller (lib/speech.ts). No clip-upload path: if live recognition cannot run here, voice
 * mode says why, with the session's own evidence, and turns itself off — it never pretends.
 *
 * The loop is a plain state machine with injected browser pieces so every transition is
 * testable without a browser. App.tsx owns the wiring (composer, send, reply detection).
 *
 * Platform notes this design answers to:
 *  - Each listen is ONE utterance (continuous = false): the recognizer's own end-of-speech
 *    detection ends the turn, with a silence timer as the backstop. Android Chrome's
 *    continuous mode is the unreliable one (duplicated or dropped results).
 *  - iOS Safari may refuse to start the mic or speech outside a tap. The first listen happens
 *    inside the toggle tap; if an automatic re-listen is refused later, the loop PAUSES with
 *    "tap to talk" instead of dying — one tap continues it, inside a gesture.
 *  - The mic is never open while the reply is being spoken (it would hear the speaker), and
 *    re-opens a short beat after speech ends so the tail of the voice is not captured.
 */

import { diagnoseRecognition, formatRecognitionTrace, type RecognitionDiagnosis, type RecognitionTrace } from './audioInput'

export interface VoiceRecognizer {
  lang: string
  interimResults: boolean
  continuous: boolean
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null
  onend: (() => void) | null
  onerror: ((event: { error?: string }) => void) | null
  onstart?: (() => void) | null
  onaudiostart?: (() => void) | null
  onsoundstart?: (() => void) | null
  onspeechstart?: (() => void) | null
  start: () => void
  stop: () => void
  abort?: () => void
}

export type VoicePhase = 'off' | 'listening' | 'waiting' | 'speaking' | 'paused'

/** Why the loop is paused or off. Diagnoses come from the recognition trace (audioInput.ts). */
export type VoiceReason = RecognitionDiagnosis | 'heardNothing' | 'tapToTalk' | 'startFailed' | 'noSynth'

export interface VoiceState {
  phase: VoicePhase
  reason?: VoiceReason
  /** One line of evidence from the session that failed, for the user to read or screenshot. */
  trace?: string
}

export interface VoiceLoopDeps {
  /** A fresh recognizer, or null when this browser has none. May throw (embedded WebViews). */
  createRecognizer: () => VoiceRecognizer | null
  lang: () => string
  /** The site's mic permission as last read (the trace needs it to tell the two permissions apart). */
  sitePermission: () => RecognitionTrace['sitePermission']
  /** Live transcript of the current listen, for the composer. */
  onHeard: (text: string) => void
  /** Send what was said. False when nothing was sent (a run is still going, say). */
  send: (text: string) => boolean
  /** Speak the reply; call onDone when it ends on its own. False when there is nothing to say. */
  speak: (text: string, onDone: () => void) => boolean
  stopSpeaking: () => void
  onChange: (state: VoiceState) => void
  schedule?: (fn: () => void, ms: number) => unknown
  cancel?: (handle: unknown) => void
  now?: () => number
  /** Silence after the last words before the turn is sent anyway. */
  silenceMs?: number
  /** Beat between the end of the spoken reply and the mic re-opening. */
  reopenDelayMs?: number
}

const DEFAULT_SILENCE_MS = 1600
const DEFAULT_REOPEN_DELAY_MS = 350
/** Empty listens in a row before the loop stops re-opening the mic on its own. */
const MAX_EMPTY_LISTENS = 2

export function createVoiceLoop(deps: VoiceLoopDeps) {
  const schedule = deps.schedule ?? ((fn: () => void, ms: number) => setTimeout(fn, ms))
  const cancel = deps.cancel ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>))
  const now = deps.now ?? (() => Date.now())
  const silenceMs = deps.silenceMs ?? DEFAULT_SILENCE_MS
  const reopenDelayMs = deps.reopenDelayMs ?? DEFAULT_REOPEN_DELAY_MS

  let state: VoiceState = { phase: 'off' }
  // Every listen, speak and scheduled re-open carries the generation it was started in; anything
  // from an older generation (the toggle went off, or a newer listen began) is ignored.
  let generation = 0
  let recognizer: VoiceRecognizer | null = null
  let silenceTimer: unknown = null
  let reopenTimer: unknown = null
  let emptyListens = 0
  let heardThisSession = false

  const set = (next: VoiceState) => { state = next; deps.onChange(next) }
  const clearTimers = () => {
    if (silenceTimer !== null) { cancel(silenceTimer); silenceTimer = null }
    if (reopenTimer !== null) { cancel(reopenTimer); reopenTimer = null }
  }
  const dropRecognizer = () => {
    const rec = recognizer
    recognizer = null
    if (!rec) return
    rec.onresult = null; rec.onend = null; rec.onerror = null
    rec.onstart = null; rec.onaudiostart = null; rec.onsoundstart = null; rec.onspeechstart = null
    try { (rec.abort ?? rec.stop).call(rec) } catch { /* already ended */ }
  }

  function listen(fromGesture: boolean): void {
    clearTimers()
    dropRecognizer()
    const mine = ++generation
    let rec: VoiceRecognizer | null
    try {
      rec = deps.createRecognizer()
    } catch {
      set({ phase: 'off', reason: 'startFailed' })
      return
    }
    if (!rec) { set({ phase: 'off', reason: 'unsupported' }); return }
    const trace: RecognitionTrace = { events: [], heardChars: 0, durationMs: 0, sitePermission: deps.sitePermission() }
    const startedAt = now()
    let transcript = ''
    let done = false
    const mark = (event: string) => { if (mine === generation) trace.events.push(event) }

    const finish = () => {
      if (done || mine !== generation) return
      done = true
      if (silenceTimer !== null) { cancel(silenceTimer); silenceTimer = null }
      trace.durationMs = now() - startedAt
      // Detach before stopping so the recognizer's own late onend/onresult cannot re-enter.
      dropRecognizer()
      const text = transcript.trim()
      if (text) {
        emptyListens = 0
        heardThisSession = true
        set({ phase: 'waiting' })
        if (!deps.send(text)) set({ phase: 'paused', reason: 'tapToTalk' })
        return
      }
      const diagnosis = diagnoseRecognition(trace)
      const evidence = formatRecognitionTrace(trace)
      if (diagnosis === 'noWords' || diagnosis === 'silentMic') {
        // Quiet room, or the user had nothing to say: re-open once, then wait for a tap rather
        // than keeping a hot mic open forever.
        emptyListens += 1
        if (emptyListens < MAX_EMPTY_LISTENS) { listen(false); return }
        emptyListens = 0
        // A silent mic keeps its own name and evidence: it is the "mic opened, nothing arrived" case.
        set({ phase: 'paused', reason: diagnosis === 'silentMic' ? 'silentMic' : 'heardNothing', trace: evidence })
        return
      }
      if (!fromGesture && heardThisSession && (diagnosis === 'serviceMic' || diagnosis === 'blocked' || diagnosis === 'aborted')) {
        // It worked earlier in this session, so this is the platform refusing a re-open outside a
        // tap (the iOS shape), not a broken mic: pause, and let one tap carry on.
        set({ phase: 'paused', reason: 'tapToTalk', trace: evidence })
        return
      }
      // The mic or the speech service cannot run here. Say exactly what the session showed and stop.
      set({ phase: 'off', reason: diagnosis, trace: evidence })
    }

    rec.lang = deps.lang()
    rec.interimResults = true
    rec.continuous = false
    rec.onstart = () => mark('start')
    rec.onaudiostart = () => mark('audiostart')
    rec.onsoundstart = () => mark('soundstart')
    rec.onspeechstart = () => mark('speechstart')
    rec.onresult = event => {
      if (mine !== generation || done) return
      if (!trace.events.includes('result')) mark('result')
      let text = ''
      for (let i = 0; i < event.results.length; i++) text += event.results[i][0].transcript
      transcript = text
      trace.heardChars = text.trim().length
      deps.onHeard(text)
      // The recognizer normally ends the utterance itself; this is the backstop for engines
      // that keep the session open after the speaker has stopped.
      if (silenceTimer !== null) cancel(silenceTimer)
      silenceTimer = schedule(() => { silenceTimer = null; finish() }, silenceMs)
    }
    rec.onerror = event => { mark(`error:${event?.error || 'unknown'}`) }
    rec.onend = () => { mark('end'); finish() }
    recognizer = rec
    set({ phase: 'listening' })
    try {
      rec.start()
    } catch {
      recognizer = null
      done = true
      set(fromGesture ? { phase: 'off', reason: 'startFailed' } : { phase: 'paused', reason: 'tapToTalk' })
    }
  }

  return {
    state: () => state,
    /** Turn voice mode on. Call from the tap itself: iOS only opens the mic inside a gesture. */
    start(): void {
      emptyListens = 0
      heardThisSession = false
      listen(true)
    },
    /** Turn voice mode off: mic closed, reply speech stopped, every pending step dropped. */
    stop(): void {
      generation += 1
      clearTimers()
      dropRecognizer()
      if (state.phase === 'speaking') deps.stopSpeaking()
      set({ phase: 'off' })
    },
    /**
     * The tap while voice mode is on: from paused it listens again; while the reply is being
     * spoken it cuts the reply short and listens (barge-in); while listening it sends now.
     */
    tap(): void {
      if (state.phase === 'paused') { emptyListens = 0; listen(true); return }
      if (state.phase === 'speaking') { generation += 1; deps.stopSpeaking(); listen(true); return }
      if (state.phase === 'listening' && recognizer) {
        try { recognizer.stop() } catch { /* onend still decides */ }
      }
    },
    /** The run started by the last send has ended; `reply` is its new answer, or null when there is none. */
    replyFinished(reply: string | null): void {
      if (state.phase !== 'waiting') return
      const mine = ++generation
      const reopen = () => {
        if (mine !== generation) return
        reopenTimer = schedule(() => { reopenTimer = null; if (mine === generation) listen(false) }, reopenDelayMs)
      }
      if (reply) {
        set({ phase: 'speaking' })
        let spoken = false
        try { spoken = deps.speak(reply, reopen) } catch { spoken = false }
        if (spoken) return
      }
      reopen()
    },
  }
}

export type VoiceLoop = ReturnType<typeof createVoiceLoop>
