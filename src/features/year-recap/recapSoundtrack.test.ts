import { describe, expect, it } from 'vitest'
import type { RecapStoryData, RecapTrack } from './YearRecapExperience'
import { planRecapSoundtrack } from './recapSoundtrack'

function track(id: string, title: string, artist: string): RecapTrack {
  return {
    title, artist, cover: null, plays: 20,
    audio: {
      source: 'soundcloud', sourceId: id, dbId: null, title, artists: [artist], playable: true,
      album: null, durationSec: 160, coverPath: null, localPath: null, externalUrl: null, gainDb: null,
    },
  }
}

const story = (overrides: Partial<RecapStoryData>): RecapStoryData => ({
  seconds: 1000, plays: 800, uniqueTracks: 12, uniqueArtists: 4, months: [], genres: [], tracks: [], artists: [],
  ...overrides,
})

describe('year recap soundtrack', () => {
  it('reserves the replay song and distributes other choices without repetition', () => {
    const repeat = track('1', 'Всё опять', 'Группа')
    const copy = track('2', 'Все опять', 'Группа')
    const genreAlt = track('3', 'Шум', 'Ансамбль')
    const artistFirst = track('4', 'Осень', 'Группа')
    const artistSecond = track('5', 'Зима', 'Группа')
    const monthAlt = track('6', 'Весна', 'Оркестр')
    const last = track('7', 'Лето', 'Дуэт')
    const soundtrack = planRecapSoundtrack(story({
      tracks: [repeat, copy, genreAlt, artistFirst, artistSecond, monthAlt, last],
      replayTrack: repeat,
      firstPlay: { track: copy, playedAt: 1, previousAt: null },
      genreTrack: repeat,
      genreTracks: [repeat, genreAlt],
      artists: [{ name: 'Группа', cover: null, plays: 44 }],
      artistTracks: [repeat, artistFirst, artistSecond],
      months: [{ seconds: 20 }, { seconds: 10 }],
      monthTracks: [artistSecond, monthAlt],
    }))
    expect(soundtrack.replay).toBe(repeat.audio)
    expect(soundtrack.first).toBeUndefined()
    expect(soundtrack.genre).toBe(genreAlt.audio)
    expect(soundtrack.artist).toBe(artistFirst.audio)
    expect(soundtrack['artist-tracks']).toBe(artistSecond.audio)
    expect(soundtrack.timeline).toBe(monthAlt.audio)
    expect(soundtrack.finale).toBe(last.audio)
  })

  it('moves an earlier flexible choice if it is the only one available in another chapter', () => {
    const main = track('1', 'Повтор', 'Другие')
    const song = track('2', 'На бис', 'Группа')
    const alternative = track('3', 'Сторона Б', 'Группа')
    const soundtrack = planRecapSoundtrack(story({
      tracks: [main, song, alternative],
      artists: [{ name: 'Группа', cover: null, plays: 15 }],
      artistTracks: [song],
    }))
    expect(soundtrack.replay).toBe(main.audio)
    expect(soundtrack['artist-tracks']).toBe(song.audio)
    expect(soundtrack.artist).toBe(alternative.audio)
  })
})
