import { it, expect } from 'vitest'
import { defaultLayout, move, normalizeLayout, toggleEntry, visible } from './model'

it('round trips a hidden control moved to another column', () => {
  const custom = toggleEntry(move(defaultLayout, 'right', 'volume', 'left', 0), 'left', 'volume')
  const saved = normalizeLayout(JSON.parse(JSON.stringify(custom)))
  expect(saved).toEqual(custom)
  expect(visible(saved, 'left')).toEqual(['heart'])
  expect(visible(saved, 'right')).not.toContain('volume')
  expect(visible(defaultLayout, 'right')).toContain('volume')
})
it('restores missing controls once and keeps unrelated menu orders independent', () => {
  const layout = normalizeLayout({
    left: [null, { key: 'heart' }, { key: 'heart' }, { key: 'delete' }],
    song: [{ key: 'hide' }, { key: 'album' }],
  })
  expect(layout.left).toEqual(defaultLayout.left)
  expect(visible(layout, 'song').slice(0, 2)).toEqual(['hide', 'album'])
  expect(layout.playlist).toEqual(defaultLayout.playlist)
  expect(move(layout, 'blocks', 'pinned', 'personal', 0)).toBe(layout)
  expect(move(layout, 'left', 'heart', 'song', 1)).toBe(layout)
})
