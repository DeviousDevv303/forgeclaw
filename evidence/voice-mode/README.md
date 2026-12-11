# Voice mode evidence (2026-12-11)

Production build (`npm run build` + `vite preview`), headless Chromium, with the browser's speech
recognition replaced by a scripted fake and the local model route answering a fixed reply. These show the UI
states. They do **not** show real recognition on a real phone. That still has to be tested on the owner's
Android (Moto, Chrome) and an iPhone SE.

| File | State |
|---|---|
| `1-listening-*.png` | 🗣 on, mic open, live transcript in the composer |
| `2-speaking-*.png` | sent with no SEND tap; the reply is read aloud (its ▶ shows pause); mic closed |
| `3-android-diagnosis-*.png` | the session started and ended without opening the mic, site permission granted: voice mode turns off and names the likely cause (the Google app's own mic permission), with the trace |

Layout check (composer text box width, px): 375 → 85, 412 → 106, 320 → 30. These match the widths before
this change, because the toggle sits under the composer, not in it. Page width equals viewport width at all three sizes (no horizontal overflow).
