import { describe, expect, it } from 'vitest'
import { covers } from './catalog'
import { wheelIndex } from '../../components/library/CoverWheel'

describe('library cover wheel', () => {
  it('keeps the first five covers and removes duplicate artwork from the pool', () => {
    expect(covers.slice(0, 5).map(song => song.id)).toEqual([8219, 1042, 85, 222, 471])
    expect(new Set(covers.map(song => song.image)).size).toBe(covers.length)
  })

  it.each([1, 2, 3, 4, 5, 6])('keeps every cover in its own slot for a pool of %i', pool => {
    for (let step = 0; step < 2 * pool; step++) {
      for (let slot = 0; slot < pool; slot++) {
        expect(wheelIndex(slot, step, pool)).toBe(slot)
      }
    }
  })

  it('changes only the invisible slot and cycles through every song in order', () => {
    const pool = covers.length
    const frame = (step: number) => Array.from({ length: 6 }, (_, slot) => wheelIndex(slot, step, pool))
    for (let step = 0; step < 6 * pool; step++) {
      const current = frame(step)
      const next = frame(step + 1)
      expect(new Set(current).size).toBe(6)
      expect(current[(step + 2) % 6]).toBe((step + 2) % pool)
      expect(current.filter((song, slot) => song !== next[slot])).toEqual([step % pool])
    }
    expect(frame(6 * pool)).toEqual(frame(0))
  })
})
