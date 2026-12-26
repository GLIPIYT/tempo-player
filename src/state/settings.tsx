import { defaultLayout, normalizeLayout, type Layout } from '../features/arrangement/model'
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ActiveTheme } from '../types/theme'
import { DEFAULT_EQUALIZER_SETTINGS, normalizeEqualizer, type EqualizerSettings } from '../audio/equalizer'

export type StartupPage = 'home' | 'library' | 'albums' | 'artists' | 'playlists'
export type BrandIconStyle = 'pulse' | 'orbit'
export type LyricProgressDirection = 'left-to-right' | 'right-to-left' | 'center-out'
export type LyricProgressColorMode = 'theme' | 'custom'
export type LyricMotionStyle = 'smooth' | 'accelerated'
export type LyricTextFillMode = 'continuous' | 'words'

const STARTUP_PAGES: StartupPage[] = ['home', 'library', 'albums', 'artists', 'playlists']

/** What the spectrum band above the player bar draws. */
export type VisualizerStyle = 'off' | 'bars' | 'wave' | 'line'

const VISUALIZER_STYLES: VisualizerStyle[] = ['off', 'bars', 'wave', 'line']

export interface VisualizerSettings {
  style: VisualizerStyle
  /** Bar count. The 64 incoming bins are interpolated up or down to this. */
  bars: number
  /** Peak amplitude in pixels. Does not change the band's own height. */
  heightPx: number
  /** Peak opacity, 10-100. */
  opacityPct: number
  /** 0 is twitchy, 100 is very smooth. */
  smoothing: number
  mirror: boolean
  /** Draw in the theme accent rather than the plain text colour. */
  useThemeColor: boolean
}

export interface LyricsVisualizerSettings extends VisualizerSettings {
  /** Adapt the spectrum colour to the current lyrics artwork. */
  useBackgroundColor: boolean
}

const DEFAULT_VISUALIZER_SETTINGS: VisualizerSettings = {
  style: 'bars',
  bars: 56,
  heightPx: 56,
  opacityPct: 80,
  smoothing: 45,
  mirror: false,
  useThemeColor: true,
}

export interface ProfileSettings {
  nickname: string | null
  avatarPath: string | null
  onboarded: boolean
}

