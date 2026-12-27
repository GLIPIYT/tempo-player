import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useSettings } from '../../state/settings'
import type { FlowLanguageMode } from './flowLanguage'
import { api } from '../../api/client'
import { useFlowCacheRetention } from '../../soundcloud/flowCacheRetention'
import { playerController } from '../../player/controller'
import { usePlayerField } from '../../player/usePlayer'
import { mixTracksToUnified } from '../../utils/unified'
import type { UnifiedTrack } from '../../types/models'
import { FLOW_RESERVE, flowLanguageFor, flowWindow, libraryBatch, libraryPool, makeFlowBatch, sampleFlowLibrary, warmFlowLibrary } from './flowBatch'
import { useFlowMode } from './useMyFlow'
import { recommendationService } from '../recommendations/service'
import { shuffleMix } from './mixOrder'
import { getFlowTaste, recentFlowStreams, rememberFlowPass, useFlowTaste } from './flowFeedback'
import { recentRecordings, uniqueFlowTail } from './flowRecency'
import { flowSource, originalFor, originalTail, useFlowOriginals, warmOriginals } from './flowOriginals'
import { warmFlowCatalog } from './flowCatalog'
import { flowMetrics, flushFlowMetrics } from './flowMetrics'
import { spreadShuffledArtists } from './flowArtists'
import { useAdaptiveFlow } from './useAdaptiveFlow'
import { eligibleForFlow } from './flowEligibility'

async function nextBatch(previous: UnifiedTrack[], mode: number, shuffle: boolean, starterOnly: boolean, refresh: boolean,
  languageMode: FlowLanguageMode) {
  const [data, hour] = await Promise.all([
    api.getHomePageData().then(home => mode === 0 ? home : sampleFlowLibrary(home, previous.at(-1)?.flowEntry ?? 'start')),
    api.getHourPicks(30).catch(() => []),
    recommendationService.prepareFlowHistory()])
  const pool = libraryPool(data, hour, getFlowTaste(), previous, languageMode)
  if (starterOnly && !pool.sparse) return null
  const fresh = mode === 0 ? [] : libraryBatch(pool, previous, mode)
  warmFlowLibrary(fresh)
  const base = shuffle ? spreadShuffledArtists(shuffleMix(fresh), () => false, pool.artists) : fresh
  // Only loop a small library in device-only mode. Online, a short batch
  // can be followed by fresh discoveries instead of repeating its songs.
  if (mode < 0 && base.length && base.length < FLOW_RESERVE) {
    const rotation = libraryBatch(pool, [], mode)
    if (rotation.length) {
      let i = (rotation.indexOf(base.at(-1)!) + 1) % rotation.length
      while (base.length < FLOW_RESERVE) {
        base.push(rotation[i])
        i = (i + 1) % rotation.length
      }
    }
  }
  const tracks = await makeFlowBatch(data, pool, base, mode, previous, true)
  return mixTracksToUnified(flowWindow(tracks, refresh), 'mix')
}

