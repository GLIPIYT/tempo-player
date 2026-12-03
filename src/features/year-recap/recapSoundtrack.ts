import type { UnifiedTrack } from '../../types/models'
import { normalizeSearchText } from '../../utils/searchText'
import { findGenreScene, normalizeSceneGenre, openScene, strongestGenre } from './genreScenes'
import type { RecapStoryData, RecapTrack } from './YearRecapExperience'

export type RecapChapter = 'genre' | 'replay' | 'artist' | 'artist-tracks' | 'timeline' | 'first'
  | 'return' | 'more-returns' | 'covers' | 'finale'

const storyAnchors: RecapChapter[] = ['replay', 'first', 'return']
const flexibleChapters: RecapChapter[] = ['more-returns', 'covers', 'artist', 'artist-tracks', 'timeline', 'genre', 'finale']

type Choice = { audio: UnifiedTrack; key: string }

function songKey(track: UnifiedTrack): string {
  const normalize = (value: string) => normalizeSearchText(value).trim().replace(/\s+/g, ' ')
  const title = normalize(track.title)
  const artist = normalize(track.artists[0] ?? '')
  return title && artist ? JSON.stringify([artist, title]) : `${track.source}:${track.sourceId}`
}

function choices(tracks: readonly (RecapTrack | null | undefined)[]): Choice[] {
  const known = new Set<string>()
  return tracks.flatMap(track => {
    if (!track?.audio?.playable) return []
    const key = songKey(track.audio)
    if (known.has(key)) return []
    known.add(key)
    return [{ audio: track.audio, key }]
  })
}

export function planRecapSoundtrack(data: RecapStoryData): Partial<Record<RecapChapter, UnifiedTrack>> {
  const genre = strongestGenre(data.genres)
  const genreScene = genre ? findGenreScene(genre.genre) : openScene
  const matchingGenre = genre ? data.tracks.filter(track => track.genre &&
    (normalizeSceneGenre(track.genre) === normalizeSceneGenre(genre.genre)
      || (genreScene !== openScene && findGenreScene(track.genre) === genreScene))) : []
  const artist = data.artists[0]?.name
  const artistTracks = [...(data.artistTracks ?? []), ...data.tracks.filter(track => artist && track.artist === artist)]
  const months = data.months.map((month, index) => ({ index, seconds: month.seconds }))
    .sort((a, b) => b.seconds - a.seconds)
    .map(({ index }) => data.monthTracks?.[index])
  const genreTracks = [data.genreTrack, ...(data.genreTracks ?? []), ...matchingGenre]
  const returns = data.returns ?? []
  const covers = data.coverTracks ?? []
  const favorites = [...data.tracks, ...months, ...genreTracks, ...artistTracks]
  const candidates: Record<RecapChapter, Choice[]> = {
    replay: choices([data.replayTrack ?? data.tracks[0]]),
    first: choices([data.firstPlay?.track]),
    return: choices([returns[0]?.track]),
    'more-returns': choices(returns.slice(1).map(moment => moment.track)),
    covers: choices(covers),
    artist: choices(artistTracks.length ? artistTracks : favorites),
    'artist-tracks': choices(data.artistTracks ?? []),
    timeline: choices([...months, ...favorites]),
    genre: choices([...genreTracks, ...favorites]),
    finale: choices(favorites),
  }
  const play: Partial<Record<RecapChapter, UnifiedTrack>> = {}
  const owner = new Map<string, RecapChapter>()
  const assign = (chapter: RecapChapter, choice: Choice) => {
    play[chapter] = choice.audio
    owner.set(choice.key, chapter)
  }

  // Keep the song named by a chapter. If two such chapters name the same song,
  // only the earlier one gets it; the other simply has no automatic soundtrack.
  for (const chapter of storyAnchors) {
    const choice = candidates[chapter][0]
    if (choice && !owner.has(choice.key)) assign(chapter, choice)
  }

  // Only move a previous flexible choice when it opens up one more chapter.
  // This keeps the original ranking in the usual case and exhausts alternatives
  // in short libraries before leaving a chapter silent.
  const findFree = (chapter: RecapChapter, visited: Set<RecapChapter>): boolean => {
    if (visited.has(chapter)) return false
    visited.add(chapter)
    const free = candidates[chapter].find(choice => !owner.has(choice.key))
    if (free) {
      assign(chapter, free)
      return true
    }
    for (const choice of candidates[chapter]) {
      const previous = owner.get(choice.key)
      if (previous && !storyAnchors.includes(previous) && findFree(previous, visited)) {
        assign(chapter, choice)
        return true
      }
    }
    return false
  }

  for (const chapter of flexibleChapters) findFree(chapter, new Set())
  return play
}
