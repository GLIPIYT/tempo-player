import type { ListeningEvent } from './types'

export const DAY = 86_400_000

// Only a selection made through the cover wheel is a skim. Neither a manual
// start nor a generic "select" end tells us what control was used.
export function wheelSkim(event: ListeningEvent) {
  return event.endReason === 'select' && !!event.track.traits?.flowEntry
    && event.track.traits.flowWheel === true && event.elapsedSec < 12
}

export function localDay(at: number) {
  const date = new Date(at)
  return date.getFullYear() * 10000 + (date.getMonth() + 1) * 100 + date.getDate()
}

// Use unique audio coverage. Dragging the playhead, waiting on a stream or
// tapping through the wheel before playback starts is not a listening vote.
export function listeningSignal(event: ListeningEvent) {
  const duration = event.durationSec ?? event.track.durationSec ?? 0
  const skipped = event.endReason === 'next' || event.endReason === 'select'
  if (!event.finished || (!skipped && event.endReason !== 'end')
    || !Number.isFinite(duration) || duration < 20 || !Number.isFinite(event.elapsedSec)
    || event.elapsedSec < 1.5 || !Number.isFinite(event.coveredSec) || event.coveredSec < 0) return 0
  const share = Math.min(1, event.coveredSec / duration)
  if (share >= .65) return .12 + .28 * ((share - .65) / .35)
  if (!skipped || share >= .45) return 0
  // Apply once, before the signal fans out to artist, taste and seed history.
  return -.48 * (1 - share / .45) * (wheelSkim(event) ? .25 : 1)
}

// Only repeated early exits on different days can suppress a discovery.
// The most recent good play ends the streak, including on another upload.
export function skipStreaks(events: Iterable<ListeningEvent>, group: (key: string) => string, now: number) {
  const streaks = new Map<string, { days: number; lastSkip: number }>()
  const rows = [...events].filter(e => e.finished && e.startedAt >= now - 30 * DAY && e.startedAt <= now)
    .sort((a, b) => b.startedAt - a.startedAt || b.revision - a.revision)
  const seen = new Set<string>()
  const recovered = new Set<string>()
  const lastDay = new Map<string, number>()
  for (const event of rows) {
    if (seen.has(event.id)) continue
    seen.add(event.id)
    const value = listeningSignal(event)
    if (!value || (value < 0 && wheelSkim(event))) continue
    const key = group(event.trackKey)
    if (recovered.has(key)) continue
    if (value > 0) {
      recovered.add(key)
      const current = streaks.get(key)
      if (!current) streaks.set(key, { days: 0, lastSkip: 0 })
      else if (lastDay.get(key) === localDay(event.startedAt)) current.days--
      continue
    }
    const duration = event.durationSec ?? event.track.durationSec ?? 0
    if (event.elapsedSec >= Math.min(30, duration * .2) || event.coveredSec >= duration * .2) continue
    const day = localDay(event.startedAt)
    if (lastDay.get(key) === day) continue
    lastDay.set(key, day)
    const streak = streaks.get(key) ?? { days: 0, lastSkip: event.startedAt }
    streak.days++
    streaks.set(key, streak)
  }
  return streaks
}
