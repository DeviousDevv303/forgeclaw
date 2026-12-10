// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { applyPlatform } from './lib/platform'

// Stamp <html data-platform="ios|android|other"> before first render; CSS scopes on it.
applyPlatform()

console.log('[ForgeClaw BOOT] main.tsx reached')

const rootElement = document.getElementById('root')
if (!rootElement) {
  console.error('[ForgeClaw BOOT FAIL] #root element not found')
  document.body.innerHTML =
    '<pre style="color:#34d399;background:#050505;padding:16px;font-family:monospace">ForgeClaw boot failed: #root not found</pre>'
} else {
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
