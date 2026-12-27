import type { UnifiedTrack } from '../../types/models'
import type { ListeningEvent } from '../recommendations/types'
import { listeningSignal, wheelSkim } from '../recommendations/listeningSignals'
import { ARTIST_GAP, flowArtistKey } from './flowArtists'
import { possibleRepost } from './flowCopies'
import { flowKey, type FlowTaste } from './flowTaste'
import type { FlowAudioRead } from './flowTransitions'
import { eligibleForFlow } from './flowEligibility'

// Only completed, live sessions can request a change. Checkpoint writes and
// re-reading history must never replay a skip against an unrelated queue.
export function skipPairs() {
  let last: { key: string; slot: string; end: number; generation: number } | undefined
  const seen = new Set<string>()
  return (event: ListeningEvent) => {
    if (!event.finished || seen.has(event.id)) return
    seen.add(event.id)
    if (seen.size > 256) seen.delete(seen.values().next().value!)
    const previous = last
    last = undefined
    const slot = event.track.traits?.flowEntry
    if (!slot || wheelSkim(event) || listeningSignal(event) >= 0 || event.startReason === 'repeat') return
    const key = event.track.provenance?.recordingGroup || event.trackKey
    const end = event.endedAt ?? event.startedAt + event.elapsedSec * 1000
    if (!previous || previous.key === key || previous.slot === slot || previous.generation !== event.generation
      || end < previous.end || end - previous.end > 180_000) {
      last = { key, slot, end, generation: event.generation }
      return
    }
    return { previous: previous.slot, skipped: slot, end }
  }
}

export type SkipPair = NonNullable<ReturnType<ReturnType<typeof skipPairs>>>
export type FlowSwap = { first: string; second: string }

export function matchesPair(queue: readonly UnifiedTrack[], index: number, pair: SkipPair) {
  return queue[index]?.homeMixKey === 'mix' && queue[index - 1]?.flowEntry === pair.skipped
    && queue[index - 2]?.flowEntry === pair.previous
}

// Try a different branch without asking a provider for another batch. Keep
// manual insertions, the five visible covers and the local/online pattern.
export function chooseFlowSwap(queue: readonly UnifiedTrack[], index: number, pair: SkipPair,
  taste: FlowTaste, sound: ((key: string) => number) & { transition?: FlowAudioRead }): FlowSwap | undefined {
  if (!matchesPair(queue, index, pair)) return
  const rejected = queue.slice(index - 2, index)
  if (rejected.some(item => taste.liked.has(flowKey(item)) || taste.isBlocked(item))) return
  const artists = new Set(rejected.map(flowArtistKey).filter(Boolean))
  const branches = new Set(rejected.flatMap(item => item.provenance?.seedIds ?? []))
  const window = queue.slice(Math.max(0, index - ARTIST_GAP), index + 33)
  const at = Math.min(index, ARTIST_GAP)
  const credits = window.map(flowArtistKey)
  const reposts = window.map(item => possibleRepost(item))
  const options = window.map((track, i) => ({ track, i })).filter(({ track, i }) =>
    i > at && track.homeMixKey === 'mix' && track.flowEntry).slice(5, 17)
  const recovery = taste.recovery()
  const ranked = options.map(({ track, i }) => {
    const seeds = track.provenance?.seedIds ?? []
    const avoided = (artists.has(credits[i]) ? .8 : 0) + (seeds.some(key => branches.has(key)) ? .65 : 0)
    const row = taste.rowFor(track)
    const branch = taste.branchScore(seeds)
    const fit = taste.seedMemory.sourceFit?.(seeds, row, sound.transition)
    const support = recovery && !reposts[i] && taste.supportedArtist(credits[i], track.artistSourceId)
    const value = taste.score(track) + (branch > 0 && fit != null ? branch * Math.min(1, .2 + fit * 2) : branch)
      + taste.seedMemory(seeds, row, sound.transition) + sound(flowKey(track)) - avoided + (support ? .45 * recovery : 0)
    return { track, i, value, avoided }
  })
  const fits = (from: number, to: number) => {
    for (let j = Math.max(0, to - ARTIST_GAP + 1); j < Math.min(window.length, to + ARTIST_GAP); j++) {
      if (j === from || j === to) continue
      if (credits[from] && credits[from] === credits[j] && Math.abs(j - to) < Math.abs(j - from)) return false
      if (reposts[from] && reposts[j] && Math.abs(j - to) === 1) return false
    }
    return true
  }
  let gain = .14
  let result: FlowSwap | undefined
  for (const [pos, left] of ranked.entries()) {
    if (taste.liked.has(flowKey(left.track))) continue
    for (const right of ranked.slice(pos + 1)) {
      if (right.track.flowPick !== left.track.flowPick || right.track.flowSpacing !== left.track.flowSpacing
        || right.avoided > left.avoided || !eligibleForFlow(right.track, taste)) continue
      const improvement = (right.value - left.value) / (1 + pos * .5)
      if (improvement <= gain || !fits(right.i, left.i) || !fits(left.i, right.i)) continue
      gain = improvement
      result = { first: left.track.flowEntry!, second: right.track.flowEntry! }
    }
  }
  return result
}
