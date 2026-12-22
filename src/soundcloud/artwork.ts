import type { ScTrack } from '../types/models'
import { getKnownSoundCloudTrack } from './cacheMetadata'

// Missing track artwork and a failed rendition are different cases. Only
// use an actual SoundCloud profile picture, never the default silhouette.
export function uploaderArtwork(track: ScTrack): string | null {
  const url = track.artistAvatarUrl || getKnownSoundCloudTrack(track.id)?.artistAvatarUrl
  return typeof url === 'string' && /^https:\/\/i\d+\.sndcdn\.com\/avatars-[^/]+$/i.test(url) ? url : null
}

export function soundCloudCover(track: ScTrack): string | null {
  const image = typeof track.artworkUrl === 'string' ? track.artworkUrl.trim() : ''
  return image || getKnownSoundCloudTrack(track.id)?.artworkUrl || uploaderArtwork(track)
}
