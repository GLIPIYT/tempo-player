import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CurrentLyrics } from '../features/lyrics/lyricsService'
import { resolveLyricTiming } from '../features/lyrics/timingResolver'
import { defaultSettings } from '../state/settings'
import type { UnifiedTrack } from '../types/models'
import { anchorLyricClock, lyricClockAt, wordIntervals, wordProgress } from './lyricFill'
import { createMiniLyricsFeed, nextLyricBoundary } from './miniLyricsPlayback'

const track: UnifiedTrack = {
  source: 'local', sourceId: '1', dbId: 1, title: 'song', artists: ['artist'], album: null, durationSec: 20,
  coverPath: null, playable: true, localPath: '/audio.wav', externalUrl: null, gainDb: null,
}
const result = { kind: 'synced' as const, lines: [
  { timeSec: 2, endTimeSec: 6, text: 'Тихие шаги', words: [
    { timeSec: 2, endTimeSec: 3, text: 'Тихие' },
    { timeSec: 5, endTimeSec: 6, text: 'шаги' },
  ] },
  { timeSec: 6, text: '', explicitPause: true },
  { timeSec: 10, endTimeSec: 14, text: 'Новый день' },
] }
const lyrics: CurrentLyrics = {
  result, sourceResult: result, timing: resolveLyricTiming(result.lines, 20), offsetMs: 0,
  generation: 1, trackId: '1', provider: 'manual', lyricKey: 'key', sourceLyricKey: 'source', durationSec: 20,
}
const playback = { currentTrack: track, isPlaying: true, preparing: false, bufferPct: null, playbackRate: 1 }
const prefs = { ...defaultSettings.miniPlayer, enabled: true, miniLyricsEnabled: true, miniLyricsFillEnabled: true }

afterEach(() => vi.unstubAllGlobals())

