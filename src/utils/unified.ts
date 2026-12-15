import { localTrackToUnified } from '../providers/localProvider'
import { scTrackToUnified } from '../providers/soundcloudProvider'
import { getKnownSoundCloudTrack, rememberSoundCloudSourceTrack } from '../soundcloud/cacheMetadata'
import type { ScTrack, Track, UnifiedTrack } from '../types/models'

export { scTrackToUnified } from '../providers/soundcloudProvider'

export function trackToUnified(track: Track): UnifiedTrack {
  if (track.id < 0 && track.source === 'soundcloud' && track.externalId) {
    const original = getKnownSoundCloudTrack(track.externalId)
    if (original && (original.hasProgressive || original.hasHls || original.hasProtected)) {
      return { ...scTrackToUnified(original), provenance: track.provenance }
    }
  }
  const unified = localTrackToUnified(track)
  if (track.provenance) unified.provenance = track.provenance
  rememberSoundCloudSourceTrack(unified)
  return unified
}

export function tracksToUnified(ts: Track[]): UnifiedTrack[] {
  return ts.map((t) => trackToUnified(t))
}

export function mixTracksToUnified(tracks: Track[], homeMixKey: string): UnifiedTrack[] {
  return tracks.map(track => ({ ...trackToUnified(track), homeMixKey }))
}

export function scTracksToUnified(ts: ScTrack[]): UnifiedTrack[] {
  return ts.map((t) => scTrackToUnified(t))
}