export interface AppSettings {
  lang: 'ru' | 'en' | 'system'
  theme: ActiveTheme
  brandIconStyle: BrandIconStyle
  startupPage: StartupPage
  profile: ProfileSettings
  discord: {
    enabled: boolean
    clientId: string
    /** Pair lyric lines in Discord when their start times are closer than this. 0 disables pairing. */
    lyricStitchGapSec: number
  }
  lyrics: {
    cacheOnline: boolean
    searchCached: boolean
    capitalizeLines: boolean
    whiteTextInLightTheme: boolean
    /** Refine line timing from the audio signal without downloading a model. */
    vocalAnalysisEnabled: boolean
    /** Explicit opt-in to known-text word alignment; only used in word-fill mode. */
    whisperWordTimingsEnabled: boolean
    /** Enlarge the lyrics player pane when it is collapsed. */
    enlargeWhenCollapsed: boolean
    alignment: 'left' | 'center' | 'right'
    textSizePx: number
    fillEnabled: boolean
    motionStyle: LyricMotionStyle
    textFillMode: LyricTextFillMode
    progressDirection: LyricProgressDirection
    progressColorMode: LyricProgressColorMode
    progressColor: string
    progressOpacityPct: number
    progressThicknessPx: number
    progressClipToText: boolean
  }
  font: {
    family: string | null
    importedPath: string | null
    sizePx: number
    uiScalePct: number
  }
  background: {
    path: string | null
    dimPct: number
    blurPx: number
    snowfall: boolean
    snowOpacityPct: number
  }
  arrangement: Layout
  disc: {
    enabled: boolean
    ring: boolean
    style: Exclude<VisualizerStyle, 'off'>
    height: number
    smoothing: number
    theme: boolean
    gradient: boolean
    first: string
    second: string
  }
  player: {
    mode: 'horizontal' | 'floating' | 'vertical'
    width: number
    waveform: boolean
    cacheWaveforms: boolean
    companionEnabled: boolean
    /**
     * Player bar layout. `classic` is the original: progress fills its column
     * between the transport and the right-hand controls. `modern` moves the
     * transport to the middle and runs the progress line along the bar's top
     * edge.
     */
    barStyle: 'classic' | 'modern'
  }
  sidebar: {
    grouped: boolean
  }
  miniPlayer: {
    enabled: boolean
    autoShowOnTrackChange: boolean
    /** How long the mini player stays expanded after a track change. */
    autoShowDurationMs: number
    /** Keep the pill on screen instead of parking it above the top edge. */
    alwaysShowButton: boolean
    miniLyricsEnabled: boolean
    miniLyricsPosition: number
    miniLyricsSize: number
    miniLyricsOpacity: number
    miniLyricsTextColor: string
    miniLyricsGlow: number
    miniLyricsMotion: LyricMotionStyle
    miniLyricsFillEnabled: boolean
    miniLyricsFillMode: LyricTextFillMode
    miniLyricsFillColorMode: LyricProgressColorMode
    miniLyricsFillColor: string
    miniLyricsFillOpacity: number
    /** Head the card with "Now playing" for the first half of an automatic peek. */
    showNowPlaying: boolean
  }
  system: {
    /** Register Tempo as a login item so it starts with Windows. */
    autostart: boolean
    /** Closing the main window parks Tempo in the tray instead of quitting. */
    closeToTray: boolean
  }
  audio: {
    /** Level every track towards a common loudness using its measured gain. */
    normalize: boolean
    /** Seconds of overlap between tracks; 0 disables crossfade. */
    crossfadeSec: number
    /** Ten-band equalizer; it is bypassed for uncached cross-origin streams. */
    equalizer: EqualizerSettings
  }
  soundcloud: {
    /**
     * Download a track in full before starting it. Costs a wait on the first
     * play, but the track then comes off disk - same-origin, inside the audio
     * graph - instead of streaming past it.
     */
    cacheBeforePlay: boolean
    /** Remove cache files first created by My Flow after their playback ends. */
    temporaryFlowCache: boolean
    recommendationPreviewAnalysis: boolean
    mixSoundCloudIntoFlow: boolean
    flowMusicBrainz: boolean
    flowLanguage: 'auto' | 'rus' | 'eng' | 'all'
    flowLocalTracks: number
  }
  ytdlp: {
    /**
     * Path to a yt-dlp binary. Empty means "look on PATH".
     *
     * Deliberately not bundled: YouTube extraction breaks on YouTube's
     * schedule, and yt-dlp answers within days. Shipping our own copy would
     * mean a new release of this app every time, plus a Python runtime and a
     * JS runtime to go with it.
     */
    path: string
  }
  visualizer: VisualizerSettings
  lyricsVisualizer: LyricsVisualizerSettings
}

