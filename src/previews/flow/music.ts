import { byPlays, tracks, type Song } from '../collection/catalog'

export type Mix = { title: string; subtitle: string; tint: string; songs: Song[] }

const unique = tracks.filter((track, i) => tracks.findIndex(other => other.image === track.image) === i)
const ordered = (...ids: number[]) => ids.map(id => tracks.find(song => song.id === id)!)
const hourly = ordered(471, 8219, 222, 89, 85, 251, 5553, 1042, 8362, 8762, 93, 6846, 444, 175, 8305, 407)
export const mixes: Mix[] = [
  { title: 'Мой поток', subtitle: 'Музыка этого часа', tint: '#b7acff', songs: hourly },
  { title: 'На повторе', subtitle: 'То, что вы слушаете чаще всего', tint: '#ffac8c', songs: [...unique].sort(byPlays).slice(0, 15) },
  { title: 'CUPSIZE', subtitle: 'Микс исполнителя', tint: '#ffaac8', songs: unique.filter(song => song.artist === 'CUPSIZE') },
  { title: 'Новое для вас', subtitle: 'Недавно добавленные треки', tint: '#8ceedf', songs: [...unique].sort((a, b) => b.added - a.added).slice(0, 14) },
  { title: 'Без пропусков', subtitle: 'Из вашей медиатеки', tint: '#ffd595', songs: ordered(85, 8362, 444, 175, 471, 8305, 428, 369, 8762, 8219, 5553, 251) },
]
export const picks = ordered(8762, 175, 1042, 8362, 251, 93, 5554, 8305, 6846, 444, 588, 467, 428, 8219)
export const rock = ordered(85, 222, 471, 89, 8305, 407, 255, 428, 8762, 8362, 93)
export const recent = ordered(6846, 8219, 444, 89, 588, 5553, 407, 222, 93, 175, 471, 85, 5554)
export const added = [...unique].sort((a, b) => b.added - a.added)
export const favorites = ordered(85, 471, 222, 8219, 251, 89, 93, 407, 8362, 1042)

export function time(seconds: number) {
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
}

export function wrapped(value: number, length: number) {
  return ((value % length) + length) % length
}

// The art crosses the centre in either direction, including the last → first transition.
export function arcSlots(songs: Song[], cursor: number) {
  const edge = Math.min(5, Math.floor((songs.length - 1) / 2))
  return Array.from({ length: edge * 2 + 1 }, (_, slot) => {
    const offset = slot - edge
    return { offset, song: songs[wrapped(cursor + offset, songs.length)] }
  })
}
