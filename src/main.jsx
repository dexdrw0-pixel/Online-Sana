import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import './i18n'
import App from './App.jsx'
import { hydrateLicense, isLicenseHydrated } from './lib/license'

async function start() {
  // In Electron the license cache is encrypted at rest and decrypted by the
  // main process; hydrate it before mounting so the synchronous route guards
  // (App.jsx / RequireValidLicense) see the real state.
  //
  // The read can fail transiently (file briefly locked by a scanner, encryption
  // API not ready yet). Retry a few times before letting the guards conclude
  // that this device has no license — otherwise a licensed clinic would be
  // shown the activation screen for no reason.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await hydrateLicense({ force: attempt > 0 })
    } catch {
      // ignore — treated as a failed attempt below
    }
    if (isLicenseHydrated()) break
    if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 150))
  }

  createRoot(document.getElementById('root')).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
}

start()
