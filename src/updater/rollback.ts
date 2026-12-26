import { invoke, isTauri } from '@tauri-apps/api/core'

// Keep the WebView's sessions, developer flags, caches and one-shot update
// markers out of the backup. Only these keys can be written on return.
const settingsKey = 'tempo.settings.v1'
const preferences = new Set([
  settingsKey, 'tempo.updatePreferences.v1', 'tempo.volume', 'tempo.playbackRate', 'tempo.preservePitch', 'tempo.repeat', 'tempo.shuffle',
  'tempo.library.layout', 'tempo.library.sort', 'tempo.sidebar.collapsed', 'tempo.sidebar.width',
  'tempo.hiddenSections.v1', 'tempo.lyrics-pane-width.v1', 'tempo.mixPresentation.v1',
])
const activity = new Set([
  'tempo.flow.feedback.v1', 'tempo.flow.artistLikes.v1', 'tempo.skippedVersions.v1',
  'tempo.year-recap.invited-season.v1', 'tempo.queue.snapshot.v1',
])
const preference = (key: string) => preferences.has(key) || key.startsWith('tempo.trackPlayback.v1:')
  || key.startsWith('tempo.lyrics-speed.v1:')

export interface RestoredSettings {
  sourceVersion: string
  databaseRecovered: boolean
  preferences: Record<string, string>
}

export function collectRollbackSettings(storage: Storage, current: object): Record<string, string> {
  const values: Record<string, string> = { [settingsKey]: JSON.stringify(current) }
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index)
    if (!key || key === settingsKey || (!preference(key) && !activity.has(key))) continue
    const value = storage.getItem(key)
    if (value !== null) values[key] = value
  }
  return values
}

export function restoreWebSettings(storage: Storage, values: Record<string, string>) {
  const settings: unknown = JSON.parse(values[settingsKey])
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('Invalid settings backup')
  const before = new Map<string, string | null>()
  try {
    for (const [key, value] of Object.entries(values)) {
      if (typeof value !== 'string' || (!preference(key) && !activity.has(key))) continue
      const previous = storage.getItem(key)
      // Queue, Flow feedback and update choices can change in an older build.
      if ((previous !== null && activity.has(key)) || previous === value) continue
      before.set(key, previous)
      storage.setItem(key, value)
    }
  } catch (error) {
    for (const [key, previous] of Array.from(before).reverse()) {
      if (previous === null) storage.removeItem(key)
      else storage.setItem(key, previous)
    }
    throw error
  }
}

export async function restoreRollbackProfile(): Promise<RestoredSettings | null> {
  if (!isTauri()) return null
  const snapshot = await invoke<RestoredSettings | null>('updater_restore_settings')
  if (!snapshot) return null
  restoreWebSettings(window.localStorage, snapshot.preferences)
  // Never consume a backup on a failed or partial write. Replay is idempotent.
  await invoke('updater_finish_restore')
  return snapshot
}
