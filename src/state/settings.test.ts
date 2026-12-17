import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clampLyricsVisualizer,
  clampMiniShowMs,
  clampVisualizer,
  defaultSettings,
  LYRICS_VISUALIZER_BARS_MAX,
  loadSettings,
} from './settings'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('player layout and lyrics settings', () => {
  it('enables MusicBrainz on first use and upgrade, while retaining a saved opt-out', () => {
    for (const [raw, enabled] of [[null, true], ['{}', true], ['{"soundcloud":{}}', true],
      ['{"soundcloud":{"flowMusicBrainz":false}}', false], ['{"soundcloud":{"flowMusicBrainz":true}}', true]] as const) {
      vi.stubGlobal('localStorage', { getItem: () => raw })
      expect(loadSettings().soundcloud.flowMusicBrainz).toBe(enabled)
    }
  })

  it('enables SoundCloud by default, respects opt-out and keeps existing profiles onboarded', () => {
    for (const value of [undefined, 'true', false, true]) {
      vi.stubGlobal('localStorage', { getItem: () => JSON.stringify({
        profile: { onboarded: true, nickname: 'Юля' }, soundcloud: { mixSoundCloudIntoFlow: value },
      }) })
      const settings = loadSettings()
      expect(settings.soundcloud.mixSoundCloudIntoFlow).toBe(value !== false)
      expect(settings.soundcloud.flowLocalTracks).toBe(2)
      expect(settings.profile.onboarded).toBe(true)
    }
  })

  it('keeps the existing horizontal style when upgrading older preferences', () => {
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify({ player: { barStyle: 'modern', waveform: true } }) })
    const saved = loadSettings()
    expect(saved.player).toMatchObject({ mode: 'horizontal', barStyle: 'modern', waveform: true })
    expect(saved.disc.enabled).toBe(false)
    expect(saved.miniPlayer.miniLyricsEnabled).toBe(false)
  })

  it('keeps desktop highlighting independent from the lyrics page and validates its preferences', () => {
    const load = (miniPlayer: unknown) => {
      vi.stubGlobal('localStorage', { getItem: () => JSON.stringify({ miniPlayer }) })
      return loadSettings()
    }
    expect(load({}).miniPlayer.miniLyricsFillEnabled).toBe(false)
    expect(load({ miniLyricsFillColor: '#123456' }).miniPlayer.miniLyricsFillColorMode).toBe('custom')
    expect(load({ miniLyricsFillColorMode: 'invalid' }).miniPlayer.miniLyricsFillColorMode).toBe('custom')
    expect(load({ miniLyricsFillColorMode: 'theme', miniLyricsFillColor: '#123456' }).miniPlayer)
      .toMatchObject({ miniLyricsFillColorMode: 'theme', miniLyricsFillColor: '#123456' })
    const saved = load({ miniLyricsMotion: 'accelerated', miniLyricsFillEnabled: true, miniLyricsFillMode: 'words',
      miniLyricsFillColor: '#CcF', miniLyricsFillOpacity: 64 })
    expect(saved.miniPlayer).toMatchObject({ miniLyricsMotion: 'accelerated', miniLyricsFillEnabled: true,
      miniLyricsFillMode: 'words', miniLyricsFillColor: '#ccccff', miniLyricsFillOpacity: 64 })
    expect(saved.lyrics).toEqual(defaultSettings.lyrics)
    expect(load({ miniLyricsFillColor: 'wrong', miniLyricsFillOpacity: 130, miniLyricsFillMode: 'invalid' }).miniPlayer)
      .toMatchObject({ miniLyricsFillColor: defaultSettings.miniPlayer.miniLyricsFillColor,
        miniLyricsFillOpacity: 100, miniLyricsFillMode: 'continuous' })
  })

  it('persists and validates mini lyrics text color, glow, and opacity independently', () => {
    const loadMini = (miniPlayer: unknown) => {
      vi.stubGlobal('localStorage', { getItem: () => JSON.stringify({ miniPlayer }) })
      return loadSettings().miniPlayer
    }
    expect(defaultSettings.miniPlayer).toMatchObject({ miniLyricsTextColor: '#ffffff', miniLyricsGlow: 65 })
    expect(loadMini({ miniLyricsTextColor: '#AbC', miniLyricsGlow: 0, miniLyricsOpacity: 0 }))
      .toMatchObject({ miniLyricsTextColor: '#aabbcc', miniLyricsGlow: 0, miniLyricsOpacity: 0 })
    expect(loadMini({ miniLyricsTextColor: 'bad', miniLyricsGlow: 150, miniLyricsOpacity: 150 }))
      .toMatchObject({ miniLyricsTextColor: '#ffffff', miniLyricsGlow: 100, miniLyricsOpacity: 100 })
    expect(loadMini({ miniLyricsGlow: -1, miniLyricsOpacity: -1 }))
      .toMatchObject({ miniLyricsGlow: 0, miniLyricsOpacity: 0 })
  })

  it('restores a vertical player and vinyl without accepting invalid dimensions or colors', () => {
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify({
      player: { mode: 'vertical', width: 999 },
      disc: { enabled: true, style: 'wave', theme: false, first: 'none', second: '#ffeecc', height: 0 },
      miniPlayer: { enabled: true, miniLyricsEnabled: true, miniLyricsSize: 50, miniLyricsPosition: 8 },
    }) })
    const saved = loadSettings()
    expect(saved.player).toMatchObject({ mode: 'vertical', width: 460 })
    expect(saved.disc).toMatchObject({ enabled: true, ring: true, style: 'wave', first: defaultSettings.disc.first, second: '#ffeecc', height: 5 })
    expect(saved.miniPlayer).toMatchObject({ miniLyricsEnabled: true, miniLyricsSize: 36, miniLyricsPosition: 8 })
  })
})