// Independent of Home. Only queue edits, song changes and the actual flow
// preferences can initiate work. Never subscribe to the position clock.
export default function FlowBridge() {
  const queue = usePlayerField('queue')
  const index = usePlayerField('queueIndex')
  const shuffle = usePlayerField('shuffle')
  const mode = useFlowMode()
  const feedback = useFlowTaste()
  const { flowLanguage: languageMode, temporaryFlowCache } = useSettings().settings.soundcloud
  const inFlow = queue[index]?.homeMixKey === 'mix'
  const language = useMemo(() => inFlow ? flowLanguageFor(feedback, languageMode) : null,
    [inFlow, feedback, languageMode])
  const appliedLanguage = useRef<string | null>(null)
  const checkedLegacy = useRef(false)
  const pending = useRef<{ queue: UnifiedTrack[]; mode: number; shuffle: boolean; interval: number; recovery: number; language?: string
    work: ReturnType<typeof nextBatch> } | null>(null)
  const [retry, setRetry] = useState(0)
  const hasSuggestions = useSyncExternalStore(recommendationService.subscribe,
    () => recommendationService.getSnapshot().tracks.length > 0)
  const current = queue[index]
  const recovery = inFlow ? feedback.recovery() : 0
  const lastRecovery = useRef(0)
  useEffect(() => {
    if (recovery === 2 && lastRecovery.current !== 2) flowMetrics.count('recoveryStarted')
    if (recovery === 1 && lastRecovery.current === 2) flowMetrics.count('recoveryEased')
    lastRecovery.current = recovery
  }, [recovery])
  const adaptRefill = useAdaptiveFlow(queue, index, feedback, mode)
  useFlowCacheRetention(temporaryFlowCache, current?.source === 'soundcloud' ? current.sourceId : null)
  const originals = useFlowOriginals()
  const playing = usePlayerField('isPlaying')
  const preparing = usePlayerField('preparing')
  useEffect(() => {
    const merged = () => setRetry(value => value + 1)
    window.addEventListener('tempo:flow-recordings-merged', merged)
    return () => window.removeEventListener('tempo:flow-recordings-merged', merged)
  }, [])
  useEffect(() => {
    const hide = () => { if (document.hidden) flushFlowMetrics() }
    window.addEventListener('pagehide', flushFlowMetrics)
    document.addEventListener('visibilitychange', hide)
    return () => {
      window.removeEventListener('pagehide', flushFlowMetrics)
      document.removeEventListener('visibilitychange', hide)
      flushFlowMetrics()
    }
  }, [])
  useEffect(() => {
    if (current?.homeMixKey !== 'mix') return
    // Skip the historical prefix of a restored queue.
    for (let i = index; i < queue.length; i++) flowMetrics.observe(queue[i])
  }, [queue, current, index])
  useEffect(() => {
    if (!playing || preparing || current?.homeMixKey !== 'mix') return
    flowMetrics.observe(current, true)
    recommendationService.indexFlowTrack(current)
    // An original found after playback starts changes the link only.
    if (current.source === 'soundcloud' && originals && originalFor(current.sourceId)) flowMetrics.mark('originalsLinkOnly', current.sourceId)
  }, [current, playing, preparing, originals])
  useEffect(() => {
    if (mode < 0 || current?.homeMixKey !== 'mix') return
    const upcoming = queue.slice(index, index + 10).filter(item => item.homeMixKey === 'mix'
      && item.flowPick && item.dbId == null && item.source === 'soundcloud')
    if (!upcoming.length) return
    function check() {
      if ((recommendationService.getSnapshot().retryAt ?? 0) > Date.now()) return
      warmOriginals(upcoming)
      warmFlowCatalog(upcoming.flatMap(item => flowSource(item) ?? []))
    }
    check()
    const timer = setInterval(check, 12_000)
    return () => clearInterval(timer)
  }, [queue, current, index, mode])
  useEffect(() => {
    if (current?.homeMixKey === 'mix') rememberFlowPass(current)
  }, [current])
  useEffect(() => {
    if (index < 0 || !queue.some(entry => entry.homeMixKey === 'mix')) return
    // A parked queue can be restored long after a vote. Prune only generated
    // entries, never a song the listener explicitly queued or a playlist.
    let pruned = false
    for (let i = queue.length - 1; i >= 0; i--) {
      const entry = queue[i]
      if (entry.homeMixKey !== 'mix' || !entry.flowEntry) continue
      if (i > index ? eligibleForFlow(entry, feedback) : !feedback.isBlocked(entry)) continue
      playerController.removeFromQueue(i, entry.flowEntry)
      pruned = true
    }
    if (pruned) return
    const upcoming = queue.slice(index + 1).filter(entry => entry.homeMixKey === 'mix')
    // Re-evaluate only the generated tail when a preference changes. Keep
    // the current song intact and do not refill endlessly on offline fallback.
    const languageChanged = language && appliedLanguage.current !== language.signature && upcoming.length > 0
      && (upcoming.some(item => language.skip(item))
        || (appliedLanguage.current !== null && appliedLanguage.current.split('/')[0] !== languageMode))
    const changed = upcoming.some(entry => entry.flowSpacing !== mode) || !!languageChanged
    if (language && !languageChanged) appliedLanguage.current = language.signature
    if (!changed && mode >= 0 && current?.homeMixKey === 'mix') {
      const unique = uniqueFlowTail(queue, index, recommendationService.flowRecordingGroup)
      if (unique) {
        playerController.extendFlow(unique, true)
        return
      }
    }
    if (!changed && mode >= 0 && current?.homeMixKey === 'mix' && originals) {
      let played: ReturnType<typeof recentRecordings> | undefined
      const replacement = originalTail(queue, index, feedback, track => {
        played ??= recentRecordings(recentFlowStreams(), queue.slice(0, index + 1), recommendationService.flowRecordingGroup)
        return played(track)
      })
      if (replacement) {
        playerController.extendFlow(replacement, true)
        return
      }
    }
    // Home can be played before the first recommendation response arrives.
    // Backfill the stream once picks are available, keeping the playing song.
    const enrich = !changed && mode > 0 && hasSuggestions && upcoming.length >= Math.max(FLOW_RESERVE, mode)
      && !upcoming.some(entry => entry.flowPick)
    // Older builds filled the library slots from auto-cached SoundCloud
    // previews. Reconsider that tail once, never the active item or a queue
    // with manual additions. Leave it intact until new picks are ready.
    const generatedTail = !changed && mode > 0 && queue[index]?.homeMixKey === 'mix'
      && upcoming.length === queue.length - index - 1 && upcoming.length <= 64
      && upcoming.some(entry => entry.flowPick === false)
      && upcoming.every(entry => entry.source === 'soundcloud' && entry.flowEntry)
    const legacy = !checkedLegacy.current && generatedTail && upcoming.length >= FLOW_RESERVE
      && upcoming.every(entry => !entry.provenance?.recommendationId?.startsWith('flow:starter:'))
    const refresh = changed || enrich || legacy
    if (!refresh && upcoming.length >= (adaptRefill || recovery ? 8 : FLOW_RESERVE)) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const stillCurrent = () => {
      const now = playerController.getSnapshot()
      return !cancelled && now.queue === queue && now.queueIndex === index && feedback === getFlowTaste()
    }
    const later = () => { timer = setTimeout(() => setRetry(value => value + 1), 30_000) }
    const refill = async () => {
      // Keep all upcoming covers already visible on the arc when a slow
      // provider fills in an initially local-only stream.
      const keep = enrich && !legacy ? upcoming.slice(0, 5) : []
      const previous = (refresh ? [...queue.slice(0, index + 1), ...keep] : queue).slice(-64)
      // Skips move the cursor, but ordinary appends exclude the entire queue.
      // Reuse the request unless feedback changed the discovery cadence.
      const active = pending.current
      const reuse = !refresh && active && active.queue === queue && active.mode === mode && active.shuffle === shuffle
        && active.interval === feedback.discoveryInterval && active.language === language?.signature && active.recovery === recovery
      const work = reuse ? active.work : nextBatch(previous, mode, shuffle, legacy, refresh, languageMode)
      if (!refresh && !reuse) {
        pending.current = { queue, mode, shuffle, interval: feedback.discoveryInterval, recovery, language: language?.signature, work }
        const clear = () => { if (pending.current?.work === work) pending.current = null }
        void work.then(clear, clear)
      }
      const batch = (await work)?.filter(entry => eligibleForFlow(entry, feedback))
      if (!stillCurrent()) return
      if (legacy) {
        checkedLegacy.current = true
        if (!batch?.some(entry => entry.flowPick)) {
          if (enrich) setRetry(value => value + 1)
          return
        }
      }
      if (!batch) return
      if (languageChanged && !batch.length) { later(); return }
      if (enrich && !batch.some(entry => entry.flowPick)) return
      if (language) appliedLanguage.current = language.signature
      if (batch.length || refresh) playerController.extendFlow([...keep, ...batch], refresh)
      else later()
    }
    // Coalesce rapid wheel gestures and slider updates.
    timer = setTimeout(() => {
      void refill().catch(() => { if (stillCurrent()) later() })
    }, refresh || upcoming.length < 4 || pending.current ? 0 : 100)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [queue, index, mode, shuffle, retry, hasSuggestions, feedback, originals, current, language, languageMode, adaptRefill, recovery])
  return null
}
