import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { toast } from './components/common/Toast'
import { resolveLang } from './i18n'
import { ru } from './i18n/ru'
import { loadSettings } from './state/settings'
import { applyTheme } from './theme/engine'
import './styles/global.css'

const initial = loadSettings()
applyTheme(initial.theme)

export function showRecoveryNotice(failed: boolean, recoveredDatabase: boolean) {
  const label = failed ? 'Could not restore settings. Tempo will retry at the next launch.'
    : recoveredDatabase ? 'Library and settings restored from the rollback backup.'
      : 'Settings restored. Your library changes are still here.'
  toast.show(resolveLang(initial.lang) === 'ru' ? ru[label] ?? label : label, failed ? 'error' : 'success', 6000)
}

function renderApp(): void {
  ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  )
}

if (import.meta.env.DEV) {
  let captureOnLaunch = false
  try {
    captureOnLaunch = window.localStorage.getItem('tempo.devPerformance.autoStart.v1') === '1'
  } catch {
    /* local storage is optional */
  }

  if (captureOnLaunch) {
    void import('./dev-performance/DevPerformancePanel')
      .then(({ mountDevPerformancePanel, startDevPerformanceCapture }) => {
        mountDevPerformancePanel()
        startDevPerformanceCapture()
        renderApp()
      })
      .catch(() => renderApp())
  } else {
    renderApp()
    void import('./dev-performance/DevPerformancePanel')
      .then(({ mountDevPerformancePanel }) => mountDevPerformancePanel())
      .catch(() => {})
  }
} else {
  renderApp()
}