export const defaultSettings: AppSettings = {
  lang: 'system',
  theme: { kind: 'preset', presetId: 'tempo' },
  brandIconStyle: 'pulse',
  startupPage: 'home',
  profile: { nickname: null, avatarPath: null, onboarded: false },
  discord: { enabled: false, clientId: '1543766505295183904', lyricStitchGapSec: 2 },
  lyrics: {
    cacheOnline: true,
    searchCached: false,
    capitalizeLines: true,
    whiteTextInLightTheme: false,
    vocalAnalysisEnabled: true,
    whisperWordTimingsEnabled: false,
    enlargeWhenCollapsed: true,
    alignment: 'left',
    textSizePx: 21,
    fillEnabled: true,
    motionStyle: 'smooth',
    textFillMode: 'continuous',
    progressDirection: 'left-to-right',
    progressColorMode: 'theme',
    progressColor: '#ffffff',
    progressOpacityPct: 35,
    progressThicknessPx: 1.5,
    progressClipToText: true,
  },
  font: { family: null, importedPath: null, sizePx: 13, uiScalePct: 100 },
  background: { path: null, dimPct: 45, blurPx: 0, snowfall: false, snowOpacityPct: 55 },
  arrangement: defaultLayout,
  disc: { enabled: false, ring: true, style: 'bars', height: 65, smoothing: 54, theme: true, gradient: true, first: '#f69078', second: '#a892ff' },
  player: { mode: 'horizontal', width: 314, waveform: false, cacheWaveforms: false, companionEnabled: false, barStyle: 'classic' },
  sidebar: { grouped: true },
  // off by default: an always-on-top window appearing unprompted after an
  // update is worse than a feature nobody notices
  miniPlayer: {
    enabled: false,
    autoShowOnTrackChange: true,
    autoShowDurationMs: 3000,
    alwaysShowButton: false,
    miniLyricsEnabled: false,
    miniLyricsPosition: 1,
    miniLyricsSize: 23,
    miniLyricsOpacity: 95,
    miniLyricsTextColor: '#ffffff',
    miniLyricsGlow: 65,
    miniLyricsMotion: 'smooth',
    miniLyricsFillEnabled: false,
    miniLyricsFillMode: 'continuous',
    miniLyricsFillColorMode: 'custom',
    miniLyricsFillColor: '#50e6cf',
    miniLyricsFillOpacity: 100,
    showNowPlaying: true,
  },
  system: { autostart: false, closeToTray: false },
  audio: { normalize: false, crossfadeSec: 0, equalizer: DEFAULT_EQUALIZER_SETTINGS },
  // off by default: streaming starts immediately, which is what most people
  // expect from a search result
  soundcloud: { cacheBeforePlay: false, temporaryFlowCache: false, recommendationPreviewAnalysis: false, mixSoundCloudIntoFlow: true, flowLocalTracks: 2, flowMusicBrainz: true, flowLanguage: 'auto' },
  // Empty by default: most people already have yt-dlp on PATH, and asking for
  // a path before anything works would be a poor first impression.
  ytdlp: { path: '' },
  // On by default: the band is the whole point of the setting, and it only
  // ever routes the same-origin channel - the same thing normalisation does.
  visualizer: { ...DEFAULT_VISUALIZER_SETTINGS },
  lyricsVisualizer: { ...DEFAULT_VISUALIZER_SETTINGS, useBackgroundColor: false },
}

const MINI_SHOW_MS_MIN = 1000
const MINI_SHOW_MS_MAX = 15000

export function clampMiniShowMs(value: number): number {
  if (!Number.isFinite(value)) return defaultSettings.miniPlayer.autoShowDurationMs
  return Math.max(MINI_SHOW_MS_MIN, Math.min(MINI_SHOW_MS_MAX, Math.round(value)))
}

export function clampDiscordStitchGap(value: unknown): number {
  const fallback = defaultSettings.discord.lyricStitchGapSec
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.round(Math.max(0, Math.min(5, value)) / 0.25) * 0.25
}

const LYRIC_PROGRESS_DIRECTIONS: LyricProgressDirection[] = ['left-to-right', 'right-to-left', 'center-out']
const LYRIC_PROGRESS_COLOR_MODES: LyricProgressColorMode[] = ['theme', 'custom']

function clampLyricNumber(value: unknown, min: number, max: number, step: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  const clamped = Math.max(min, Math.min(max, value))
  return Math.round((clamped - min) / step) * step + min
}

