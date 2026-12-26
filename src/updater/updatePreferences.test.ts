import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readUpdatePreferences, writeUpdatePreferences } from './updatePreferences'

const values = new Map<string, string>()

beforeEach(() => {
  values.clear()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  })
})
afterEach(() => vi.unstubAllGlobals())

describe('update preferences', () => {
  it('defaults both independent options to false and persists them', () => {
    expect(readUpdatePreferences()).toEqual({ notify: false, hide: false })
    writeUpdatePreferences({ notify: true, hide: false })
    expect(values.get('tempo.updatePreferences.v1')).toBe('{"notify":true,"hide":false}')
    expect(readUpdatePreferences()).toEqual({ notify: true, hide: false })
  })

  it('returns defaults for malformed data or inaccessible storage', () => {
    values.set('tempo.updatePreferences.v1', '{')
    expect(readUpdatePreferences()).toEqual({ notify: false, hide: false })
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') } })
    expect(readUpdatePreferences()).toEqual({ notify: false, hide: false })
    expect(() => writeUpdatePreferences({ notify: true, hide: true })).not.toThrow()
  })
})
