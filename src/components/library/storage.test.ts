import { describe, expect, it } from 'vitest'
import { libraryStorage } from './storage'

describe('libraryStorage', () => {
  it('counts source usage against the SoundCloud limit plus other sources', () => {
    expect(libraryStorage({ soundcloud: 4_860, local: 200, youtube: 150, limit: 8_000 }))
      .toEqual({ used: 5_210, capacity: 8_350, remaining: 3_140, percent: 62, scale: 8_350 })
  })

  it('returns null capacity metrics for an unlimited player', () => {
    expect(libraryStorage({ soundcloud: 8_000, local: 200, youtube: 150, limit: 0 }))
      .toEqual({ used: 8_350, capacity: null, remaining: null, percent: null, scale: 8_350 })
  })

  it('handles empty usage and capacity', () => {
    expect(libraryStorage({ soundcloud: 0, local: 0, youtube: 0, limit: 0 }))
      .toEqual({ used: 0, capacity: null, remaining: null, percent: null, scale: 1 })
  })

  it('clamps remaining and percentage when usage exceeds capacity', () => {
    expect(libraryStorage({ soundcloud: 1_200, local: 200, youtube: 100, limit: 1_000 }))
      .toEqual({ used: 1_500, capacity: 1_300, remaining: 0, percent: 100, scale: 1_500 })
  })
})