function normalizeLyricColor(value: unknown, fallback = defaultSettings.lyrics.progressColor): string {
  if (typeof value !== 'string') return fallback
  const hex = value.trim().match(/^#([\da-f]{3}|[\da-f]{6})$/i)?.[1]
  if (!hex) return fallback
  const expanded = hex.length === 3 ? [...hex].map(char => char + char).join('') : hex
  return `#${expanded.toLowerCase()}`
}

function normalizeLyrics(value: Partial<AppSettings['lyrics']>): AppSettings['lyrics'] {
  const base = defaultSettings.lyrics
  const stored = { ...value } as Partial<AppSettings['lyrics']> & { deepAnalysisEnabled?: unknown }
  // Ignore the old hardware-selected model preference. It must never opt
  // existing users into downloading or running Whisper.
  delete stored.deepAnalysisEnabled
  return {
    ...base,
    ...stored,
    searchCached: stored.searchCached === true,
    capitalizeLines: stored.capitalizeLines !== false,
    whiteTextInLightTheme: stored.whiteTextInLightTheme === true,
    alignment: value.alignment === 'center' || value.alignment === 'right' ? value.alignment : 'left',
    vocalAnalysisEnabled: typeof stored.vocalAnalysisEnabled === 'boolean'
      ? stored.vocalAnalysisEnabled : base.vocalAnalysisEnabled,
    whisperWordTimingsEnabled: typeof stored.whisperWordTimingsEnabled === 'boolean'
      ? stored.whisperWordTimingsEnabled : base.whisperWordTimingsEnabled,
    enlargeWhenCollapsed: typeof stored.enlargeWhenCollapsed === 'boolean'
      ? stored.enlargeWhenCollapsed : base.enlargeWhenCollapsed,
    textSizePx: clampLyricNumber(value.textSizePx, 16, 40, 1, base.textSizePx),
    fillEnabled: typeof value.fillEnabled === 'boolean' ? value.fillEnabled : base.fillEnabled,
    motionStyle: value.motionStyle === 'accelerated' ? 'accelerated' : 'smooth',
    textFillMode: value.textFillMode === 'words' ? 'words' : 'continuous',
    progressDirection: LYRIC_PROGRESS_DIRECTIONS.includes(value.progressDirection as LyricProgressDirection)
      ? value.progressDirection as LyricProgressDirection : base.progressDirection,
    progressColorMode: LYRIC_PROGRESS_COLOR_MODES.includes(value.progressColorMode as LyricProgressColorMode)
      ? value.progressColorMode as LyricProgressColorMode : base.progressColorMode,
    progressColor: normalizeLyricColor(value.progressColor),
    progressOpacityPct: clampLyricNumber(value.progressOpacityPct, 5, 100, 1, base.progressOpacityPct),
    progressThicknessPx: clampLyricNumber(value.progressThicknessPx, 1, 6, 0.5, base.progressThicknessPx),
    progressClipToText: typeof value.progressClipToText === 'boolean'
      ? value.progressClipToText : base.progressClipToText,
  }
}

export const VISUALIZER_BARS_MIN = 8
export const VISUALIZER_BARS_MAX = 192
export const LYRICS_VISUALIZER_BARS_MAX = 288
export const LYRICS_VISUALIZER_HEIGHT_MAX = 240
const VIZ_BARS_RANGE = [VISUALIZER_BARS_MIN, VISUALIZER_BARS_MAX] as const
const LYRICS_VIZ_BARS_RANGE = [VISUALIZER_BARS_MIN, LYRICS_VISUALIZER_BARS_MAX] as const
const VIZ_HEIGHT_RANGE = [24, 160] as const
const VIZ_OPACITY_RANGE = [10, 100] as const
const VIZ_SMOOTHING_RANGE = [0, 100] as const

function clampInt(value: unknown, [min, max]: readonly [number, number], fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.max(min, Math.min(max, Math.round(value)))
}

/**
 * Normalises the visualiser block. The values come from localStorage and can
 * be anything at all, and the canvas trusts them - clamping on the way in is
 * cheaper than defending in the render loop.
 */
function clampVisualizerFields(
  value: Partial<VisualizerSettings>,
  barsRange: readonly [number, number],
  base: VisualizerSettings,
  heightRange: readonly [number, number] = VIZ_HEIGHT_RANGE,
): VisualizerSettings {
  return {
    style: VISUALIZER_STYLES.includes(value.style as VisualizerStyle)
      ? (value.style as VisualizerStyle)
      : base.style,
    bars: clampInt(value.bars, barsRange, base.bars),
    heightPx: clampInt(value.heightPx, heightRange, base.heightPx),
    opacityPct: clampInt(value.opacityPct, VIZ_OPACITY_RANGE, base.opacityPct),
    smoothing: clampInt(value.smoothing, VIZ_SMOOTHING_RANGE, base.smoothing),
    mirror: value.mirror === true,
    useThemeColor: value.useThemeColor !== false,
  }
}

export function clampVisualizer(value: Partial<AppSettings['visualizer']>): AppSettings['visualizer'] {
  return clampVisualizerFields(value, VIZ_BARS_RANGE, defaultSettings.visualizer)
}

export function clampLyricsVisualizer(
  value: Partial<AppSettings['lyricsVisualizer']>,
): AppSettings['lyricsVisualizer'] {
  const base = defaultSettings.lyricsVisualizer
  const useBackgroundColor = value.useBackgroundColor === true
  return {
    ...clampVisualizerFields(value, LYRICS_VIZ_BARS_RANGE, base, [24, LYRICS_VISUALIZER_HEIGHT_MAX]),
    useThemeColor: useBackgroundColor ? false : value.useThemeColor !== false,
    useBackgroundColor,
  }
}

const STORAGE_KEY = 'tempo.settings.v1'

type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? Partial<T[K]> : T[K] }

