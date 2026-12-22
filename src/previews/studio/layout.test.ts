import { describe, expect, it } from 'vitest'
import { defaults, move, toggleEntry, visible } from './layout'
import { spectrumValue } from './Spectrum'

describe('preview layout', () => {
  it('moves a control between groups, hides and restores it in place', () => {
    const next = move(defaults, 'left', 'heart', 'right', 0)
    expect(visible(next, 'left')).not.toContain('heart')
    expect(visible(next, 'right')[0]).toBe('heart')
    const hidden = toggleEntry(next, 'right', 'heart')
    expect(visible(hidden, 'right')).not.toContain('heart')
    expect(toggleEntry(hidden, 'right', 'heart')).toEqual(next)
    expect(visible(defaults, 'left')).toEqual(['heart'])
  })
  it('moves sidebar blocks separately from their individual controls', () => {
    const next = move(defaults, 'blocks', 'pinned', 'blocks', 0)
    expect(visible(next, 'blocks')).toEqual(['pinned', 'navigation', 'personal'])
    const changed = move(next, 'navigation', 'library', 'personal', 1)
    expect(visible(changed, 'personal')[1]).toBe('library')
    expect(visible(changed, 'navigation')).not.toContain('library')
    expect(move(changed, 'blocks', 'pinned', 'transport', 0)).toBe(changed)
  })
  it('isolates context menus from each other', () => {
    const next = move(defaults, 'song', 'edit', 'song', 0)
    expect(visible(next, 'song')[0]).toBe('edit')
    expect(next.playlist).toBe(defaults.playlist)
    expect(move(next, 'song', 'edit', 'playlist', 0)).toBe(next)
    expect(toggleEntry(next, 'artist', 'star').album).toBe(defaults.album)
  })
})

it('keeps both ends of the demo spectrum active and bounded', () => {
  for (const frequency of [0, 0.5, 1]) {
    const levels = Array.from({ length: 120 }, (_, i) => spectrumValue(frequency, i / 30))
    expect(Math.max(...levels)).toBeLessThanOrEqual(1)
    expect(Math.min(...levels)).toBeGreaterThan(0)
    expect(Math.max(...levels) - Math.min(...levels)).toBeGreaterThan(0.25)
  }
})
