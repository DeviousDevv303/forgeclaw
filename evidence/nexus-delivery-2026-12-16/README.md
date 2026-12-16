# Delivery guarantee — browser verification (2026-12-16)

Reload case of the 19:07Z turn: a reply left waiting on page-dispatched Nexus run `nexus-1797448034292-9hu2dv`, the run
finished and published to `nexus-results`, the owner opens ForgeClaw again. Built app (`vite preview`), Chromium,
deviceScaleFactor 2; every GitHub call is scripted by `verify-delivery.mjs`, nothing reaches the network.

| viewport | "Interrupted"/"Send it again" shown | answer rendered | Nexus re-dispatched | Qwen dispatched by page | continuation runs | record after render | horizontal overflow |
|---|---|---|---|---|---|---|---|
| 375×667 | no | yes | 0 | 0 | 1 | discharged (`[]`) | no |
| 412×915 | no | yes | 0 | 0 | 1 | discharged (`[]`) | no |

`*-1-picked-up.png`: on open, the reply is handed to the Query Runner (STOP BACKGROUND · 1 running). At 375×667 the reply
bubble itself is above the fold in that frame. `*-2-rendered.png`: the answer in the same reply. Raw results:
`delivery-verification.json`.

Run: `npm run build && npx vite preview --port 4173 &` then
`NEXUS_SHA=<seat sha256> OUT=<dir> node verify-delivery.mjs`.