type SettingsPatch = Omit<DeepPartial<AppSettings>, 'theme'> & { theme?: ActiveTheme }

export function normalizeDisc(value: Partial<AppSettings['disc']>): AppSettings['disc'] {
  const base = defaultSettings.disc
  const color = (hex: unknown, fallback: string) => typeof hex === 'string' && /^#[\da-f]{6}$/i.test(hex) ? hex : fallback
  return {
    enabled: value.enabled === true,
    ring: value.ring !== false,
    style: value.style === 'wave' || value.style === 'line' ? value.style : 'bars',
    height: clampInt(value.height, [5, 100], base.height),
    smoothing: clampInt(value.smoothing, [0, 100], base.smoothing),
    theme: value.theme !== false,
    gradient: value.gradient !== false,
    first: color(value.first, base.first),
    second: color(value.second, base.second),
  }
}

function normalizeMini(value: AppSettings['miniPlayer']): AppSettings['miniPlayer'] {
  const base = defaultSettings.miniPlayer
  return {
    ...value,
    miniLyricsEnabled: value.miniLyricsEnabled === true,
    miniLyricsPosition: clampInt(value.miniLyricsPosition, [0, 8], base.miniLyricsPosition),
    miniLyricsSize: clampInt(value.miniLyricsSize, [14, 36], base.miniLyricsSize),
    miniLyricsOpacity: clampInt(value.miniLyricsOpacity, [0, 100], base.miniLyricsOpacity),
    miniLyricsTextColor: normalizeLyricColor(value.miniLyricsTextColor, base.miniLyricsTextColor),
    miniLyricsGlow: clampInt(value.miniLyricsGlow, [0, 100], base.miniLyricsGlow),
    miniLyricsMotion: value.miniLyricsMotion === 'accelerated' ? 'accelerated' : 'smooth',
    miniLyricsFillEnabled: value.miniLyricsFillEnabled === true,
    miniLyricsFillMode: value.miniLyricsFillMode === 'words' ? 'words' : 'continuous',
    miniLyricsFillColorMode: value.miniLyricsFillColorMode === 'theme' ? 'theme' : 'custom',
    miniLyricsFillColor: normalizeLyricColor(value.miniLyricsFillColor, base.miniLyricsFillColor),
    miniLyricsFillOpacity: clampInt(value.miniLyricsFillOpacity, [5, 100], base.miniLyricsFillOpacity),
    autoShowDurationMs: clampMiniShowMs(value.autoShowDurationMs),
  }
}

