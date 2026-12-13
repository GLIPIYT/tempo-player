import showcase from '../../../docs/design/changelog-1.5.0/user-showcase.json'
import library from '../../../docs/design/library-redesign/sample-data.json'
import { normalizeSearchText } from '../../utils/searchText'

export type Song = {
  id: number
  title: string
  artist: string
  album: string
  image: string
  source: string
  plays: number
  duration: number
  added: number
}

export type Artist = {
  name: string
  image: string
  plays: number
  songs: Song[]
}

const samples = '/docs/design/library-redesign/assets/'
const artists = new Map(showcase.artists.map(artist => [artist.name, artist]))
const latest = Math.max(...showcase.tracks.map(track => track.addedAt))

// Keep previews independent of the desktop database, user folders and playback.
export const tracks: Song[] = showcase.tracks.map(track => ({
  id: track.id,
  title: track.title.replace(/^(CUPSIZE|тёмный принц) - /i, '').replace(/ t\.me\/.+$/, ''),
  artist: track.artistName === 'https' ? 'тёмный принц' : track.artistName,
  album: track.albumTitle ?? '',
  image: track.coverPath,
  source: track.source,
  plays: track.playCount,
  duration: Math.floor(track.durationSec),
  added: track.addedAt,
}))

// Extra examples for the gallery. Use the same public artwork as the earlier
// concepts, with illustrative play counts and durations for the demo controls.
const extra: [string, string, string, number][] = [
  ['Валентин Стрыкало', 'Наше лето', artists.get('Валентин Стрыкало')!.imagePath, 54],
  ['Егор Воронеж', 'Ringtones', samples + 'cover-3.jpg', 31],
  ['Hhnglee', 'Everybody can gaze love, again', samples + 'cover-4.jpg', 20],
  ['nyan.mp3', 'рисунки', samples + 'cover-8.png', 9],
  ['deceit', 'zatru', samples + 'cover-9.jpg', 6],
  ['КОРЗА/volhey', 'Мозги размазаны', showcase.albums.find(album => album.artistName === 'КОРЗА/volhey')!.coverPath, 5],
  ['yukkayo', 'выключи', artists.get('yukkayo')!.imagePath, 41],
  ['DJ ZUP RAlii', 'Модель (Model)', samples + 'cover-5.png', 7],
]
extra.forEach(([artist, title, image, plays], i) => tracks.push({
  id: -1 - i, title, artist, image, source: i % 2 ? 'local' : 'youtube',
  album: library.albums.find(album => album.title === title)?.title ?? '',
  plays, duration: 123 + (i * 43) % 121, added: latest - (6 + i * 5) * 86400,
}))

export const byPlays = (a: Song, b: Song) => b.plays - a.plays
export const byName = (a: Artist, b: Artist) => a.name.localeCompare(b.name, 'ru', { sensitivity: 'base' })
export const isRecent = (song: Song) => latest - song.added < 30 * 86400
export const findText = (text: string, query: string) => normalizeSearchText(text).includes(normalizeSearchText(query.trim()))

const grouped = new Map<string, Song[]>()
for (const song of tracks) {
  const songs = grouped.get(song.artist) ?? []
  songs.push(song)
  grouped.set(song.artist, songs)
}
export const catalog: Artist[] = Array.from(grouped, ([name, songs]) => {
  const artist = artists.get(name)
  songs.sort(byPlays)
  return {
    name, songs,
    image: artist?.imagePath ?? songs[0].image,
    plays: Math.max(artist?.plays ?? 0, songs.reduce((sum, song) => sum + song.plays, 0)),
  }
}).sort((a, b) => b.plays - a.plays)
export const top = catalog.slice(0, 9)
export function randomCovers(random = Math.random) {
  const shuffled = [...tracks]
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]
  }
  return [...new Map(shuffled.map(song => [song.image, song])).values()].slice(0, 48)
}

const rules = new Intl.PluralRules('ru')
export function count(value: number, unit: 'tracks' | 'plays' | 'artists' = 'tracks') {
  const forms = {
    tracks: ['трек', 'трека', 'треков'],
    plays: ['прослушивание', 'прослушивания', 'прослушиваний'],
    artists: ['исполнитель', 'исполнителя', 'исполнителей'],
  }[unit]
  const category = rules.select(value)
  return value.toLocaleString('ru') + ' ' + forms[category === 'one' ? 0 : category === 'few' ? 1 : 2]
}

export function lengthOf(songs: Song[]) {
  const minutes = Math.round(songs.reduce((sum, song) => sum + song.duration, 0) / 60)
  return (minutes >= 60 ? Math.floor(minutes / 60) + ' ч ' : '') + minutes % 60 + ' мин'
}
