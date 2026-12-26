import { expect, it } from 'vitest'
import { collectRollbackSettings, restoreWebSettings } from './rollback'

function memory(entries: Record<string, string> = {}): Storage {
  const values = new Map(Object.entries(entries))
  return {
    get length() { return values.size },
    key: (index: number) => Array.from(values.keys())[index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
    removeItem: (key: string) => { values.delete(key) },
    clear: () => values.clear(),
  }
}

it('backs up current settings and per-track preferences, excluding sessions and transitional flags', () => {
  const storage = memory({
    'tempo.settings.v1': '{"lang":"en"}',
    'tempo.updatePreferences.v1': '{"notify":true}',
    'tempo.trackPlayback.v1:file:abc': '{"rate":0.8}',
    'tempo.pendingUpdate.v1': '1.6.3',
    'tempo.devPerformance.autoStart.v1': '1',
    'tempo.flow.set.v2.123': 'cache',
    session: 'session',
  })
  expect(collectRollbackSettings(storage, { lang: 'ru' })).toEqual({
    'tempo.settings.v1': '{"lang":"ru"}',
    'tempo.updatePreferences.v1': '{"notify":true}',
    'tempo.trackPlayback.v1:file:abc': '{"rate":0.8}',
  })
})

it('restores settings but keeps later queue and feedback edits and the pending installer notice', () => {
  const storage = memory({
    'tempo.settings.v1': '{}',
    'tempo.flow.feedback.v1': 'new',
    'tempo.flow.artistLikes.v1': 'new',
    'tempo.queue.snapshot.v1': 'new',
    'tempo.pendingUpdate.v1': '1.7.0',
  })
  restoreWebSettings(storage, {
    'tempo.settings.v1': '{"lang":"ru"}',
    'tempo.flow.feedback.v1': 'old',
    'tempo.flow.artistLikes.v1': 'old',
    'tempo.queue.snapshot.v1': 'old',
    'tempo.pendingUpdate.v1': '1.6.3',
    'tempo.volume': '0.5',
    unrelated: 'ignored',
  })
  expect(storage.getItem('tempo.settings.v1')).toBe('{"lang":"ru"}')
  expect(storage.getItem('tempo.flow.feedback.v1')).toBe('new')
  expect(storage.getItem('tempo.flow.artistLikes.v1')).toBe('new')
  expect(storage.getItem('tempo.queue.snapshot.v1')).toBe('new')
  expect(storage.getItem('tempo.pendingUpdate.v1')).toBe('1.7.0')
  expect(storage.getItem('tempo.volume')).toBe('0.5')
  expect(storage.getItem('unrelated')).toBeNull()
})

it('rolls back a partial WebView restore on a quota error and rejects invalid settings', () => {
  const storage = memory({ 'tempo.settings.v1': '{}' })
  const write = storage.setItem
  storage.setItem = (key, value) => {
    if (key === 'tempo.volume') throw new Error('full')
    write(key, value)
  }
  expect(() => restoreWebSettings(storage, { 'tempo.settings.v1': '[]' })).toThrow()
  expect(() => restoreWebSettings(storage, {
    'tempo.settings.v1': '{"lang":"ru"}', 'tempo.repeat': 'one', 'tempo.volume': '1',
  })).toThrow('full')
  expect(storage.getItem('tempo.settings.v1')).toBe('{}')
  expect(storage.getItem('tempo.repeat')).toBeNull()
})