function normalizePlayer(value: AppSettings['player']): AppSettings['player'] {
  return {
    ...value,
    mode: value.mode === 'vertical' || value.mode === 'floating' ? value.mode : 'horizontal',
    width: clampInt(value.width, [254, 460], defaultSettings.player.width),
    cacheWaveforms: value.cacheWaveforms === true,
    companionEnabled: value.companionEnabled === true,
  }
}

function normalizeBackground(background: AppSettings['background']): AppSettings['background'] {
  const opacity = background.snowOpacityPct
  return {
    ...background,
    snowfall: background.snowfall === true,
    snowOpacityPct: Number.isFinite(opacity) ? Math.min(100, Math.max(0, Math.round(opacity))) : defaultSettings.background.snowOpacityPct,
  }
}

/**
 * The current settings, mirrored at module level for the handful of places
 * that are not components - the player's track resolution and the provider
 * registry. They run outside React, and threading a settings object down
 * through the whole player to reach one string would be worse than this.
 */
let currentSettings: AppSettings = defaultSettings

export function getSettings(): AppSettings {
  return currentSettings
}

export function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return defaultSettings
    const parsed = JSON.parse(raw) as SettingsPatch
    return {
      ...defaultSettings,
      ...parsed,
      startupPage: STARTUP_PAGES.includes(parsed.startupPage as StartupPage)
        ? (parsed.startupPage as StartupPage)
        : defaultSettings.startupPage,
      brandIconStyle: parsed.brandIconStyle === 'orbit' ? 'orbit' : 'pulse',
      profile: { ...defaultSettings.profile, ...parsed.profile },
      discord: {
        ...defaultSettings.discord,
        ...parsed.discord,
        lyricStitchGapSec: clampDiscordStitchGap(parsed.discord?.lyricStitchGapSec),
        // The application ID is built into Tempo. Ignore stale custom IDs
        // left in settings by older versions where the field was editable.
        clientId: defaultSettings.discord.clientId,
      },
      lyrics: normalizeLyrics(parsed.lyrics ?? {}),
      font: { ...defaultSettings.font, ...parsed.font },
      background: normalizeBackground({ ...defaultSettings.background, ...parsed.background }),
      arrangement: normalizeLayout(parsed.arrangement),
      disc: normalizeDisc(parsed.disc ?? {}),
      player: normalizePlayer({ ...defaultSettings.player, ...parsed.player }),
      sidebar: { ...defaultSettings.sidebar, ...parsed.sidebar },
      miniPlayer: normalizeMini({ ...defaultSettings.miniPlayer, ...parsed.miniPlayer }),
      system: { ...defaultSettings.system, ...parsed.system },
      audio: {
        ...defaultSettings.audio,
        ...parsed.audio,
        equalizer: normalizeEqualizer(parsed.audio?.equalizer),
      },
      soundcloud: {
        cacheBeforePlay: parsed.soundcloud?.cacheBeforePlay ?? defaultSettings.soundcloud.cacheBeforePlay,
        temporaryFlowCache: parsed.soundcloud?.temporaryFlowCache === true,
        recommendationPreviewAnalysis: parsed.soundcloud?.recommendationPreviewAnalysis === true,
        mixSoundCloudIntoFlow: parsed.soundcloud?.mixSoundCloudIntoFlow !== false,
        flowMusicBrainz: parsed.soundcloud?.flowMusicBrainz !== false,
        flowLanguage: parsed.soundcloud?.flowLanguage === 'rus' || parsed.soundcloud?.flowLanguage === 'eng'
          || parsed.soundcloud?.flowLanguage === 'all' ? parsed.soundcloud.flowLanguage : 'auto',
        flowLocalTracks: clampInt(parsed.soundcloud?.flowLocalTracks, [0, 10], 2),
      },
      ytdlp: { ...defaultSettings.ytdlp, ...parsed.ytdlp },
      visualizer: clampVisualizer(parsed.visualizer ?? {}),
      // Seed the first lyrics-specific configuration from the current player
      // visualiser, then persist it independently on the next settings write.
      lyricsVisualizer: clampLyricsVisualizer({ ...parsed.visualizer, ...parsed.lyricsVisualizer }),
    }
  } catch {
    return defaultSettings
  }
}

