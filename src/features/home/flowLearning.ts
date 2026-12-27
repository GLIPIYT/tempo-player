import { DAY, listeningSignal, localDay, wheelSkim } from '../recommendations/listeningSignals'
import type { ListeningEvent } from '../recommendations/types'
import { flowCatalogTags } from './flowCatalog'
import { flowTags, type FlowVote, type ListeningVote } from './flowTaste'
import type { FlowTimeEvent } from './flowTime'
import { artistExposure } from './flowOpenness'

// Keep just the evidence needed by the ranker, never a copy of the queue,
// artwork or file metadata. Database hydration and live IPC can overlap.
export interface FlowListen extends FlowTimeEvent {
  revision: number
  day: number
  until: number
  manual: boolean
  skim?: boolean
  inFlow?: boolean
  exposure?: ReturnType<typeof artistExposure>
  playlist?: number
}

export function collectListen(history: Map<string, FlowListen>, event: ListeningEvent, now: number) {
  const previous = history.get(event.id)
  if (!event.finished || (previous && previous.revision >= event.revision)) return false
  const value = listeningSignal(event)
  if (!value) return history.delete(event.id)
  const { track, trackKey: key, startedAt: at } = event
  const tags = track.source === 'soundcloud' ? flowCatalogTags(track.sourceId) : undefined
  const row: FlowVote = {
    key, title: track.title, artist: track.artists.join(', '), seconds: event.durationSec ?? track.durationSec,
    genre: track.traits?.genre ?? null, group: track.provenance?.recordingGroup,
    seedIds: track.provenance?.seedIds?.slice(0, 8),
    tags: flowTags([...(tags ?? []), ...(track.traits?.tags ?? [])]), bpm: track.traits?.bpm ?? undefined,
  }
  history.set(event.id, {
    row, key, at, value, revision: event.revision, day: localDay(at),
    until: Math.min(now, event.endedAt ?? at + event.elapsedSec * 1000),
    manual: event.startReason === 'manual', playlist: event.playlistId,
    skim: value < 0 && wheelSkim(event),
    inFlow: !!track.traits?.flowEntry,
    exposure: artistExposure(track.provenance?.recommendationId),
  })
  return true
}

type Evidence = {
  row: FlowVote
  positive: number
  positiveDays: number
  penalty: number
  skippedDays: number
  latest: FlowListen
}

function finishDay(evidence: Evidence, now: number) {
  const { value, at } = evidence.latest
  const weight = value * Math.exp(-(now - at) / (30 * DAY))
  if (value > 0) {
    evidence.positive = Math.max(evidence.positive, weight)
    evidence.positiveDays++
  } else if (!evidence.positiveDays && now - at < 30 * DAY) {
    evidence.penalty += weight
    evidence.skippedDays++
  }
}

// The strongest play on a day outweighs a later skip of that same song.
// Only skip days *after* the latest successful listen count against it.
export function summarizeListens(listens: readonly FlowListen[], now: number) {
  const byTrack = new Map<string, Evidence>()
  const hours = new Map<string, FlowTimeEvent>()
  for (const e of listens) {
    const age = now - e.at
    if (age < 0 || age > 60 * DAY) continue
    const hour = e.day * 24 + new Date(e.at).getHours()
    const timeKey = hour + '/' + (e.row.group ?? e.key)
    if (!hours.has(timeKey)) hours.set(timeKey, e)
    const evidence = byTrack.get(e.key)
    if (!evidence) {
      byTrack.set(e.key, { row: e.row, positive: 0, positiveDays: 0, penalty: 0, skippedDays: 0, latest: e })
    } else if (evidence.latest.day !== e.day) {
      finishDay(evidence, now)
      evidence.latest = e
    } else if (e.value > evidence.latest.value) {
      evidence.latest = e
    }
  }
  const votes: ListeningVote[] = []
  for (const e of byTrack.values()) {
    finishDay(e, now)
    const positive = e.positive * (1 + .12 * Math.max(0, Math.min(3, e.positiveDays - 1)))
    const penalty = e.skippedDays >= 2 ? Math.max(-.85, e.penalty * .65) : 0
    // A long run of single skips must not evict established preferences.
    if (votes.length < 300 && (positive || penalty)) votes.push({ row: e.row, value: positive + penalty })
  }
  const timed = Array.from(hours.values(), e => {
    if (e.value > 0) return e
    // Keep an isolated evening skip out of the morning profile and make
    // it a small time-of-day hint, not a month-long vote against a genre.
    const repeated = (byTrack.get(e.key)?.skippedDays ?? 0) >= 2
    return repeated ? e : { ...e, value: e.value * .18, temporary: true }
  })
  return { votes, timed }
}
