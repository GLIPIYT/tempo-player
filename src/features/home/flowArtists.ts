import type { UnifiedTrack } from '../../types/models'
import { getKnownSoundCloudTrack } from '../../soundcloud/cacheMetadata'
import { flowKey, flowVote, voteTraits, type FlowInput, type FlowVote } from './flowTaste'

export const ARTIST_GAP = 8
const WINDOW = 24
const DISCOVERY = 36

// Use the same artist credit for "Artist — Song", the original upload and
// the corresponding library row. The displayed uploader can be different.
function credit(row: FlowVote) {
  const cached = row.key.startsWith('soundcloud:') && getKnownSoundCloudTrack(row.key.slice('soundcloud:'.length))
  return voteTraits(cached && cached.metadataArtist ? flowVote(cached) : row).artists[0] ?? ''
}

export function flowArtistKey(track: FlowInput) {
  if ('flowArtist' in track && track.flowArtist) return track.flowArtist
  // Restored queue entries can have just a source ID until metadata arrives.
  if ('sourceId' in track && (!track.title || !track.artists)) {
    return credit({ key: flowKey(track), title: track.title ?? '', artist: track.artists?.join(', ') ?? '',
      genre: null, seconds: null })
  }
  return credit(flowVote(track))
}

export function artistTrail(played: FlowVote[], queue: UnifiedTrack[]) {
  const tail = queue.slice(-DISCOVERY)
  const queued = new Set(tail.map(flowKey))
  const result = tail.map(flowArtistKey)
  // The queue contains both played and upcoming entries. Don't count a
  // finished listen again when it is also in the queue's retained prefix.
  for (let i = played.length - 1; i >= 0 && result.length < DISCOVERY; i--) {
    if (!queued.has(played[i].key)) result.unshift(credit(played[i]))
  }
  return result
}

/** Relevance breaks ties within a tier. A sparse pool progressively falls
 * back to the least recent artist, without dropping the only playable song. */
export class ArtistWindow {
  private readonly history: string[]
  private position: number
  constructor(previous: readonly string[] = []) {
    this.history = previous.slice(-DISCOVERY)
    this.position = previous.length
  }
  add(artist: string) {
    this.history.push(artist)
    if (this.history.length > DISCOVERY) this.history.shift()
    this.position++
  }
  priority(artist: string, nextDistance = ARTIST_GAP) {
    if (!artist) return ARTIST_GAP + 1
    const last = this.history.lastIndexOf(artist)
    const distance = Math.min(nextDistance, last < 0 ? ARTIST_GAP : this.history.length - last)
    if (distance < ARTIST_GAP) return distance
    // At most twice in 24 positions when other artists are available.
    const start = Math.max(0, this.history.length - (WINDOW - 1))
    if (last > start && this.history.indexOf(artist, start) < last) return ARTIST_GAP
    // Reserve a regular chance for a less familiar artist, still ranked
    // against the listener's preferences, genres and time of day.
    if (last < 0 && this.position % 4 === 3) return ARTIST_GAP + 2
    return ARTIST_GAP + 1
  }
}

/** Preserve ranking within each pass, then fill any unused capacity. */
export function artistShortlist<T>(ranked: T[], key: (item: T) => string, limit: number, perArtist = 1) {
  if (limit <= 0) return []
  const counts = new Map<string, number>()
  const result: T[] = []
  const reserve: T[] = []
  for (const item of ranked) {
    const artist = key(item)
    const count = counts.get(artist) ?? 0
    if (artist && count >= perArtist) {
      if (reserve.length < limit) reserve.push(item)
      continue
    }
    counts.set(artist, count + 1)
    result.push(item)
    if (result.length === limit) break
  }
  return result.concat(reserve.slice(0, limit - result.length))
}

// Reorder only within equivalent slots; manual additions and the selected
// head are never moved. Bound the lookahead even for long queues.
export function spreadShuffledArtists<T extends FlowInput>(items: T[], slot: (item: T) => boolean,
  previous: readonly string[] = [], movable: (item: T) => boolean = () => true) {
  const window = new ArtistWindow(previous)
  const artists = items.map(flowArtistKey)
  for (let i = 0; i < items.length; i++) {
    if (movable(items[i])) {
      let best = i
      let priority = window.priority(artists[i])
      const group = slot(items[i])
      for (let j = i + 1; j < Math.min(items.length, i + DISCOVERY) && priority < ARTIST_GAP + 1; j++) {
        if (!movable(items[j]) || slot(items[j]) !== group) continue
        const next = window.priority(artists[j])
        if (next > priority) { best = j; priority = next }
      }
      if (best !== i) {
        ;[items[i], items[best]] = [items[best], items[i]]
        ;[artists[i], artists[best]] = [artists[best], artists[i]]
      }
    }
    window.add(artists[i])
  }
  return items
}
