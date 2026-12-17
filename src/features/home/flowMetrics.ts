import { invoke } from '@tauri-apps/api/core'
import type { Track, UnifiedTrack } from '../../types/models'

const events = {
  mbRequests: 0, mbChecks: 0, mbMatches: 0, mbMisses: 0, mbErrors: 0, mbCancelled: 0,
  mbDetailErrors: 0, mbThrottled: 0, mbNetworkErrors: 0, mbHttpErrors: 0, mbOtherErrors: 0,
  scSearches: 0, scSearchErrors: 0,
}
const tracks = {
  mbCheckedTracks: 0, mbFoundTracks: 0, mbTaggedTracks: 0, mbRecoveredArtists: 0,
  mbRankedTracks: 0, mbRankedQueued: 0, mbRankedPlayed: 0,
  originalsFound: 0, originalsReplaced: 0, originalsPlayed: 0, originalsLinkOnly: 0,
  mbAssistedFound: 0, mbAssistedReplaced: 0, scQueued: 0, scPlayed: 0,
}
type TrackCounter = keyof typeof tracks
const flags = new Map(Object.keys(tracks).map((name, i) => [name, 1 << i]))
type Impact = { replacedId?: string; ranked?: boolean }

// Keep track IDs in memory only. Repeated renders, restored queues and cache
// hits must not turn a single recording into a hundred successful matches.
export function createFlowMetrics(changed: () => void) {
  const counts = { ...events, ...tracks }
  const seen = new Map<string, number>()
  const choices = new WeakMap<Track, Impact>()
  const entries = new Map<string, Impact & { sourceId: string }>()
  function count(key: keyof typeof events) {
    counts[key]++
    changed()
  }
  function mark(key: TrackCounter, id: string) {
    const bit = flags.get(key)!
    const previous = seen.get(id) ?? 0
    if (previous & bit) return
    seen.set(id, previous | bit)
    if (seen.size > 32768) seen.delete(seen.keys().next().value!)
    counts[key]++
    changed()
  }
  function choice(track: Track, impact: Impact) {
    if (impact.replacedId || impact.ranked) choices.set(track, impact)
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
    if (item.homeMixKey !== 'mix' || !item.flowEntry || !item.flowPick || item.source !== 'soundcloud') return
    const id = item.sourceId
    mark('scQueued', id)
    if (playing) mark('scPlayed', id)
    const impact = entries.get(item.flowEntry)
    if (impact?.sourceId !== id) return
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
  return { count, mark, choice, stage, observe, snapshot: () => ({ ...counts }) }
}

// Each line contains totals for the session, not a delta. Coalesce bursts
// and retain totals on an I/O failure. No timer runs while the flow is idle.
let session: string | undefined
let seq = 0
let dirty = false
let timer: ReturnType<typeof setTimeout> | undefined
function schedule(delay: number) {
  if (typeof window === 'undefined' || timer) return
  timer = setTimeout(flushFlowMetrics, delay)
}
export const flowMetrics = createFlowMetrics(() => {
  dirty = true
  schedule(seq ? 15_000 : 2500)
})
export function flushFlowMetrics() {
  clearTimeout(timer)
  timer = undefined
  if (!dirty) return
  dirty = false
  session ??= crypto.randomUUID()
  const snapshot = { session, seq: ++seq, ...flowMetrics.snapshot() }
  void invoke('flow_metrics_log', { snapshot }).catch(() => {
    if (seq === snapshot.seq) dirty = true
  })
}