describe('persisted lyrics analysis preferences', () => {
  function loadLyrics(value: unknown) {
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify(value) })
    return loadSettings().lyrics
  }

  it('keeps cached-text search opt-in and preserves the capitalization choice', () => {
    expect(loadLyrics({ lyrics: {} }).searchCached).toBe(false)
    expect(loadLyrics({ lyrics: {} }).capitalizeLines).toBe(true)
    expect(loadLyrics({ lyrics: { searchCached: true, capitalizeLines: false } }).searchCached).toBe(true)
    expect(loadLyrics({ lyrics: { searchCached: true, capitalizeLines: false } }).capitalizeLines).toBe(false)
  })

  it('defaults to vocal timing and keeps Whisper opt-in for new and existing settings', () => {
    expect(defaultSettings.lyrics.vocalAnalysisEnabled).toBe(true)
    expect(defaultSettings.lyrics.whisperWordTimingsEnabled).toBe(false)
    expect(loadLyrics({ lyrics: { cacheOnline: false } }).vocalAnalysisEnabled).toBe(true)
    expect(loadLyrics({ lyrics: { cacheOnline: false } }).whisperWordTimingsEnabled).toBe(false)
    vi.stubGlobal('localStorage', { getItem: () => null })
    expect(loadSettings().lyrics.vocalAnalysisEnabled).toBe(true)
    expect(loadSettings().lyrics.whisperWordTimingsEnabled).toBe(false)
  })

  it('enlarges the lyrics player pane by default and preserves an explicit opt-out', () => {
    expect(defaultSettings.lyrics.enlargeWhenCollapsed).toBe(true)
    expect(loadLyrics({ lyrics: {} }).enlargeWhenCollapsed).toBe(true)
    expect(loadLyrics({ lyrics: { enlargeWhenCollapsed: false } }).enlargeWhenCollapsed).toBe(false)
    expect(loadLyrics({ lyrics: { enlargeWhenCollapsed: 'no' as never } }).enlargeWhenCollapsed).toBe(true)
  })

  it.each([true, false])('preserves an explicit vocal timing preference of %s', value => {
    expect(loadLyrics({ lyrics: { vocalAnalysisEnabled: value } }).vocalAnalysisEnabled).toBe(value)
  })

  it.each([true, false])('preserves an explicit Whisper preference of %s', value => {
    expect(loadLyrics({ lyrics: { whisperWordTimingsEnabled: value } }).whisperWordTimingsEnabled).toBe(value)
  })

  it.each([null, 'true', 'false', 0, 1, {}, []])('uses defaults for invalid saved preferences %j', value => {
    const lyrics = loadLyrics({ lyrics: { vocalAnalysisEnabled: value, whisperWordTimingsEnabled: value } })
    expect(lyrics.vocalAnalysisEnabled).toBe(true)
    expect(lyrics.whisperWordTimingsEnabled).toBe(false)
  })

  it('ignores the legacy hardware-selected model setting without opting into Whisper', () => {
    const lyrics = loadLyrics({ lyrics: { deepAnalysisEnabled: true } })
    expect(lyrics.whisperWordTimingsEnabled).toBe(false)
    expect('deepAnalysisEnabled' in lyrics).toBe(false)
  })

  it('keeps an explicit Whisper opt-out when loading a legacy enabled preference', () => {
    expect(loadLyrics({ lyrics: { deepAnalysisEnabled: true, whisperWordTimingsEnabled: false } })
      .whisperWordTimingsEnabled).toBe(false)
  })
})

