import { DAY, listeningSignal } from './listeningSignals'
import type { ListeningEvent, RecommendationContext } from './types'

// Keep ratings in the library unchanged. These factors only affect how much
// a heart tells the ranker about other tracks.
export type LikeAdjustment = { weight: number; pairedAt?: number }
export type LikePlay = {
  key: string; at: number; revision: number; until: number; share: number; signal: number
}

export function savedLikeTimes(context: RecommendationContext) {
  const times = new Map<string, number>()
  for (const seed of context.seedTracks) {
    if (seed.evidence === 'like') times.set(seed.track.trackKey, seed.at)
  }
  // The explicit action has millisecond precision. Library timestamps are
  // rounded to seconds and can also reflect a later playlist addition.
  const actions = new Map<string, number>()
  for (const action of context.explicitActions ?? []) {
    if (action.generation !== context.generation || action.intent !== 'manual' || action.action !== 'like') continue
    if (action.at > (actions.get(action.trackKey) ?? 0)) actions.set(action.trackKey, action.at)
  }
  for (const [key, at] of actions) times.set(key, at)
  return times
}

// A sub-1.5s tap is still neutral on its own. Retain the timing separately
// so that a heart saved during that exact play can be interpreted correctly.
export function collectLikePlay(records: Map<string, LikePlay>, event: ListeningEvent) {
  if (!event.finished || (records.get(event.id)?.revision ?? -1) >= event.revision) return false
  const duration = event.durationSec ?? event.track.durationSec ?? 0
  const signal = listeningSignal(event)
  if (!Number.isFinite(event.startedAt) || duration < 20 || !Number.isFinite(duration)
    || !Number.isFinite(event.coveredSec) || event.coveredSec < 0
    || !Number.isFinite(event.elapsedSec) || event.elapsedSec <= 0
    || (signal <= 0 && event.endReason !== 'next' && event.endReason !== 'select')) return records.delete(event.id)
  records.set(event.id, {
    key: event.trackKey, at: event.startedAt, revision: event.revision, signal,
    until: event.endedAt ?? event.startedAt + event.elapsedSec * 1000, share: Math.min(1, event.coveredSec / duration),
  })
  return true
}

export function adjustedLikes(times: ReadonlyMap<string, number>, plays: Iterable<LikePlay>, now: number) {
  const changes = new Map<string, LikeAdjustment>()
  if (!times.size) return changes
  const returns = new Map<string, number>()
  const later = new Map<string, LikePlay>()
  for (const play of plays) {
    const likedAt = times.get(play.key)
    if (!likedAt || likedAt > now || play.until + 250 < likedAt || play.at > now || now - play.at > 60 * DAY) continue
    if (play.signal > 0) {
      returns.set(play.key, Math.max(returns.get(play.key) ?? 0, play.at))
      continue
    }
    // The player can register a heart just before the audio device starts.
    // Weight rises from 40% for an immediate skip to full at 65% coverage.
    if (likedAt >= play.at - 1200 && play.share < .65) {
      // Replaying the same track can put two starts in the tolerance
      // window. Prefer the actual play under the click regardless of order.
      const previous = changes.get(play.key)?.pairedAt
      if (previous != null && (previous <= likedAt
        ? play.at > likedAt || play.at < previous : play.at > previous)) continue
      const progress = Math.max(0, (play.share - .05) / .60)
      changes.set(play.key, { weight: .4 + .6 * progress, pairedAt: play.at })
    } else if (play.signal < 0 && now - play.at < 7 * DAY && play.at > (later.get(play.key)?.at ?? 0)) {
      later.set(play.key, play)
    }
  }
  // A later good listen confirms the original rating. Skipping a familiar
  // song on a different play has only a small, temporary effect, never a stack.
  for (const [key, at] of returns) {
    if (at > (changes.get(key)?.pairedAt ?? Infinity)) changes.delete(key)
  }
  for (const [key, play] of later) {
    if (changes.has(key) || play.at <= (returns.get(key) ?? 0)) continue
    changes.set(key, { weight: 1 + play.signal * .4 * Math.exp(-(now - play.at) / (2 * DAY)) })
  }
  return changes
}

export function contextLikeAdjustments(context: RecommendationContext, now: number) {
  const times = savedLikeTimes(context)
  const plays = new Map<string, LikePlay>()
  if (times.size) for (const event of context.sessions) {
    if (event.generation === context.generation && times.has(event.trackKey)) collectLikePlay(plays, event)
  }
  return adjustedLikes(times, plays.values(), now)
}