describe('on-screen lyrics', () => {
  it('schedules cue and gap boundaries at the active speed, and stops while paused or buffering', () => {
    const feed = createMiniLyricsFeed()
    expect(nextLyricBoundary(lyrics.timing, 0)).toBe(2)
    feed.next(prefs, playback, lyrics, 0, 0)
    expect(feed.nextBoundaryDelay()).toBe(2000)
    feed.next(prefs, { ...playback, playbackRate: 2 }, lyrics, 3, 0)
    expect(feed.nextBoundaryDelay()).toBe(1500)
    feed.next(prefs, playback, lyrics, 7, 0)
    expect(feed.nextBoundaryDelay()).toBe(3000)
    feed.next(prefs, { ...playback, isPlaying: false }, lyrics, 7, 0)
    expect(feed.nextBoundaryDelay()).toBeNull()
    feed.next(prefs, { ...playback, bufferPct: 0 }, lyrics, 7, 0)
    expect(feed.nextBoundaryDelay()).toBeNull()
  })

  it('does not flash the preceding line when a native sample trails the interpolated clock', () => {
    const feed = createMiniLyricsFeed()
    expect(feed.next(prefs, playback, lyrics, 10.02, 0)?.text).toBe('Новый день')
    expect(feed.next(prefs, playback, lyrics, 9.96, 20)).toBeUndefined()
    // A real backward seek and a paused seek are both applied immediately.
    expect(feed.next(prefs, playback, lyrics, 3, 40)?.text).toBe('Тихие шаги')
    expect(feed.next(prefs, { ...playback, isPlaying: false }, lyrics, 1, 60)).toBeNull()
  })

  it('eases small clock corrections without reversing, and snaps on seeks and pauses', () => {
    const original = { position: 2, rate: 1, atMs: 0 }
    const adjusted = anchorLyricClock(original, 2.85, 1, 1000)
    expect(lyricClockAt(adjusted, 1000)).toBe(3)
    expect(lyricClockAt(adjusted, 1120)).toBeCloseTo(3.045)
    expect(lyricClockAt(adjusted, 1240)).toBeCloseTo(3.09)
    expect(lyricClockAt(anchorLyricClock(original, 8, 1, 1000), 1000)).toBe(8)
    expect(lyricClockAt(anchorLyricClock(original, 2.85, 0, 1000), 2000)).toBe(2.85)
  })

  it('distinguishes gaps from unchanged frames and rejects stale lyrics', () => {
    const feed = createMiniLyricsFeed()
    expect(feed.next(prefs, playback, lyrics, 2)?.text).toBe('Тихие шаги')
    expect(feed.next(prefs, playback, lyrics, 6)).toBeNull()
    expect(feed.next(prefs, playback, lyrics, 7)).toBeUndefined()
    expect(feed.next(prefs, playback, lyrics, 10)?.text).toBe('Новый день')
    expect(feed.next(prefs, playback, { ...lyrics, trackId: '2' }, 11)).toBeNull()
  })

  it('uses the media clock without sending a frame per tick, including after pauses, seeks and rate changes', () => {
    const feed = createMiniLyricsFeed()
    const first = feed.next(prefs, playback, lyrics, 2, 0)!
    expect(lyricClockAt(first.fill!, 500)).toBe(2.5)
    expect(feed.next(prefs, playback, lyrics, 2.5, 500)).toBeUndefined()
    const paused = feed.next(prefs, { ...playback, isPlaying: false }, lyrics, 2.5, 500)!
    expect(paused.lineId).toBe(first.lineId)
    expect(lyricClockAt(paused.fill!, 3500)).toBe(2.5)
    const resumed = feed.next(prefs, { ...playback, playbackRate: 2 }, lyrics, 2.5, 3500)!
    expect(lyricClockAt(resumed.fill!, 4000)).toBe(3.5)
    const seek = feed.next(prefs, { ...playback, playbackRate: 2 }, lyrics, 5, 4000)!
    expect(lyricClockAt(seek.fill!, 4000)).toBe(5)
    const buffering = feed.next(prefs, { ...playback, bufferPct: 0 }, lyrics, 5, 4050)!
    expect(lyricClockAt(buffering.fill!, 8000)).toBe(5)
  })

  it('updates text appearance settings on a paused line', () => {
    const feed = createMiniLyricsFeed()
    const paused = { ...playback, isPlaying: false }
    const first = feed.next(prefs, paused, lyrics, 3, 0)!
    const next = feed.next({ ...prefs, miniLyricsTextColor: '#123456', miniLyricsGlow: 0 }, paused, lyrics, 3, 100)!
    expect(next.lineId).toBe(first.lineId)
    expect(next).toMatchObject({ textColor: '#123456', glow: 0 })
  })

  it('honors the lyrics speed independently of playback rate and applies edits live', () => {
    const getItem = vi.fn().mockReturnValueOnce('1.5').mockReturnValue('1')
    vi.stubGlobal('window', { localStorage: { getItem } })
    const feed = createMiniLyricsFeed()
    const first = feed.next(prefs, playback, lyrics, 2, 0)!
    expect(lyricClockAt(first.fill!, 1000)).toBe(4.5)
    expect(feed.next(prefs, playback, lyrics, 3, 1000)).toBeUndefined()
    expect(getItem).toHaveBeenCalledTimes(1)
    feed.invalidateRate()
    expect(feed.next(prefs, playback, lyrics, 3, 1000)?.fill?.position).toBe(3)
  })

  it('fills across the measured widths in order and uses word cues only in word mode', () => {
    const feed = createMiniLyricsFeed()
    const sweep = feed.next(prefs, playback, lyrics, 2, 0)!.fill!
    const continuous = wordIntervals(sweep, [30, 10])
    expect(continuous.map(interval => wordProgress(interval, 3.5, false))).toEqual([0.5, 0])
    expect(continuous.map(interval => wordProgress(interval, 5.5, false))).toEqual([1, 0.5])
    const words = feed.next({ ...prefs, miniLyricsFillMode: 'words' }, playback, lyrics, 2, 0)!.fill!
    const timed = wordIntervals(words, [10, 30])
    expect(timed.map(interval => wordProgress(interval, 4, true))).toEqual([1, 0])
    expect(timed.map(interval => wordProgress(interval, 5, true))).toEqual([1, 1])
    const fallback = wordIntervals({ ...words, wordTimings: undefined }, [10, 30])
    expect(fallback[1].start).toBe(3)
  })

  it.each(['words', 'continuous'] as const)('updates theme fill without restarting a paused line in %s mode', mode => {
    const feed = createMiniLyricsFeed()
    const paused = { ...playback, isPlaying: false }
    const themed = { ...prefs, miniLyricsFillMode: mode, miniLyricsFillColorMode: 'theme' as const,
      miniLyricsOpacity: 0, miniLyricsFillOpacity: 90 }
    const solid = { kind: 'preset' as const, presetId: 'tempo-light' }
    const gradient = { kind: 'preset' as const, presetId: 'nebula-gradient' }
    const first = feed.next(themed, paused, lyrics, 3, 0, solid)!
    expect(first).toMatchObject({ opacity: 0, fill: { color: '#405caa', opacity: 90 } })
    expect(first.fill?.colorEnd).toBeUndefined()
    const next = feed.next(themed, paused, lyrics, 3, 100, gradient)!
    expect(next.lineId).toBe(first.lineId)
    expect(next.fill).toMatchObject({ color: '#8b5cf6', colorEnd: '#22d3ee', opacity: 90 })
    expect(feed.next(themed, paused, lyrics, 3, 200, gradient)).toBeUndefined()
    const manual = feed.next(prefs, paused, lyrics, 3, 300, gradient)!
    expect(manual.fill?.color).toBe(prefs.miniLyricsFillColor)
    expect(manual.fill?.colorEnd).toBeUndefined()
    expect(feed.next(prefs, paused, lyrics, 3, 400, solid)).toBeUndefined()
  })

  it('uses custom accent overrides for solid themes and both chosen stops for gradient themes', () => {
    const feed = createMiniLyricsFeed()
    const themed = { ...prefs, miniLyricsFillColorMode: 'theme' as const }
    const custom = { base: { accent: '#def', background: '#000', surface: '#111' }, overrides: { accent: '#abc' } }
    const solid = feed.next(themed, playback, lyrics, 3, 0, { kind: 'custom', custom })!
    expect(solid.fill?.color).toBe('#aabbcc')
    const gradient = feed.next(themed, playback, lyrics, 3, 0, {
      kind: 'custom', custom: { ...custom, gradientAnchors: { first: '#f80', second: '#0AF' } },
    })!
    expect(gradient.fill).toMatchObject({ color: '#ff8800', colorEnd: '#00aaff' })
  })

  it('does not send timing updates when fill is disabled', () => {
    const feed = createMiniLyricsFeed()
    const plain = { ...prefs, miniLyricsFillEnabled: false }
    expect(feed.next(plain, playback, lyrics, 2)?.fill).toBeUndefined()
    expect(feed.next(plain, playback, lyrics, 5)).toBeUndefined()
    expect(feed.next(prefs, playback, lyrics, 5)?.fill?.color).toBe(prefs.miniLyricsFillColor)
  })
})
