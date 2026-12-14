import type { CurrentLyrics } from '../features/lyrics/lyricsService'
import { lyricTimeAtMediaPosition, lyricsRateStorageKey, readLyricsRate } from '../features/lyrics/lyricsRate'
import { lyricTimingAt, type LyricSegment } from '../features/lyrics/timingResolver'
import type { PlayerSnapshot } from '../player/controller'
import type { AppSettings } from '../state/settings'
import { needsClockSync } from './lyricFill'
import type { MiniLyricsPayload } from './miniLyrics'

type Prefs = AppSettings['miniPlayer']
type Playback = Pick<PlayerSnapshot, 'currentTrack' | 'playbackRate' | 'isPlaying' | 'preparing' | 'bufferPct'>

// undefined means keep the last frame, null starts an animated exit.
export function createMiniLyricsFeed() {
  let lastPrefs: Prefs | undefined
  let lastSegment: LyricSegment | undefined
  let lastFrame: MiniLyricsPayload | null | undefined
  let generation = -1
  let lyricsRate = 1

  return {
    invalidateRate() { generation = -1 },
    next(prefs: Prefs, playback: Playback, lyrics: CurrentLyrics | null, mediaTime: number, now = Date.now()) {
      const track = playback.currentTrack
      const active = prefs.enabled && prefs.miniLyricsEnabled && track && lyrics?.trackId === track.sourceId
        && lyrics.result?.kind === 'synced' ? lyrics : null
      if (active && generation !== active.generation) {
        generation = active.generation
        lyricsRate = readLyricsRate(lyricsRateStorageKey(track, active.sourceLyricKey))
      }
      const position = active && lyricsRate !== 1
        ? lyricTimeAtMediaPosition(mediaTime, lyricsRate, active.offsetMs) : mediaTime
      const index = active ? lyricTimingAt(active.timing, position).segmentIndex : -1
      const segment = active?.timing.segments[index]
      const line = segment?.kind === 'line' && segment.text.trim() ? segment : undefined
      const rate = playback.isPlaying && !playback.preparing && playback.bufferPct === null
        ? playback.playbackRate * lyricsRate : 0
      if (lastPrefs === prefs && lastSegment === line && lastFrame !== undefined
        && (!lastFrame?.fill || !needsClockSync(lastFrame.fill, position, rate, now))) return undefined

      lastSegment = line
      lastPrefs = prefs
      lastFrame = line && track ? {
        lineId: `${track.source}:${track.sourceId}|${generation}|${index}`,
        text: line.text.trim(),
        position: prefs.miniLyricsPosition,
        size: prefs.miniLyricsSize,
        opacity: prefs.miniLyricsOpacity,
        motion: prefs.miniLyricsMotion,
        fill: prefs.miniLyricsFillEnabled ? {
          position, rate, atMs: now,
          timeSec: line.timeSec,
          endTimeSec: line.endTimeSec,
          wordTimings: prefs.miniLyricsFillMode === 'words' ? line.wordTimings : undefined,
          mode: prefs.miniLyricsFillMode,
          color: prefs.miniLyricsFillColor,
          opacity: prefs.miniLyricsFillOpacity,
        } : undefined,
      } : null
      return lastFrame
    },
  }
}
