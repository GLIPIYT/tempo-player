import type { Track, UnifiedTrack } from '../../types/models'
import { spaceFlowPicks } from '../../player/flowSpacing'
import { spreadShuffledArtists } from './flowArtists'
import { onlineTrackId } from '../../utils/transientTracks'
import type { HourMix } from '../../utils/hourMixes'

function identity(track: Track) {
  return track.source + ':' + (track.source === 'local' ? track.id : track.externalId ?? track.id)
}

export function mixQueueIndex(queue: readonly UnifiedTrack[], key: string, track: Track) {
  if (track.flowEntry) return queue.findIndex(entry => entry.homeMixKey === key && entry.flowEntry === track.flowEntry)
  const id = identity(track)
  return queue.findIndex(entry => entry.homeMixKey === key && entry.source + ':' + entry.sourceId === id)
}

// A refreshed SoundCloud batch, a new hour or a preference change should
// only affect the next flow. Keep the playing entries navigable on return.
export function fromQueue(entry: UnifiedTrack): Track {
  return {
    id: entry.dbId ?? onlineTrackId(entry.sourceId),
    path: entry.localPath ?? entry.source + '://' + entry.sourceId,
    source: entry.source, externalId: entry.source === 'local' ? null : entry.sourceId,
    provenance: entry.provenance,
    title: entry.title, artistName: entry.artists.join(', '), artistId: null,
    albumTitle: entry.album, albumId: null, trackNumber: null, discNumber: null,
    coverPath: entry.coverPath, durationSec: entry.durationSec, genre: entry.traits?.genre ?? null,
    year: null, fileSize: 0, modifiedAt: 0, addedAt: 0, lastPlayedAt: null, playCount: 0, skipCount: 0,
    peakDb: null, gainDb: entry.gainDb,
  }
}

export function playingMix(mix: HourMix, current: UnifiedTrack | null, queue: UnifiedTrack[]) {
  const idle = { tracks: mix.tracks, index: 0, active: false }
  if (!current || current.homeMixKey !== mix.key) return idle
  const bySource = new Map(mix.tracks.map(track => [identity(track), track]))
  if (mix.kind === 'flow' && current.flowEntry) {
    // An endless queue can contain several instances of one recording.
    const tracks = queue.filter(entry => entry.homeMixKey === mix.key).map(entry => ({
      ...(bySource.get(entry.source + ':' + entry.sourceId) ?? fromQueue(entry)),
      provenance: entry.provenance,
      flowEntry: entry.flowEntry,
    }))
    const index = tracks.findIndex(track => track.flowEntry === current.flowEntry)
    return index < 0 ? idle : { tracks, index, active: true }
  }
  if (mix.key === 'mix') {
    for (const entry of queue) {
      if (entry.homeMixKey !== mix.key || !entry.title) continue
      const key = entry.source + ':' + entry.sourceId
      if (!bySource.has(key)) bySource.set(key, fromQueue(entry))
    }
  }
  const selected = bySource.get(current.source + ':' + current.sourceId)
  if (!selected) return idle

  // Keep the new recommendations and manual queue additions separate. Reuse
  // the actual play order for matching entries, including global shuffle.
  const tracks: Track[] = []
  for (const entry of queue) {
    if (entry.homeMixKey !== mix.key) continue
    const key = entry.source + ':' + entry.sourceId
    const track = bySource.get(key)
    if (track) {
      tracks.push(track)
      bySource.delete(key)
    }
    if (!bySource.size) break
  }
  // A song deliberately removed from the queue must not reappear at its tail.
  const index = tracks.indexOf(selected)
  return index < 0 ? idle : { tracks, index, active: true }
}

export function shuffleMix(tracks: Track[], flow = false, spacing?: number) {
  const result = [...tracks]
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[result[i], result[j]] = [result[j], result[i]]
  }
  if (!flow) return result
  const pick = (track: Track) => track.source === 'soundcloud' && (track.id < 0 || !!track.provenance?.recommendationId?.startsWith('flow:'))
  return spreadShuffledArtists(spaceFlowPicks(result, pick, false, spacing), pick)
}
