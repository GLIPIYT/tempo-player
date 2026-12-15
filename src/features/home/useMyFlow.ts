import { useEffect, useMemo, useState } from 'react'
import { api } from '../../api/client'
import { useT } from '../../i18n'
import { useSettings } from '../../state/settings'
import type { HomePageData, ScTrack, Track } from '../../types/models'
import type { HourMix } from '../../utils/hourMixes'
import { rememberSoundCloudTrack } from '../../soundcloud/cacheMetadata'
import { recommendationService } from '../recommendations/service'
import { blendFlow, flowBase, type FlowCandidate } from './flowRanking'

const none: Track[] = []
let lastLookup: { key: string; time: number; result: Promise<Track[]> } | null = null

function matchLibrary(pool: FlowCandidate[], total: number) {
  const ids = pool.map(item => item.track.id)
  const key = JSON.stringify([total, ids.slice().sort()])
  if (lastLookup && lastLookup.key === key && Date.now() - lastLookup.time < 60_000) return lastLookup.result
  const titles = new Set<string>()
  for (const { track } of pool) {
    const title = track.title.replace(/\s*[([]\s*(?:official (?:audio|video|music video)|lyrics?(?: video)?|hq|hd|free download)\s*[)\]]/giu, '')
    titles.add(title)
    titles.add(title.replace(/^.+?\s+[-–—]\s+/u, ''))
  }
  const result = api.getFlowMatches([...titles], ids).catch(() => {
    if (lastLookup?.key === key) lastLookup = null
    return none
  })
  lastLookup = { key, time: Date.now(), result }
  return result
}

export function useMyFlow(hour: HourMix | undefined, picks: Track[], data: HomePageData | null,
  published: ScTrack[], loading: boolean, profileRevision = 0): HourMix | null {
  const enabled = useSettings().settings.soundcloud.mixSoundCloudIntoFlow
  const t = useT()
  const [batch, setBatch] = useState<{ pool: FlowCandidate[]; matches: Track[] } | null>(null)
  const own = data?.mixLibrary ?? none
  const total = data?.total ?? 0
  const canMix = enabled && total >= 2
  useEffect(() => {
    if (canMix) void recommendationService.activate()
  }, [canMix])
  useEffect(() => {
    if (!canMix) { setBatch(null); return }
    // A publish can precede the second response supporting the same track.
    // Re-evaluate at the end of the batch, never for a playback time update.
    if (loading && !published.length) return
    let cancelled = false
    const handle = window.setTimeout(async () => {
      const pool = recommendationService.getFlowCandidates()
      const matches = pool.length && total > own.length ? await matchLibrary(pool, total) : none
      if (cancelled) return
      for (const item of pool) rememberSoundCloudTrack(item.track)
      setBatch({ pool, matches })
    }, 90)
    return () => { cancelled = true; window.clearTimeout(handle) }
  }, [canMix, total, own.length, published, loading, profileRevision])

  return useMemo(() => {
    if (hour && !enabled) return hour
    const liked = new Set(data?.likedTracks.map(track => track.id))
    const history = [
      ...(data?.topTracks.map(item => item.track) ?? []), ...(data?.likedTracks ?? []),
      ...(data?.played ?? []), ...picks,
    ]
    const stored = new Set(own.map(track => track.id))
    const available = (track: Track) => track.source === 'local' || stored.has(track.id) || track.fileSize > 0
    const local = [...history.filter(available), ...own]
    // A streaming-only listener still has their existing personal history.
    const base = flowBase((hour?.tracks ?? picks).filter(available), local.length ? local : history, liked)
    if (!base.length) return null
    const tracks = canMix && batch ? blendFlow(base, [...local, ...batch.matches], batch.pool, liked) : base
    return {
      key: 'mix', kind: 'hour', title: t('My flow'),
      description: tracks.length > base.length ? 'Your music with SoundCloud picks' : 'Music from your library',
      tracks,
    }
  }, [hour, enabled, data, picks, own, canMix, batch, t])
}