describe('player companion setting', () => {
  function loadPlayer(value: unknown) {
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify(value) })
    return loadSettings().player
  }

  it('defaults to off for existing settings without the preference', () => {
    expect(defaultSettings.player.companionEnabled).toBe(false)
    expect(loadPlayer({ player: { waveform: true } }).companionEnabled).toBe(false)
  })

  it.each([true, false])('preserves an explicit saved %s', value => {
    expect(loadPlayer({ player: { companionEnabled: value } }).companionEnabled).toBe(value)
  })

  it.each(['true', 1, null])('treats invalid saved %j as disabled', value => {
    expect(loadPlayer({ player: { companionEnabled: value } }).companionEnabled).toBe(false)
  })
})

describe('persisted waveform cache preference', () => {
  function loadPlayer(value: unknown) {
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify(value) })
    return loadSettings().player
  }

  it('keeps the disk cache opt-in for new and legacy settings', () => {
    expect(defaultSettings.player.cacheWaveforms).toBe(false)
    expect(loadPlayer({ player: { waveform: true } }).cacheWaveforms).toBe(false)
  })

  it('preserves only an explicit saved opt-in', () => {
    expect(loadPlayer({ player: { cacheWaveforms: true } }).cacheWaveforms).toBe(true)
    expect(loadPlayer({ player: { cacheWaveforms: 'true' } }).cacheWaveforms).toBe(false)
  })
})

describe('clampVisualizer', () => {
  it('falls back to the defaults for an empty block', () => {
    expect(clampVisualizer({})).toEqual(defaultSettings.visualizer)
  })

  it('rejects an unknown style rather than letting it reach the renderer', () => {
    expect(clampVisualizer({ style: 'squiggle' as never }).style).toBe(defaultSettings.visualizer.style)
    expect(clampVisualizer({ style: 'wave' }).style).toBe('wave')
    expect(clampVisualizer({ style: 'off' }).style).toBe('off')
  })

  it('holds every slider inside its range', () => {
    expect(clampVisualizer({ bars: 9999 }).bars).toBe(192)
    expect(clampVisualizer({ bars: 1 }).bars).toBe(8)
    expect(clampVisualizer({ heightPx: 9999 }).heightPx).toBe(160)
    expect(clampVisualizer({ heightPx: 0 }).heightPx).toBe(24)
    expect(clampVisualizer({ opacityPct: 999 }).opacityPct).toBe(100)
    expect(clampVisualizer({ opacityPct: 0 }).opacityPct).toBe(10)
    expect(clampVisualizer({ smoothing: 999 }).smoothing).toBe(100)
    expect(clampVisualizer({ smoothing: -5 }).smoothing).toBe(0)
  })

  it('rounds, and falls back for values that are not numbers at all', () => {
    expect(clampVisualizer({ bars: 55.6 }).bars).toBe(56)
    expect(clampVisualizer({ bars: Number.NaN }).bars).toBe(defaultSettings.visualizer.bars)
    expect(clampVisualizer({ bars: 'lots' as never }).bars).toBe(defaultSettings.visualizer.bars)
  })

  it('treats mirror as opt-in and the theme colour as opt-out', () => {
    expect(clampVisualizer({}).mirror).toBe(false)
    expect(clampVisualizer({ mirror: true }).mirror).toBe(true)
    expect(clampVisualizer({ mirror: 'yes' as never }).mirror).toBe(false)
    expect(clampVisualizer({}).useThemeColor).toBe(true)
    expect(clampVisualizer({ useThemeColor: false }).useThemeColor).toBe(false)
  })
})

