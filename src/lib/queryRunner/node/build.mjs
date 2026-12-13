// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Bundles the Query Runner (main.ts and the app modules it imports) into one Node ESM file for
// .github/workflows/query-runner.yml. Usage: node src/lib/queryRunner/node/build.mjs <outfile>
import { build } from 'esbuild'

const relay = (process.env.VITE_PUBLIC_RELAY_URL || '').trim()
await build({
  entryPoints: [new URL('./main.ts', import.meta.url).pathname],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outfile: process.argv[2] || 'query-runner.mjs',
  // The app's modules read Vite's import.meta.env; the runner gets the same public values the Pages build gets.
  define: { 'import.meta.env': JSON.stringify({ VITE_PUBLIC_RELAY_URL: relay, MODE: 'production', PROD: true, DEV: false, BASE_URL: '/' }) },
  banner: { js: "import { createRequire } from 'module'; const require = createRequire(import.meta.url);" },
  logLevel: 'warning',
})