interface SettingsApi {
  settings: AppSettings
  update: (patch: SettingsPatch) => void
  resetAppearance: () => void
}

const SettingsContext = createContext<SettingsApi | null>(null)

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<AppSettings>(loadSettings)
  const previousPreviewSetting = useRef(settings.soundcloud.recommendationPreviewAnalysis)

  // Restore saved opt-outs before a child starts any background lookups.
  useLayoutEffect(() => {
    currentSettings = settings
  }, [settings])

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(settings))
    } catch {
      /* storage full or unavailable */
    }
    if (previousPreviewSetting.current !== settings.soundcloud.recommendationPreviewAnalysis) {
      previousPreviewSetting.current = settings.soundcloud.recommendationPreviewAnalysis
      window.dispatchEvent(new CustomEvent('tempo:recommendation-preview-setting', { detail: { enabled: previousPreviewSetting.current } }))
    }
  }, [settings])

  const update = useCallback((patch: SettingsPatch) => {
    setSettings((prev) => ({
      ...prev,
      ...patch,
      profile: { ...prev.profile, ...patch.profile },
      discord: {
        ...prev.discord,
        ...patch.discord,
        lyricStitchGapSec: clampDiscordStitchGap(
          patch.discord?.lyricStitchGapSec ?? prev.discord.lyricStitchGapSec,
        ),
      },
      lyrics: normalizeLyrics({ ...prev.lyrics, ...patch.lyrics }),
      font: { ...prev.font, ...patch.font },
      background: patch.background ? normalizeBackground({ ...prev.background, ...patch.background }) : prev.background,
      arrangement: patch.arrangement ? normalizeLayout({ ...prev.arrangement, ...patch.arrangement }) : prev.arrangement,
      disc: patch.disc ? normalizeDisc({ ...prev.disc, ...patch.disc }) : prev.disc,
      player: patch.player ? normalizePlayer({ ...prev.player, ...patch.player }) : prev.player,
      sidebar: { ...prev.sidebar, ...patch.sidebar },
      miniPlayer: patch.miniPlayer ? normalizeMini({ ...prev.miniPlayer, ...patch.miniPlayer }) : prev.miniPlayer,
      system: { ...prev.system, ...patch.system },
      audio: {
        ...prev.audio,
        ...patch.audio,
        equalizer: patch.audio?.equalizer
          ? normalizeEqualizer({ ...prev.audio.equalizer, ...patch.audio.equalizer })
          : prev.audio.equalizer,
      },
      soundcloud: { ...prev.soundcloud, ...patch.soundcloud },
      ytdlp: { ...prev.ytdlp, ...patch.ytdlp },
      visualizer: clampVisualizer({ ...prev.visualizer, ...patch.visualizer }),
      lyricsVisualizer: clampLyricsVisualizer({ ...prev.lyricsVisualizer, ...patch.lyricsVisualizer }),
    }))
  }, [])

  const resetAppearance = useCallback(() => {
    setSettings((prev) => ({
      ...prev,
      theme: defaultSettings.theme,
    }))
  }, [])

  const value = useMemo(() => ({ settings, update, resetAppearance }), [settings, update, resetAppearance])

  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>
}

export function useSettings(): SettingsApi {
  const ctx = useContext(SettingsContext)
  if (!ctx) throw new Error('useSettings used outside SettingsProvider')
  return ctx
}
