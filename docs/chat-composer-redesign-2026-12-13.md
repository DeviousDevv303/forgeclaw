# Chat composer redesign — 2026-12-13

## Intent

The Forgeclaw mobile chat entry was visually cramped: the text area shared one short row with every action, the primary action had weak hierarchy, and the composer blended into the background artwork.

## Change

`src/App.tsx` now uses a text-first composer layout:

- The input opens at three visible lines with a 21 px-equivalent reading area and can grow before internal scrolling.
- Attach, tools, dictation, and send/stop remain available in a dedicated action row below the text.
- The existing handlers, loading state, stop behavior, dictation behavior, voice mode, and screen-text fallback remain unchanged.
- The input surface gets a stronger inner panel so text is easier to scan over the dark throne artwork.

## Verification

- Conflict-marker check: passed.
- ESLint: passed with two existing React Hook dependency warnings in `src/App.tsx` at lines 1560 and 1683.
- Tests: 3,724 passed, 14 skipped.
- Production build: passed with Vite. The existing large-chunk warning remains.

## Acceptance target

Verify the composer at 360 px, 390 px, and 430 px viewport widths. Confirm that the text remains the visual priority, the action row stays usable, the send/stop swap remains clear, and focus/contrast remain accessible.
