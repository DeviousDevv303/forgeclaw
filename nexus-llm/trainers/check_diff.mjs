// Batch checkUnifiedDiff for the trainer offices. Imports the repository's OWN instrument
// (src/lib/unifiedDiffCheck.ts, dependency-free) under node's type stripping — never reimplemented.
// Usage: node check_diff.mjs <path to unifiedDiffCheck.ts> <patches.json {id: patch}>
// Prints one JSON line {id: null | reason}.
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const [instrument, file] = process.argv.slice(2)
const { checkUnifiedDiff } = await import(pathToFileURL(instrument).href)
const patches = JSON.parse(readFileSync(file, 'utf8'))
const out = {}
for (const [id, patch] of Object.entries(patches)) out[id] = checkUnifiedDiff(patch)
console.log(JSON.stringify(out))
