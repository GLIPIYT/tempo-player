import type { CurrentLyrics } from '../features/lyrics/lyricsService'
import { lyricTimeAtMediaPosition, lyricsRateStorageKey, readLyricsRate } from '../features/lyrics/lyricsRate'
import { lyricTimingAt, type LyricSegment, type ResolvedLyricsTiming } from '../features/lyrics/timingResolver'
import type { PlayerSnapshot } from '../player/controller'
import type { AppSettings } from '../state/settings'
import { themeAccentStops } from '../theme/gradientPalette'
import type { ActiveTheme } from '../types/theme'
import { anchorLyricClock, needsClockSync } from './lyricFill'
import type { MiniLyricsPayload } from './miniLyrics'

type Prefs = AppSettings['miniPlayer']
type Playback = Pick<PlayerSnapshot, 'currentTrack' | 'playbackRate' | 'isPlaying' | 'preparing' | 'bufferPct'>

/** Find the next visible transition, including the end of a displayed line. */
export function nextLyricBoundary(timing: ResolvedLyricsTiming, position: number): number | null {
  if (!Number.isFinite(position)) return null
  const segments = timing.segments
  let lo = 0
  let hi = segments.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (segments[mid].timeSec <= position) lo = mid + 1
    else hi = mid
  }
  const previous = segments[lo - 1]
  const end = previous?.displayEndTimeSec ?? previous?.endTimeSec ?? Infinity
  const next = Math.min(end > position ? end : Infinity, segments[lo]?.timeSec ?? Infinity)
  return Number.isFinite(next) ? next : null
}

// undefined means keep the last frame, null starts an animated exit.
export function createMiniLyricsFeed() {
  let lastPrefs: Prefs | undefined
  let lastTheme: ActiveTheme | undefined
  let lastSegment: LyricSegment | undefined
  let lastFrame: MiniLyricsPayload | null | undefined
  let generation = -1
  let lyricsRate = 1
  let nextDelayMs: number | null = null
  let lastClockKey = ''
  let lastPosition = 0
  let lastRate = 0

  return {
    invalidateRate() { generation = -1 },
    nextBoundaryDelay() { return nextDelayMs },
    next(prefs: Prefs, playback: Playback, lyrics: CurrentLyrics | null, mediaTime: number, now = Date.now(), theme?: ActiveTheme) {
      const track = playback.currentTrack
      const active = prefs.enabled && prefs.miniLyricsEnabled && track && lyrics?.trackId === track.sourceId
        && lyrics.result?.kind === 'synced' ? lyrics : null
      if (active && generation !== active.generation) {
        generation = active.generation
        lyricsRate = readLyricsRate(lyricsRateStorageKey(track, active.sourceLyricKey))
      }
      const rawPosition = active && lyricsRate !== 1
        ? lyricTimeAtMediaPosition(mediaTime, lyricsRate, active.offsetMs) : mediaTime
      const rate = playback.isPlaying && !playback.preparing && playback.bufferPct === null
        ? playback.playbackRate * lyricsRate : 0
      const clockKey = active && track ? `${track.source}:${track.sourceId}|${generation}` : ''
      // An arriving native sample can trail the interpolated clock slightly.
      // Avoid flashing the preceding cue again at a boundary. Larger jumps,
      // pauses and rate changes still take effect immediately.
      const position = clockKey && clockKey === lastClockKey && rate > 0 && rate === lastRate
        && rawPosition < lastPosition && lastPosition - rawPosition <= 0.18 * lyricsRate
        ? lastPosition : rawPosition
      lastClockKey = clockKey
      lastPosition = position
      lastRate = rate
      const index = active ? lyricTimingAt(active.timing, position).segmentIndex : -1
      const segment = active?.timing.segments[index]
      const line = segment?.kind === 'line' && segment.text.trim() ? segment : undefined
      const boundary = active && rate > 0 ? nextLyricBoundary(active.timing, position) : null
      nextDelayMs = boundary === null ? null : Math.max(4, Math.ceil((boundary - position) * 1000 / rate))
      const fillTheme = prefs.miniLyricsFillEnabled && prefs.miniLyricsFillColorMode === 'theme' ? theme : undefined
      if (lastPrefs === prefs && lastTheme === fillTheme && lastSegment === line && lastFrame !== undefined
        && (!lastFrame?.fill || !needsClockSync(lastFrame.fill, position, rate, now))) return undefined

      const previousFill = lastSegment === line ? lastFrame?.fill : undefined
      lastSegment = line
      lastPrefs = prefs
      lastTheme = fillTheme
      const stops = fillTheme ? themeAccentStops(fillTheme) : undefined
      lastFrame = line && track ? {
        lineId: `${track.source}:${track.sourceId}|${generation}|${index}`,
        text: line.text.trim(),
        position: prefs.miniLyricsPosition,
        size: prefs.miniLyricsSize,
        opacity: prefs.miniLyricsOpacity,
        textColor: prefs.miniLyricsTextColor,
        glow: prefs.miniLyricsGlow,
        motion: prefs.miniLyricsMotion,
        fill: prefs.miniLyricsFillEnabled ? {
          ...anchorLyricClock(previousFill, position, rate, now),
          timeSec: line.timeSec,
          endTimeSec: line.endTimeSec,
          wordTimings: prefs.miniLyricsFillMode === 'words' ? line.wordTimings : undefined,
          mode: prefs.miniLyricsFillMode,
          color: stops?.first ?? prefs.miniLyricsFillColor,
          colorEnd: stops?.second,
          opacity: prefs.miniLyricsFillOpacity,
        } : undefined,
      } : null
      return lastFrame
    },
  }
}
