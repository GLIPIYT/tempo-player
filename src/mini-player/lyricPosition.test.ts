import { describe, expect, it } from 'vitest'
import { lyricBounds } from './lyricPosition'

const area = { position: { x: -1920, y: 30 }, size: { width: 1920, height: 1080 } }
describe('desktop lyric placement', () => {
  it('anchors to the work area, accounting for negative coordinates and scaling', () => {
    for (const size of [14, 23, 36]) {
      const top = lyricBounds(area, 1.5, 0, size, 116)
      expect(top).toMatchObject({ x: -1274, y: 20 })
      expect(top.height).toBeGreaterThanOrEqual(2 * 1.4 * size + 24)
      const bottom = lyricBounds(area, 1.5, 8, size, 116)
      expect(bottom.y + bottom.height).toBe(740)
      expect(bottom.x + bottom.width).toBe(-6)
      const middle = lyricBounds(area, 1.5, 4, size, 116)
      expect(Math.abs(middle.y + middle.height / 2 - 380)).toBeLessThanOrEqual(0.5)
    }
  })
  it('only moves the center top label below the visible shape', () => {
    for (let i = 0; i < 9; i++) {
      const hidden = lyricBounds(area, 1, i, 23, 0)
      for (const height of [20, 116]) {
        expect(lyricBounds(area, 1, i, 23, height)).toEqual({ ...hidden, y: hidden.y + (i === 1 ? height : 0) })
      }
    }
  })
})
