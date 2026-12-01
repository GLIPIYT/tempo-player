import { describe, expect, it } from 'vitest'
import { claimAutomaticRecapInvite, getRecapSeason } from './season'

describe('year recap season', () => {
  it('covers December 1 through January 14 and assigns the recap year', () => {
    expect(getRecapSeason(new Date(2026, 11, 1))).toEqual({ seasonId: '2026', recapYear: 2026 })
    expect(getRecapSeason(new Date(2026, 11, 31))?.recapYear).toBe(2026)
    expect(getRecapSeason(new Date(2027, 0, 1))).toEqual({ seasonId: '2026', recapYear: 2026 })
    expect(getRecapSeason(new Date(2027, 0, 14))?.recapYear).toBe(2026)
    expect(getRecapSeason(new Date(2027, 0, 15))).toBeNull()
    expect(getRecapSeason(new Date(2026, 10, 30))).toBeNull()
  })

  it('claims a season only once', () => {
    const values = new Map<string, string>()
    const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value) } }
    expect(claimAutomaticRecapInvite('2026', storage)).toBe(true)
    expect(claimAutomaticRecapInvite('2026', storage)).toBe(false)
    expect(claimAutomaticRecapInvite('2027', storage)).toBe(true)
  })
})
