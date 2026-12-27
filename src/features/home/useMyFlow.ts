import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useT } from '../../i18n'
import { useSettings } from '../../state/settings'
import type { HomePageData, ScTrack, Track } from '../../types/models'
import type { HourMix } from '../../utils/hourMixes'
import { recommendationService } from '../recommendations/service'
import { flowMode, flowWindow, libraryBatch, libraryPool, makeFlowBatch, sampleFlowLibrary, warmFlowLibrary } from './flowBatch'
import { eligibleForFlow } from './flowEligibility'
import { useFlowRotation, useFlowTaste } from './flowFeedback'
import { usePlayerField } from '../../player/usePlayer'
import { fromQueue } from './mixOrder'
import { originalPreview, useFlowOriginals } from './flowOriginals'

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
  published: ScTrack[], loading: boolean, profileRevision = 0): HourMix | null | undefined {
  const mode = useFlowMode()
  const language = useSettings().settings.soundcloud.flowLanguage
  const t = useT()
  const feedback = useFlowTaste()
  const [historyReady, setHistoryReady] = useState(recommendationService.hasFlowHistory)
  const current = usePlayerField('currentTrack')
  const queue = usePlayerField('queue')
  const active = current?.homeMixKey === 'mix'
  const rotation = useFlowRotation(active)
  const originals = useFlowOriginals()
  const restored = useMemo(() => active ? queue.filter(item => item.homeMixKey === 'mix').map(item => ({
    ...fromQueue(item), flowEntry: item.flowEntry,
  })) : [], [active, queue])
  const sample = !active && historyReady && mode !== 0 && data && data.total > data.mixLibrary.length ? data : null
  const [older, setOlder] = useState<{ source: HomePageData; data: HomePageData }>()
  useEffect(() => {
    if (!sample) { setOlder(undefined); return }
    let cancelled = false
    void sampleFlowLibrary(sample, String(rotation)).then(data => {
      if (!cancelled) setOlder({ source: sample, data })
    })
    return () => { cancelled = true }
  }, [sample, rotation])
  const library = sample ? (older?.source === sample ? older.data : null) : data
  // FlowBridge already maintains the playing queue. Do not fetch a competing
  // preview each time a listening session finishes while Home is visible.
  const pool = useMemo(() => !restored.length && library && historyReady
    ? { ...libraryPool(library, hour?.tracks ?? picks, feedback, [], language), revision: rotation } : null,
    [restored, library, hour, picks, feedback, historyReady, rotation, language])
  const base = useMemo(() => pool && mode !== 0 ? libraryBatch(pool, [], mode) : [], [pool, mode])
  useEffect(() => { warmFlowLibrary(base) }, [base])
  const hasData = !!data
  const [retry, setRetry] = useState(0)
  const [batch, setBatch] = useState<{ base: Track[]; mode: number; tracks: Track[]; rotation: number }>()
  useEffect(() => {
    if (historyReady) return
    let active = true
    void recommendationService.prepareFlowHistory().then(() => { if (active) setHistoryReady(true) })
    return () => { active = false }
  }, [historyReady])
  useEffect(() => {
    if (mode >= 0 && hasData) void recommendationService.activate()
  }, [mode, hasData])
  useEffect(() => {
    if (mode < 0 || !data || !pool || (loading && !published.length && base.length && mode > 0)) return
    let cancelled = false
    const handle = window.setTimeout(async () => {
      const tracks = await makeFlowBatch(data, pool, base, mode).catch(() => base)
      if (!cancelled) setBatch({ base, mode, tracks, rotation: pool.revision })
    }, base.length ? 140 : 0)
    return () => { cancelled = true; window.clearTimeout(handle) }
  }, [mode, data, pool, base, published, loading, profileRevision, retry])
  useEffect(() => {
    if (mode < 0 || batch?.mode !== mode || batch.tracks.length || !hasData) return
    const handle = window.setTimeout(() => setRetry(value => value + 1), 60_000)
    return () => window.clearTimeout(handle)
  }, [batch, mode, hasData])

  return useMemo(() => {
    // Do not tear down the wheel while a like, cache write or new session
    // re-ranks the next batch. A dislike must take effect synchronously.
    if (!restored.length && (!historyReady || (data && !library && !batch))) return undefined
    const reuse = batch?.mode === mode && batch.rotation === rotation && (batch.base === base || batch.tracks.length > 0)
    const preview = reuse ? batch.tracks.filter(track => eligibleForFlow(track, feedback)) : mode === 0 ? [] : base
    const tracks = restored.length ? restored
      : flowWindow(mode >= 0 && originals ? originalPreview(preview, feedback, pool?.recent) : preview, true)
    if (!tracks.length && data && mode >= 0 && !reuse) return undefined
    // Keep Flow selected when the last eligible recording is excluded.
    // Falling back to the hourly mix here would show the same song again.
    if (!tracks.length && !((mode >= 0 || feedback.blocked.size) && data && (data.total || data.played.length))) return null
    return {
      key: 'mix', kind: 'flow', title: t('My flow'),
      description: mode < 0 ? 'Music from your library' : mode === 0 || (!restored.length && !base.length && tracks.length > 0) ? 'Only SoundCloud' : 'Your music with SoundCloud picks',
      tracks,
    }
  }, [mode, base, batch, data, t, feedback, restored, originals, historyReady, rotation, pool, library])
}
