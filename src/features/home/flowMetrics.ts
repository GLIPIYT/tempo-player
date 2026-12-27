import { invoke } from '@tauri-apps/api/core'
import type { Track, UnifiedTrack } from '../../types/models'
import type { ListeningEvent } from '../recommendations/types'
import type { LikeAdjustment } from '../recommendations/likeSignals'
import { listeningSignal, wheelSkim } from '../recommendations/listeningSignals'
import { artistExposure } from './flowOpenness'
import type { FlowContentReason } from './flowContent'

const events = {
  mbRequests: 0, mbChecks: 0, mbMatches: 0, mbMisses: 0, mbErrors: 0, mbCancelled: 0,
  mbDetailErrors: 0, mbThrottled: 0, mbNetworkErrors: 0, mbHttpErrors: 0, mbOtherErrors: 0,
  scSearches: 0, scSearchErrors: 0, discoverySkips: 0, discoveryPositive: 0, discoveryDislikes: 0,
  familiarPriorityPlayed: 0, untrackedPicksPlayed: 0, reserveQueued: 0, reservePlayed: 0,
  indexHits: 0, indexAdded: 0, indexMissing: 0, languageFiltered: 0, languageFallbacks: 0,
  wheelSkims: 0, wheelNeutral: 0, queueSkips: 0, manualSkips: 0,
  adaptPairs: 0, adaptKept: 0, adaptProposed: 0, adaptApplied: 0, adaptPlayed: 0, adaptPositive: 0, adaptSkipped: 0,
  memoryBoosted: 0, memoryReduced: 0, memoryChangedQueued: 0, memoryChangedPlayed: 0, memoryPositive: 0, memorySkipped: 0,
  filteredSpeech: 0, filteredKids: 0, filteredLong: 0, filteredShort: 0, filteredWeak: 0,
  sourceLimited: 0, memoryLimited: 0, recoveryStarted: 0, recoveryQueued: 0,
  recoveryPlayed: 0, recoveryPositive: 0, recoverySkipped: 0, recoveryEased: 0,
  adaptMovedOn: 0, adaptAuto: 0, adaptAutoPositive: 0, adaptAutoSkipped: 0,
  skipCover: 0, skipHome: 0, skipQueue: 0, skipShortcut: 0, skipPlayer: 0, skipOther: 0,
}
const exclusions = { speech: 'filteredSpeech', kids: 'filteredKids', long: 'filteredLong', short: 'filteredShort',
  weak: 'filteredWeak', parent: 'sourceLimited', memory: 'memoryLimited' } as const
type Navigation = 'skipCover' | 'skipHome' | 'skipQueue' | 'skipShortcut' | 'skipPlayer'
const tracks = {
  mbCheckedTracks: 0, mbFoundTracks: 0, mbTaggedTracks: 0, mbRecoveredArtists: 0,
  mbRankedTracks: 0, mbRankedQueued: 0, mbRankedPlayed: 0,
  originalsFound: 0, originalsReplaced: 0, originalsPlayed: 0, originalsLinkOnly: 0,
  mbAssistedFound: 0, mbAssistedReplaced: 0, scQueued: 0, scPlayed: 0,
  sessionPositivePlayed: 0, sessionNegativePlayed: 0, connectionsPlayed: 0,
  soundScored: 0, soundPlayed: 0, soundSeedPlayed: 0, discoveryQueued: 0, discoveryPlayed: 0,
  repostDeferred: 0, duplicatesExcluded: 0, listensPositive: 0, skipsLearning: 0, listensNeutral: 0,
  transitionPlayed: 0, transitionChanged: 0, transitionAudioPlayed: 0,
}
type TrackCounter = keyof typeof tracks
const flags = new Map(Object.keys(tracks).map((name, i) => [name, 1 << i]))
type Impact = { replacedId?: string; ranked?: boolean; discovery?: boolean; familiar?: boolean; session?: number
  memory?: number; memoryChanged?: boolean; recovery?: boolean
  linked?: boolean; audio?: 'track' | 'seed'; transition?: boolean; redirected?: boolean; measured?: boolean }

