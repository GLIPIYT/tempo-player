import { describe, expect, it } from 'vitest'
import type { ScTrack } from '../../types/models'
import { findOriginalCandidate, originalQuery } from './recapOriginals'

const cover = { source: 'soundcloud', externalId: '4', artistName: 'Кавер-бэнд' } as const
const track = (id: string, artist: string, title = 'Тёмный город'): ScTrack => ({
  id, artist, title, durationMs: 180_000, artworkUrl: null, artistAvatarUrl: null, permalinkUrl: null,
  streamable: true, hasProgressive: true, hasHls: false,
})

describe('recap originals', () => {
  it('extracts an explicit original or strips the cover credit', () => {
    expect(originalQuery('Моя версия (кавер на Артист — Тёмный город)')).toBe('Артист — Тёмный город')
    expect(originalQuery('Тёмный город [cover by Me]')).toBe('Тёмный город')
  })

  it('prefers the requested artist and ignores the cover itself and other versions', () => {
    const original = track('1', 'Мой артист')
    expect(findOriginalCandidate(cover, 'Мой артист — Темный город', [
      track('4', 'Мой артист'), track('2', 'Другая группа'), track('3', 'Мой артист', 'Тёмный город (remix)'), original,
    ])).toBe(original)
  })

  it('leaves ambiguous titles without a suggestion', () => {
    expect(findOriginalCandidate(cover, 'Тёмный город', [track('1', 'Первый'), track('2', 'Второй')])).toBeUndefined()
  })
})
