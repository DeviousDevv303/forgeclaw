// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
// ─── Audio clips the app can transcribe ─────────────────────────────────────
// The browser-side half of voice-to-text: which clips count as audio, how a recorded
// or attached clip becomes a data URL, and which MediaRecorder format to ask for.
// The transcription itself runs on GitHub Actions (see audioTranscribe.ts).

/** Clips are voice notes, not podcasts: 10 MB covers ~20 minutes of Opus and bounds the upload. */
export const MAX_AUDIO_BYTES = 10 * 1024 * 1024

const EXTENSIONS: Record<string, string> = {
  'audio/webm': 'webm',
  'audio/mp4': 'mp4',
  'audio/x-m4a': 'm4a',
  'audio/m4a': 'm4a',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/ogg': 'ogg',
  'audio/flac': 'flac',
  'audio/aac': 'aac',
}

const EXTENSION_LIST = Object.values(EXTENSIONS).filter((v, i, a) => a.indexOf(v) === i)

/** The file extension for a supported audio media type (codec parameters stripped), else null. */
export function audioExtensionForMediaType(mediaType: string): string | null {
  return EXTENSIONS[mediaType.toLowerCase().split(';')[0].trim()] ?? null
}

/** The file extension of a name like "Voice Memo.m4a" when it names a supported clip, else null. */
export function audioExtensionForName(name: string): string | null {
  const ext = /\.([a-z0-9]+)$/i.exec(name.trim())?.[1]?.toLowerCase() ?? ''
  return EXTENSION_LIST.includes(ext) ? ext : null
}

/** Parse a base64 audio data URL. The media type must be one the transcription workflow accepts. */
export function parseAudioDataUrl(url: string): { mediaType: string; data: string; extension: string } | null {
  const match = /^data:(audio\/[a-z0-9+.-]+(?:;[a-z0-9=.-]+)*);base64,([A-Za-z0-9+/=\s]+)$/i.exec(url.trim())
  if (!match) return null
  const mediaType = match[1].toLowerCase()
  const extension = audioExtensionForMediaType(mediaType)
  if (!extension) return null
  return { mediaType, data: match[2].replace(/\s+/g, ''), extension }
}

/** Approximate decoded byte size of a base64 data URL payload. */
export function audioDataUrlBytes(dataUrl: string): number {
  const data = dataUrl.slice(dataUrl.indexOf(',') + 1).replace(/\s+/g, '')
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor((data.length * 3) / 4) - padding)
}

/**
 * An attached file is an audio clip when its content is an audio data URL — or when the
 * file name says so: iOS hands over voice memos (.m4a) with an empty or generic type, so
 * the content can arrive as an application/octet-stream data URL or even as raw text.
 */
export function isAudioAttachment(file: { name: string }, content: string): boolean {
  if (content.startsWith('data:audio/')) return parseAudioDataUrl(content) !== null
  // A video declares itself: an .mp4 VIDEO shares its extension with audio .mp4, and the
  // name fallback below used to claim it as a voice clip — the send then died inside
  // transcription, which rejects the video data URL, and the user's message never sent.
  if (content.startsWith('data:video/')) return false
  if (content.startsWith('data:image')) return false
  return audioExtensionForName(file.name) !== null
}

/** MediaRecorder + getUserMedia both present (the record-and-transcribe fallback can run). */
export function recorderSupported(win: unknown, nav: unknown): boolean {
  const w = win as { MediaRecorder?: unknown } | null | undefined
  const n = nav as { mediaDevices?: { getUserMedia?: unknown } } | null | undefined
  return Boolean(w && typeof w.MediaRecorder === 'function' && n?.mediaDevices && typeof n.mediaDevices.getUserMedia === 'function')
}

/**
 * The MediaRecorder mime type to request, best first. Chrome records WebM/Opus; iOS Safari
 * (14.1+) records MP4/AAC and rejects the WebM types — the workflow decodes both. '' means
 * "the browser's default", for recorders with no isTypeSupported.
 */
export function pickRecorderMimeType(isTypeSupported: (type: string) => boolean): string {
  for (const candidate of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/ogg']) {
    try {
      if (isTypeSupported(candidate)) return candidate
    } catch {
      // A recorder that throws on a probe gets the browser default below.
      return ''
    }
  }
  return ''
}

/**
 * Recognition error codes that mean the speech SERVICE is unusable in this browser, as
 * opposed to a problem with the mic or the speech: embedded Android WebViews expose
 * webkitSpeechRecognition but every session dies with 'service-not-allowed', and a
 * language the service does not carry never starts. Retrying Web Speech cannot fix
 * either — the record-and-transcribe path is the working route there.
 */
export function recognitionServiceDeadEnd(code: string): boolean {
  return code === 'service-not-allowed' || code === 'language-not-supported'
}

