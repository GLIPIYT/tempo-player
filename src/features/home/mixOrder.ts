import type { Track, UnifiedTrack } from '../../types/models'
import type { HourMix } from '../../utils/hourMixes'

function identity(track: Track) {
  return track.source + ':' + (track.source === 'local' ? track.id : track.externalId ?? track.id)
}

export function mixQueueIndex(queue: readonly UnifiedTrack[], key: string, track: Track) {
  const id = identity(track)
  return queue.findIndex(entry => entry.homeMixKey === key && entry.source + ':' + entry.sourceId === id)
}

export function playingMix(mix: HourMix, current: UnifiedTrack | null, queue: UnifiedTrack[]) {
  const idle = { tracks: mix.tracks, index: 0, active: false }
  if (!current || current.homeMixKey !== mix.key) return idle
  const bySource = new Map(mix.tracks.map(track => [identity(track), track]))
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

export function shuffleMix(tracks: Track[]) {
  const result = [...tracks]
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[result[i], result[j]] = [result[j], result[i]]
  }
  return result
}
