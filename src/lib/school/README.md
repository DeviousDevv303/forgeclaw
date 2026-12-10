# School content packs

Every `*.json` file in this folder (any subfolder) is a content pack for the School tab. The loader
(`packs.ts`) picks them up at build time through `import.meta.glob` — drop a file in, no code changes.

```json
{
  "id": "science-g4-weather",
  "subject": "science",
  "grade": 4,
  "title": "Weather (grade 4)",
  "questions": [
    { "id": "w01", "level": 2, "q": "What do we call frozen rain?", "options": ["hail", "fog", "dew"], "answer": "hail", "explain": "Optional one-liner shown after answering." }
  ]
}
```

- `subject`: `math` (generated, packs ignored), `social-studies`, `geography`, `science`, `technology`
  (`social studies`, `social_studies`, `tech` etc. are accepted).
- `grade`: `1` or `4` (or a list, `[1, 4]`; `"4th"` works too).
- `level`: 1 (easiest) up. The tab climbs through whatever levels exist, so more levels = more range.
  A kid's level cannot go above the highest level a subject has content for.
- `options`: 2-4 distinct strings. `answer`: the exact text of the right option (or its 0-based index). Options are shuffled when shown.
- Optional `visual` (a line of emoji shown big above the question) and `explain`.
- Anything invalid is skipped, and the count shows in the Progress view ("N content items skipped").
  Unique `id`s per pack; pack ids must be unique across files.
- Starter packs in `packs/starter-*.json` are Claude's; they can be replaced or extended freely.
