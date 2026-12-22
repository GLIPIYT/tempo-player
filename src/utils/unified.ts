import { getSettings } from '../state/settings'
import { flowMetrics } from '../features/home/flowMetrics'
import { flowArtistKey } from '../features/home/flowArtists'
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
  if (homeMixKey !== 'mix') return tracks.map(track => ({ ...trackToUnified(track), homeMixKey }))
  const prefs = getSettings().soundcloud
  const flowSpacing = prefs.mixSoundCloudIntoFlow && globalThis.navigator?.onLine !== false ? prefs.flowLocalTracks : -1
  const batch = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8)
  return tracks.map((track, i) => flowMetrics.stage({
    ...trackToUnified(track), homeMixKey, flowSpacing, flowEntry: batch + '-' + i, flowArtist: flowArtistKey(track),
    flowPick: flowSpacing >= 0 && track.source === 'soundcloud' && (flowSpacing === 0 || track.id < 0 ||
      !!track.provenance?.recommendationId?.startsWith('flow:')),
  }, track))
}

export function scTracksToUnified(ts: ScTrack[]): UnifiedTrack[] {
  return ts.map((t) => scTrackToUnified(t))
}
