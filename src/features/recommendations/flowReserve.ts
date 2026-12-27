import type { ScTrack } from '../../types/models'
import type { FlowCandidate } from '../home/flowRanking'
import type { FlowTaste } from '../home/flowTaste'
import { hasSupportedRecommendationTitle } from './title'
import type { RecommendationFeature } from './types'

// The active recommendation pool may have hundreds of recordings and still
// offer only one familiar artist. Reuse compact provider metadata already in
// memory. Do not fetch artist pages, replay history or manufacture seed votes.
export function familiarReserve(features: Iterable<RecommendationFeature>, feedback: FlowTaste,
  active: readonly FlowCandidate[], groupFor: (key: string) => string,
  available: (track: ScTrack, group: string) => boolean): FlowCandidate[] {
  if (feedback.discoveryInterval <= 6 && !feedback.recovery()) return []
  const groups = new Set(active.map(item => item.group))
  const ids = new Set(active.map(item => item.track.id))
  const byArtist = new Map<string, number>()
  const result: FlowCandidate[] = []
  let scanned = 0
  for (const feature of features) {
    const catalog = (feature.data.catalog ?? feature.data) as Record<string, unknown>
    const track = catalog.playable as ScTrack | undefined
    if (!track || !/^\d{1,64}$/u.test(track.id) || ids.has(track.id) || typeof catalog.recordingGroup !== 'string'
      || typeof track.artist !== 'string' || typeof track.title !== 'string' || !track.streamable
      || !(track.hasHls || track.hasProgressive) || !Number.isFinite(track.durationMs)
      || track.durationMs < 45_000 || track.durationMs > 540_000 || !hasSupportedRecommendationTitle(track.title)) continue
    const group = groupFor(catalog.recordingGroup)
    if (groups.has(group)) continue
    if (++scanned > 256) break
    const artist = feedback.artistKey(track)
    const count = byArtist.get(artist) ?? 0
    if (count >= 2 || !feedback.supportedArtist(artist, track.uploaderId) || !available(track, group)) continue
    byArtist.set(artist, count + 1)
    groups.add(group)
    ids.add(track.id)
    result.push({ track, group, reserve: true, seeds: [], origins: ['artist:' + artist], affinity: 1.15 })
    if (result.length >= 16) break
  }
  return result
}