// Keep track IDs in memory only. Repeated renders, restored queues and cache
// hits must not turn a single recording into a hundred successful matches.
export function createFlowMetrics(changed: () => void) {
  const counts = { ...events, ...tracks, discoveryInterval: 6, pairedLikes: 0, laterSkippedLikes: 0 }
  // Current profile totals, not new clicks. Rehydrating cannot add votes.
  function likeFeedback(adjustments: ReadonlyMap<string, LikeAdjustment>) {
    let paired = 0, later = 0
    for (const { pairedAt, weight } of adjustments.values()) {
      if (weight >= 1) continue
      if (pairedAt != null) paired++
      else later++
    }
    if (counts.pairedLikes === paired && counts.laterSkippedLikes === later) return
    counts.pairedLikes = paired
    counts.laterSkippedLikes = later
    changed()
  }
  function cadence(interval: number) {
    if (counts.discoveryInterval === interval) return
    counts.discoveryInterval = interval
    changed()
  }
  const seen = new Map<string, number>()
  const choices = new WeakMap<Track, Impact>()
  const entries = new Map<string, Impact & { sourceId: string }>()
  const promoted = new Set<string>()
  const commands = new Map<string, { at: number; source: Navigation }>()
  function navigate(item: UnifiedTrack | null | undefined, source: Navigation) {
    if (!item?.flowEntry || item.homeMixKey !== 'mix') return
    commands.set(item.flowEntry, { at: Date.now(), source })
    if (commands.size > 64) commands.delete(commands.keys().next().value!)
  }
  function adapted(slot: string) {
    count('adaptApplied')
    promoted.add(slot)
    if (promoted.size > 256) promoted.delete(promoted.values().next().value!)
  }
  function count(key: keyof typeof events, amount = 1) {
    counts[key] += amount
    changed()
  }
  function first(key: TrackCounter, id: string) {
    const bit = flags.get(key)!
    const previous = seen.get(id) ?? 0
    if (previous & bit) return false
    seen.set(id, previous | bit)
    if (seen.size > 32768) seen.delete(seen.keys().next().value!)
    return true
  }
  function mark(key: TrackCounter, id: string) {
    if (!first(key, id)) return false
    counts[key]++
    changed()
    return true
  }
  // An item can be inspected before and after original lookup, or on every
  // refill. Report distinct keys per reason, never one exclusion per render.
  function filtered(reason: FlowContentReason | 'weak' | 'parent' | 'memory', key: string) {
    if (first('scQueued', 'filter:' + reason + ':' + key)) count(exclusions[reason])
  }
  function choice(track: Track, impact: Impact) {
    choices.set(track, { ...choices.get(track), ...impact })
    return track
  }
  // Associate a proposed change with the exact queue slot. Only the player's
  // subsequent snapshot can confirm that the asynchronous edit was accepted.
  function stage(entry: UnifiedTrack, track: Track | string) {
    const impact = typeof track === 'string' ? { replacedId: track } : choices.get(track)
    if (impact && entry.flowEntry) {
      entries.set(entry.flowEntry, { ...impact, sourceId: entry.sourceId })
      if (entries.size > 512) entries.delete(entries.keys().next().value!)
    }
    return entry
  }
  function observe(item: UnifiedTrack, playing = false) {
    if (item.homeMixKey !== 'mix' || !item.flowEntry) return
    const id = item.sourceId
    const staged = entries.get(item.flowEntry)
    const impact = staged?.sourceId === id ? staged : undefined
    // Count slots here, not track IDs. The same song can win a different
    // comparison on a later refill; snapshot repeats are not new choices.
    const slot = item.flowEntry
    if (impact?.memoryChanged && first('scQueued', 'memory:' + slot)) count('memoryChangedQueued')
    if (impact?.recovery && first('scQueued', 'recovery:' + slot)) count('recoveryQueued')
    if (playing && first('scPlayed', 'slot:' + slot)) {
      if (impact?.recovery) count('recoveryPlayed')
      if (promoted.has(slot)) count('adaptPlayed')
      if (impact?.memoryChanged) count('memoryChangedPlayed')
      if ((impact?.memory ?? 0) > .001) count('memoryBoosted')
      if ((impact?.memory ?? 0) < -.001) count('memoryReduced')
    }
    if (item.flowPick && item.source === 'soundcloud') {
      const source = item.provenance?.recommendationId
      const reserve = source?.startsWith('flow:') && source.includes(':reserve:')
      mark('scQueued', id)
      // The same song can reappear through a different source in a long
      // session. Deduplicate its reserve appearances independently.
      if (reserve) {
        const key = 'reserve:' + id
        if (first('scQueued', key)) count('reserveQueued')
        if (playing && first('scPlayed', key)) count('reservePlayed')
      }
      if (playing && mark('scPlayed', id)) {
        if (!impact) count('untrackedPicksPlayed')
        if (impact?.familiar) count('familiarPriorityPlayed')
      }
    }
    const key = item.source + ':' + id
    if (impact?.discovery || artistExposure(item.provenance?.recommendationId) === 'new') {
      mark('discoveryQueued', key)
      if (playing) mark('discoveryPlayed', key)
    }
    if (!impact) return
    if (playing) {
      if ((impact.session ?? 0) > .01) mark('sessionPositivePlayed', key)
      if ((impact.session ?? 0) < -.01) mark('sessionNegativePlayed', key)
      if (impact.linked) mark('connectionsPlayed', key)
      if (impact.audio) mark(impact.audio === 'track' ? 'soundPlayed' : 'soundSeedPlayed', key)
      if (impact.transition) mark('transitionPlayed', key)
      if (impact.redirected) mark('transitionChanged', key)
      if (impact.measured) mark('transitionAudioPlayed', key)
    }
    if (impact.ranked) {
      mark('mbRankedQueued', id)
      if (playing) mark('mbRankedPlayed', id)
    }
    const copy = impact.replacedId
    if (copy) {
      mark('originalsReplaced', copy)
      if ((seen.get(copy) ?? 0) & flags.get('mbAssistedFound')!) mark('mbAssistedReplaced', copy)
      if (playing) mark('originalsPlayed', copy)
    }
  }
  // Only live, final playback events. Hydrating the history is not another play.
  function listen(event: ListeningEvent) {
    const slot = event.track.traits?.flowEntry
    if (!event.finished || (!slot && !event.track.provenance?.recommendationId?.startsWith('flow:'))) return
    const value = listeningSignal(event)
    if (!mark(value > 0 ? 'listensPositive' : value < 0 ? 'skipsLearning' : 'listensNeutral', 'event:' + event.id)) return
    const command = slot ? commands.get(slot) : undefined
    if (slot) commands.delete(slot)
    if (value < 0) {
      const age = (event.endedAt ?? Date.now()) - (command?.at ?? 0)
      count(event.track.traits?.flowWheel ? 'skipCover'
        : command && age >= -250 && age < 5000 ? command.source : 'skipOther')
    }
    if (wheelSkim(event) && value <= 0) count(value ? 'wheelSkims' : 'wheelNeutral')
    else if (value < 0) count(event.startReason === 'queue' ? 'queueSkips' : 'manualSkips')
    // Compare each promoted slot with its first decisive outcome only.
    if (slot && value && first('listensPositive', 'outcome:' + slot)) {
      const impact = entries.get(slot)
      if (impact?.recovery && impact.sourceId === event.track.sourceId) count(value > 0 ? 'recoveryPositive' : 'recoverySkipped')
      if (impact?.memoryChanged && impact.sourceId === event.track.sourceId) {
        count(value > 0 ? 'memoryPositive' : 'memorySkipped')
      }
      if (promoted.has(slot)) count(value > 0 ? 'adaptPositive' : 'adaptSkipped')
    }
    if (slot && promoted.has(slot) && (event.startReason === 'queue' || event.startReason === 'autoplay')
      && first('scPlayed', 'adaptAuto:' + slot)) {
      count('adaptAuto')
      if (value) count(value > 0 ? 'adaptAutoPositive' : 'adaptAutoSkipped')
    }
    if (value && artistExposure(event.track.provenance?.recommendationId) === 'new') {
      count(value < 0 ? 'discoverySkips' : 'discoveryPositive')
    }
  }
  return { count, mark, filtered, navigate, choice, stage, observe, listen, cadence, adapted, likeFeedback, snapshot: () => ({ ...counts }) }
}

// Each line contains totals for the session, not a delta. Coalesce bursts
// and retain totals on an I/O failure. No timer runs while the flow is idle.
function metricSession() {
  let session: string | undefined
  let seq = 0
  let dirty = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const metrics = createFlowMetrics(() => {
    dirty = true
    if (typeof window !== 'undefined' && !timer) timer = setTimeout(flush, seq ? 15_000 : 2500)
  })
  function flush() {
    clearTimeout(timer)
    timer = undefined
    if (!dirty) return
    dirty = false
    session ??= crypto.randomUUID()
    const snapshot = { session, seq: ++seq, ...metrics.snapshot() }
    void invoke('flow_metrics_log', { snapshot }).catch(() => {
      if (seq === snapshot.seq) dirty = true
    })
  }
  return { metrics, flush }
}
// A hot refresh must not split one listening session between the persistent
// native listener and the freshly mounted queue observer.
const dev = import.meta.hot?.data as { flow?: ReturnType<typeof metricSession> } | undefined
const live = dev ? (dev.flow ??= metricSession()) : metricSession()
export const flowMetrics = live.metrics
export const flushFlowMetrics = live.flush
