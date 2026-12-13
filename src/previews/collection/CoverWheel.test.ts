import { describe, expect, it } from 'vitest'
import { randomCovers, tracks } from './catalog'
import { cruise, glide, maxSlots, WheelGrab, wheelIndex, wheelLayout, wheelPose } from '../../components/library/wheelMotion'

describe('library cover wheel', () => {
  it('shuffles the preview without reordering the library or duplicating artwork', () => {
    const ids = tracks.map(song => song.id)
    const covers = randomCovers(() => .1)
    expect(covers).not.toEqual(randomCovers(() => .9))
    expect(new Set(covers.map(song => song.image)).size).toBe(covers.length)
    expect(tracks.map(song => song.id)).toEqual(ids)
  })

  it.each([1, 2, 3, 4, 5, 6, 7, 8])('keeps unique slots for a pool of %i', pool => {
    for (let step = -2 * pool; step < 2 * pool; step++) {
      for (let slot = 0; slot < pool; slot++) {
        expect(wheelIndex(slot, step, pool)).toBe(slot)
      }
    }
  })

  it('only replaces the offscreen sleeve when spinning in either direction', () => {
    const pool = 47
    const frame = (step: number) => Array.from({ length: maxSlots }, (_, slot) => wheelIndex(slot, step, pool))
    for (let step = -pool * 2; step < pool * 2; step++) {
      const current = frame(step)
      const next = frame(step + 1)
      expect(new Set(current).size).toBe(maxSlots)
      expect(current.filter((song, slot) => song !== next[slot])).toEqual([(step % pool + pool) % pool])
      expect(next.filter((song, slot) => song !== current[slot])).toEqual([((step + maxSlots) % pool + pool) % pool])
    }
  })

  it.each([[340, 140], [300, 330], [650, 310], [1100, 360]])('wraps below the edge at %i × %i', (width, height) => {
    for (let size = 2; size <= maxSlots; size++) {
      const layout = wheelLayout(width, height, size)
      for (const direction of [-1, 1]) {
        const pose = wheelPose(layout, direction * size / 2)
        expect(pose.visible).toBe(false)
        expect(pose.y - layout.side / Math.SQRT2).toBeGreaterThan(height)
      }
    }
  })

  it('keeps consecutive hit areas along the middle of the fan throughout a full step', () => {
    const width = 620
    const layout = wheelLayout(width, 310, maxSlots)
    for (let phase = 0; phase <= 1; phase += .1) {
      const poses = Array.from({ length: maxSlots }, (_, layer) => wheelPose(layout, layer - 3 - phase))
      const hits = new Set<number>()
      for (let x = -width / 2; x < width / 2; x++) {
        // Test the buttons in their fixed stacking order, ignoring the raised artwork.
        for (let i = poses.length - 1; i >= 0; i--) {
          const { x: cx, y, angle } = poses[i]
          const a = angle * Math.PI / 180
          const dx = x - cx
          const dy = layout.height / 2 - y
          if (Math.abs(dx * Math.cos(a) + dy * Math.sin(a)) > layout.side / 2 ||
              Math.abs(-dx * Math.sin(a) + dy * Math.cos(a)) > layout.side / 2) continue
          hits.add(i)
          break
        }
      }
      expect(hits.size).toBeGreaterThanOrEqual(5)
      expect([...hits]).toEqual(Array.from({ length: hits.size }, (_, i) => Math.min(...hits) + i))
    }
  })
})

describe('cover gestures', () => {
  it('accepts a short click with slight jitter and ignores a hold', () => {
    const grab = new WheelGrab(1, 320, 100, 80)
    expect(grab.move(323, 135)).toBe(0)
    expect(grab.release(160).click).toBe(true)
    expect(grab.release(500)).toEqual({ click: false, speed: 0 })
  })

  it('does not play a song after a vertical drag away from the button', () => {
    const grab = new WheelGrab(1, 200, 0, 80, 120)
    expect(grab.move(200, 50, 165)).toBe(0)
    expect(grab.release(60).click).toBe(false)
  })

  it('drags one cover per pitch, reverses direction, and stops when held', () => {
    const grab = new WheelGrab(1, 200, 0, 80)
    expect(grab.move(120, 80)).toBe(1)
    expect(grab.release(85).speed).toBeGreaterThan(cruise)
    expect(grab.move(280, 160)).toBe(-2)
    expect(grab.release(165).speed).toBeLessThan(0)
    expect(grab.release(290)).toEqual({ click: false, speed: 0 })
  })

  it('coasts independent of frame rate then resumes automatic motion', () => {
    for (const velocity of [12, -12, 0, cruise]) {
      const first = glide(velocity, .1)
      const second = glide(first.speed, .2)
      expect(first.distance + second.distance).toBeCloseTo(glide(velocity, .3).distance)
      expect(glide(velocity, 5).speed).toBeCloseTo(cruise, 3)
    }
  })
})
