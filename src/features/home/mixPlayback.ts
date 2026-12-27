import { playerController } from '../../player/controller'
import type { HourMix } from '../../utils/hourMixes'
import { mixTracksToUnified } from '../../utils/unified'
import type { Track } from '../../types/models'
import { mixQueueIndex } from './mixOrder'

export function playHomeMix(mix: HourMix, tracks = mix.tracks, index = 0) {
  if (!tracks.length) return
  playerController.playTracks(mixTracksToUnified(tracks, mix.key), index)
}

// The guide shows the same active Flow queue and cover as Home. Starting it
// should resume that exact entry, including its playback position.
export function startMyFlow(mix: HourMix | null | undefined) {
  const snapshot = playerController.getSnapshot()
  const current = snapshot.currentTrack
  const queued = snapshot.queue[snapshot.queueIndex]
  if (current?.homeMixKey === 'mix' && queued?.homeMixKey === 'mix'
    && current.source === queued.source && current.sourceId === queued.sourceId
    && current.flowEntry === queued.flowEntry) {
    if (!snapshot.isPlaying && !snapshot.preparing) void playerController.toggle()
    return true
  }
  if (!mix?.tracks.length) return false
  playHomeMix(mix)
  return true
}

export function selectMixTrack(mix: HourMix, tracks: Track[], index: number, wheel = false) {
  const track = tracks[index]
  if (!track) return
  // The wheel omits manual additions. Its index can differ from both the
  // original mix order and the actual queue, especially with shuffle enabled.
  const snapshot = playerController.getSnapshot()
  const position = snapshot.currentTrack?.homeMixKey === mix.key
    ? mixQueueIndex(snapshot.queue, mix.key, track) : -1
  if (position >= 0) {
    if (wheel && mix.key === 'mix') playerController.playQueueIndex(position, true)
    else playerController.playQueueIndex(position)
    return
  }
  // With global shuffle enabled the preview has already been shuffled.
  // Send its permutation along with the canonical tracks so the first press
  // doesn't randomize the arc twice. Toggling shuffle off restores the mix.
  if (snapshot.shuffle && tracks.length === mix.tracks.length) {
    const order = new Map(tracks.map((entry, rank) => [entry, rank]))
    const original = mix.tracks.indexOf(track)
    if (original >= 0 && mix.tracks.every(item => order.has(item))) {
      const entries = mixTracksToUnified(mix.tracks, mix.key)
      entries.forEach((entry, i) => { entry.homeMixRank = order.get(mix.tracks[i]) })
      playerController.playTracks(entries, original)
      return
    }
  }
  playHomeMix(mix, tracks, index)
}
