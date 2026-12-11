// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { applyPlatform } from './lib/platform'
import { restoreCredentials } from './lib/credentialVault'

// Stamp <html data-platform="ios|android|other"> before first render; CSS scopes on it.
applyPlatform()

console.log('[ForgeClaw BOOT] main.tsx reached')

const rootElement = document.getElementById('root')
if (!rootElement) {
  console.error('[ForgeClaw BOOT FAIL] #root element not found')
  document.body.innerHTML =
    '<pre style="color:#34d399;background:#050505;padding:16px;font-family:monospace">ForgeClaw boot failed: #root not found</pre>'
} else {
  // Owner directive 2026-12-11: set the token once, never again. A credential localStorage lost is put back from
  // this browser's backup copy BEFORE the app's first read (bounded wait; renders regardless). credentialVault.ts.
  void restoreCredentials().then(restored => {
    if (restored.length) console.info('[ForgeClaw BOOT] restored from backup:', restored.join(', '))
  }).finally(mount)
}

function mount() {
  if (!rootElement) return
  try {
    createRoot(rootElement).render(
      <StrictMode>
        <App />
      </StrictMode>,
    )
    console.log('[ForgeClaw BOOT] React mounted successfully')
  } catch (e) {
    console.error('[ForgeClaw BOOT FAIL]', e)
    document.body.innerHTML =
      '<pre style="color:#34d399;background:#050505;padding:16px;font-family:monospace">ForgeClaw boot failed. Check console for error.</pre>'
  }
}
