export interface UpdatePreferences {
  notify: boolean
  hide: boolean
}

const KEY = 'tempo.updatePreferences.v1'
const DEFAULTS: UpdatePreferences = { notify: false, hide: false }

export function readUpdatePreferences(): UpdatePreferences {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return { ...DEFAULTS }
    const value: unknown = JSON.parse(raw)
    if (!value || typeof value !== 'object') return { ...DEFAULTS }
    const record = value as Record<string, unknown>
    return { notify: record.notify === true, hide: record.hide === true }
  } catch {
    return { ...DEFAULTS }
  }
}

export function writeUpdatePreferences(value: UpdatePreferences): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ notify: value.notify === true, hide: value.hide === true }))
  } catch {
    // Storage can be unavailable in restricted webviews.
  }
}
