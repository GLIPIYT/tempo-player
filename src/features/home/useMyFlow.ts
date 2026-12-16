import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useT } from '../../i18n'
import { useSettings } from '../../state/settings'
import type { HomePageData, ScTrack, Track } from '../../types/models'
import type { HourMix } from '../../utils/hourMixes'
import { recommendationService } from '../recommendations/service'
import { flowMode, libraryBatch, libraryPool, makeFlowBatch } from './flowBatch'
import { useFlowTaste } from './flowFeedback'

const subscribeNetwork = (notify: () => void) => {
  window.addEventListener('online', notify)
  window.addEventListener('offline', notify)
  return () => {
    window.removeEventListener('online', notify)
    window.removeEventListener('offline', notify)
  }
}

export function useFlowMode() {
  const { mixSoundCloudIntoFlow, flowLocalTracks } = useSettings().settings.soundcloud
  const online = useSyncExternalStore(subscribeNetwork, () => navigator.onLine)
  return flowMode(mixSoundCloudIntoFlow, flowLocalTracks, online)
}

export function useMyFlow(hour: HourMix | undefined, picks: Track[], data: HomePageData | null,
  published: ScTrack[], loading: boolean, profileRevision = 0): HourMix | null {
  const mode = useFlowMode()
  const t = useT()
  const feedback = useFlowTaste()
  const pool = useMemo(() => data && libraryPool(data, hour?.tracks ?? picks, feedback), [data, hour, picks, feedback])
  const base = useMemo(() => pool && mode !== 0 ? libraryBatch(pool) : [], [pool, mode])
  const [batch, setBatch] = useState<{ base: Track[]; mode: number; tracks: Track[] }>()
  useEffect(() => {
    if (mode >= 0 && data) void recommendationService.activate()
  }, [mode, data !== null])
  useEffect(() => {
    if (mode < 0 || !data || !pool || (loading && !published.length && base.length && mode > 0)) return
    let cancelled = false
    const handle = window.setTimeout(async () => {
      const tracks = await makeFlowBatch(data, pool, base, mode)
      if (!cancelled) setBatch({ base, mode, tracks })
    }, 140)
    return () => { cancelled = true; window.clearTimeout(handle) }
  }, [mode, data, pool, base, published, loading, profileRevision])

  return useMemo(() => {
    const tracks = batch?.mode === mode && batch.base === base ? batch.tracks : mode === 0 ? [] : base
    // Keep Flow selected when the last eligible recording is excluded.
    // Falling back to the hourly mix here would show the same song again.
    if (!tracks.length && !((mode === 0 || feedback.blocked.size) && data && (data.total || data.played.length))) return null
    return {
      key: 'mix', kind: 'flow', title: t('My flow'),
      description: mode < 0 ? 'Music from your library' : mode === 0 || (!base.length && tracks.length > 0) ? 'Only SoundCloud' : 'Your music with SoundCloud picks',
      tracks,
    }
  }, [mode, base, batch, data, t, feedback])
}