/**
 * What one Web Speech session actually did, recorded from its own events (owner fact
 * 2026-12-10: dictation has NEVER worked on the owner's Android Chrome, mic permission
 * allowed, while it works on iOS). A session that dies without a word used to leave no
 * evidence at all: onend with no result and no error was treated as a normal stop, so the
 * button just went quiet. The trace is the evidence: which stages the speech service
 * reached before it ended, what it said, and what the SITE's mic permission was.
 */
export interface RecognitionTrace {
  /** Events in order: start, audiostart, soundstart, speechstart, result, error:<code>, end. */
  events: string[]
  /** Characters of transcript received (0 = nothing heard). */
  heardChars: number
  /** How long the session lived, start() to end. */
  durationMs: number
  /** navigator.permissions state for the microphone, when the browser reports it. */
  sitePermission?: 'granted' | 'denied' | 'prompt' | 'unknown'
}

/**
 * The diagnosis a session's trace supports. Ordered by the stage the service failed at:
 *  - serviceMic: the service never opened the mic (no audiostart) although this site may use
 *    it, or it reported not-allowed/audio-capture while the site permission is granted. On
 *    Android, Chrome hands recognition to Google's speech service (the Google app / "Speech
 *    Recognition & Synthesis"), which needs ITS OWN microphone permission — Chrome's site
 *    permission being Allow does not cover it. This is the fits-the-facts cause for "permission
 *    enabled, still dead", stated as the likely cause, not a certainty.
 *  - blocked: the site's own permission is denied (or unknown) and the service said not-allowed.
 *  - silentMic: the mic opened but no sound ever arrived (muted, wrong input, mic held elsewhere).
 *  - noWords: sound arrived but the service returned no words (no-speech, or it gave up).
 *  - network / unsupported: the service itself is unreachable or does not run here.
 *  - ok: words arrived.
 */
export type RecognitionDiagnosis = 'ok' | 'serviceMic' | 'blocked' | 'silentMic' | 'noWords' | 'network' | 'unsupported' | 'aborted' | 'other'

export function diagnoseRecognition(trace: RecognitionTrace): RecognitionDiagnosis {
  if (trace.heardChars > 0) return 'ok'
  const error = trace.events.find(e => e.startsWith('error:'))?.slice('error:'.length) ?? ''
  const reached = (stage: string) => trace.events.includes(stage)
  if (error === 'aborted') return 'aborted'
  if (error === 'network') return 'network'
  if (recognitionServiceDeadEnd(error)) return 'unsupported'
  if (error === 'not-allowed') return trace.sitePermission === 'granted' ? 'serviceMic' : 'blocked'
  if (error === 'audio-capture') return trace.sitePermission === 'denied' ? 'blocked' : 'serviceMic'
  if (!reached('audiostart')) {
    if (trace.sitePermission === 'denied') return 'blocked'
    // no-speech is only reported after the service listened for a while, and a session that
    // lived for seconds had a mic: an engine that simply does not report its audio stages
    // (possible in WebKit) must not be read as a dead mic.
    if (error === 'no-speech' || trace.durationMs >= 3000) return 'noWords'
    // An error the table above does not name still beats a guess when the mic never opened.
    return error ? 'other' : 'serviceMic'
  }
  if (!reached('soundstart') && !reached('speechstart')) return 'silentMic'
  if (!error || error === 'no-speech') return 'noWords'
  return 'other'
}

/** One compact line of evidence for the user to read out or screenshot: "start→end · 140 ms · mic granted". */
export function formatRecognitionTrace(trace: RecognitionTrace): string {
  return `${trace.events.join('→') || 'no events'} · ${Math.round(trace.durationMs)} ms · site mic ${trace.sitePermission ?? 'unknown'}`
}

/** The site's mic permission, where the Permissions API knows it; never throws. */
export async function readMicPermission(nav: Navigator | undefined): Promise<RecognitionTrace['sitePermission']> {
  try {
    const status = await nav?.permissions?.query({ name: 'microphone' as PermissionName })
    const state = status?.state
    return state === 'granted' || state === 'denied' || state === 'prompt' ? state : 'unknown'
  } catch {
    return 'unknown'
  }
}

/** Which plain-language mic message a getUserMedia failure deserves. */
export type MicErrorKind = 'blocked' | 'noMic' | 'busy' | 'failed'

/**
 * getUserMedia rejects with DOMExceptions whose NAME is the diagnosis: a permission
 * denial is not a missing mic, and neither is a mic another app is holding. Mapping
 * every failure to "blocked" (the old behavior) sends users to the wrong fix.
 */
export function micErrorKind(error: unknown): MicErrorKind {
  const name = (error as { name?: unknown } | null | undefined)?.name
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'blocked'
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'noMic'
    case 'NotReadableError':
    case 'AbortError':
      return 'busy'
    default:
      return 'failed'
  }
}

/** Read a recorded Blob as a data URL (what the transcription upload consumes). */
export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onloadend = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error ?? new Error('reading the recording failed'))
    reader.readAsDataURL(blob)
  })
}
