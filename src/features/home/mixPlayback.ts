import { playerController } from '../../player/controller'
import type { HourMix } from '../../utils/hourMixes'
import { mixTracksToUnified } from '../../utils/unified'
import type { Track } from '../../types/models'
import { mixQueueIndex } from './mixOrder'

export function playHomeMix(mix: HourMix, tracks = mix.tracks, index = 0) {
  if (!tracks.length) return
  playerController.playTracks(mixTracksToUnified(tracks, mix.key), index)
}

export function selectMixTrack(mix: HourMix, tracks: Track[], index: number) {
  const track = tracks[index]
  if (!track) return
  // The wheel omits manual additions. Its index can differ from both the
  // original mix order and the actual queue, especially with shuffle enabled.
  const position = mixQueueIndex(playerController.getSnapshot().queue, mix.key, track)
  if (position >= 0) playerController.playQueueIndex(position)
  else playHomeMix(mix, tracks, index)
}