describe('lyrics visualizer settings', () => {
  function loadVisualizer(value: unknown) {
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify(value) })
    return loadSettings()
  }

  it('starts from the player visualizer defaults with a mutually exclusive theme-color mode', () => {
    expect(defaultSettings.lyricsVisualizer).toEqual({
      ...defaultSettings.visualizer,
      useBackgroundColor: false,
    })
    expect(loadVisualizer({}).lyricsVisualizer).toEqual(defaultSettings.lyricsVisualizer)
  })

  it('migrates the current player visualizer once and then honors independent lyrics values', () => {
    const migrated = loadVisualizer({ visualizer: { style: 'wave', bars: 180, mirror: true } })
    expect(migrated.lyricsVisualizer).toMatchObject({ style: 'wave', bars: 180, mirror: true, useThemeColor: true, useBackgroundColor: false })

    const independent = loadVisualizer({
      visualizer: { style: 'wave', bars: 180 },
      lyricsVisualizer: { style: 'line', bars: 250, useBackgroundColor: false },
    })
    expect(independent.lyricsVisualizer).toMatchObject({ style: 'line', bars: 250, useBackgroundColor: false })
  })

  it('allows 288 lyrics bars without increasing the player visualizer limit', () => {
    expect(LYRICS_VISUALIZER_BARS_MAX).toBe(288)
    expect(clampLyricsVisualizer({ bars: 999 }).bars).toBe(288)
    expect(clampLyricsVisualizer({ bars: 1 }).bars).toBe(8)
    expect(clampVisualizer({ bars: 999 }).bars).toBe(192)
    expect(clampLyricsVisualizer({ useBackgroundColor: true }).useThemeColor).toBe(false)
    expect(clampLyricsVisualizer({ useThemeColor: true, useBackgroundColor: true })).toMatchObject({ useThemeColor: false, useBackgroundColor: true })
    expect(clampLyricsVisualizer({ useThemeColor: true, useBackgroundColor: false })).toMatchObject({ useThemeColor: true, useBackgroundColor: false })
    expect(clampLyricsVisualizer({ useBackgroundColor: 'true' as never }).useBackgroundColor).toBe(false)
  })

  it('persists the taller lyrics-only amplitude without widening the player range', () => {
    expect(clampLyricsVisualizer({ heightPx: 240 }).heightPx).toBe(240)
    expect(clampLyricsVisualizer({ heightPx: 999 }).heightPx).toBe(240)
    expect(clampVisualizer({ heightPx: 240 }).heightPx).toBe(160)
    expect(loadVisualizer({ lyricsVisualizer: { heightPx: 224 } }).lyricsVisualizer.heightPx).toBe(224)
  })
})

describe('clampMiniShowMs', () => {
  it('holds the mini player peek between one and fifteen seconds', () => {
    expect(clampMiniShowMs(1)).toBe(1000)
    expect(clampMiniShowMs(999_999)).toBe(15000)
  })

  it('falls back for anything unusable', () => {
    expect(clampMiniShowMs(Number.NaN)).toBe(defaultSettings.miniPlayer.autoShowDurationMs)
  })
})
