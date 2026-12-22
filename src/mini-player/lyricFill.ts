import type { LyricSegment } from '../features/lyrics/timingResolver'
import type { LyricTextFillMode } from '../state/settings'
import { wordStartsFromWidths } from '../features/lyrics/wordFill'

export type LyricClock = {
  position: number
  rate: number
  atMs: number
  correction?: number
  correctionMs?: number
}
export type LyricFill = LyricClock & Pick<LyricSegment, 'timeSec' | 'endTimeSec' | 'wordTimings'> & {
  mode: LyricTextFillMode
  color: string
  colorEnd?: string
  opacity: number
}

// The two WebViews have separate performance time origins. Send one wall-clock
// anchor per cue and correct it on pause, buffering, speed changes or seeks.
export function lyricClockAt(clock: LyricClock, now: number): number {
  const elapsed = Math.max(0, now - clock.atMs)
  const correction = clock.correctionMs ? (clock.correction ?? 0) * Math.min(1, elapsed / clock.correctionMs) : 0
  return clock.position + elapsed * clock.rate / 1000 + correction
}

/** Ease small clock differences while applying seeks and transport changes immediately. */
export function anchorLyricClock(previous: LyricClock | undefined, position: number, rate: number, now: number): LyricClock {
  if (!previous || rate <= 0 || previous.rate !== rate) return { position, rate, atMs: now }
  const displayed = lyricClockAt(previous, now)
  const correction = position - displayed
  if (Math.abs(correction) > 0.25) return { position, rate, atMs: now }
  // Keep the displayed clock moving forward even when correcting a negative drift.
  const correctionMs = Math.max(240, Math.abs(correction) * 1500 / rate)
  return { position: displayed, rate, atMs: now, correction, correctionMs }
}

export function needsClockSync(clock: LyricClock, position: number, rate: number, now: number): boolean {
  return rate !== clock.rate || Math.abs(lyricClockAt(clock, now) - position) > (rate === 0 ? 0.001 : 0.09)
}

export function wordIntervals(fill: LyricFill, widths: number[]) {
  // Measuring each word once keeps a continuous sweep in reading order
  // even when a phrase wraps. Word cues override the fallback boundaries.
  const starts = wordStartsFromWidths(widths.map(width => ({ width: Math.max(1, width), word: true })))
  const duration = fill.endTimeSec - fill.timeSec
  return starts.map((fraction, index) => {
    const cue = fill.mode === 'words' ? fill.wordTimings?.[index] : null
    const start = cue?.timeSec ?? fill.timeSec + fraction * duration
    const end = cue?.endTimeSec ?? fill.timeSec + (starts[index + 1] ?? 1) * duration
    return { start, end }
  })
}

export function wordProgress(interval: { start: number; end: number }, position: number, byWord: boolean): number {
  if (position < interval.start) return 0
  if (byWord || position >= interval.end) return 1
  return (position - interval.start) / (interval.end - interval.start)
}
