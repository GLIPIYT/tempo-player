import { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react'
import { convertFileSrc } from '@tauri-apps/api/core'
import { ChevronRight, MicVocal, Pause, Pencil, Pin, Play, Search, SkipBack, SkipForward, Volume2, VolumeX, X } from 'lucide-react'
import type { CSSProperties } from 'react'
import { usePlayerActions, usePlayerField } from '../../player'
import PlaybackRange from '../../components/common/PlaybackRange'
import { playerContext } from '../../player/usePlayer'
import { playerController } from '../../player/controller'
import { getNativePlayerController, isNativePlayback } from '../../player/nativeController'
import { useT } from '../../i18n'
import { useSettings } from '../../state/settings'
import Cover from '../../components/common/Cover'
import VinylSpectrum from '../../components/player/VinylSpectrum'
import LyricsVisualizer from '../../components/player/LyricsVisualizer'
import ArtistLinks from '../../components/common/ArtistLinks'
import { fmtTime } from '../../utils/format'
import { api } from '../../api/client'
import dancingCat from '../../assets/companions/dancing-cat.gif'
import type { LyricsEditedVersion, LyricsOverride, LrclibPublishRequest } from '../../types/models'
import { EmbeddedTagsLyricsProvider } from './embeddedProvider'
import { fetchOnlineLyricsCandidates } from './onlineProvider'
import type { LyricsCandidate } from './onlineProvider'
import type { LyricsResult } from './types'
import { formatLrc, shiftLyricsLines } from './lrc'
import { lyricSourceKey, lyricsService } from './lyricsService'
import {
  LYRICS_RATE_MAX,
  LYRICS_RATE_MIN,
  LYRICS_RATE_INPUT_STEP,
  lyricsRateStorageKey,
  normalizeLyricsRate,
  readLyricsRate,
  stepLyricsRate,
  writeLyricsRate,
} from './lyricsRate'
import { activeOverrideDocument, candidatePlaybackDocument as candidateDocument, overridePlaybackResult } from './playbackDocument'
import LyricsEditorPanel from './LyricsEditorPanel'
import { fromLrc, fromPlainLyrics, toLrclibLyricsfile, toPlainText, toPlaybackLrc } from './editorDocument'
import type { LyricsEditorDocument } from './editorDocument'
import { lyricsOverlayMode, manualLyricsSearchReducer, manualLyricsTrackIdentity, mergeManualLyricsCandidates } from './lyricsOverlayState'
import { lyricsPaneWidthAtPointer, readLyricsPaneWidth, writeLyricsPaneWidth } from './lyricsPaneWidth'
import { SyncedView } from './SyncedView'
import LyricsProviderDropdown, { providerLabel } from './LyricsProviderDropdown'
import { getLyricsOverlayCache, setLyricsOverlayCache } from './lyricsOverlayCache'
import { capitalizeLyricLines } from './displayCase'
import './lyrics.css'

interface LyricsOverlayProps {
  onClose: () => void
  onArtwork: () => void
  onTrackDetails: () => void
}

type OverlayMode = 'synced' | 'plain' | 'empty' | 'loading'

const getLyricMediaPosition = () => isNativePlayback()
  ? getNativePlayerController().getDisplayPosition()
  : playerController.getSnapshot().position
const OFFSET_STEP_MS = 500
const OFFSET_LIMIT_MS = 30000

/**
 * The raw text a candidate would be pinned as. Online candidates carry their
 * original body; an embedded one only ever existed as parsed lines, so it is
 * written back out. A plain candidate pins as its own text.
 */
function candidateLrc(c: LyricsCandidate): string {
  if (c.syncedLrc && c.syncedLrc.trim()) return c.syncedLrc
  if (c.result.kind === 'synced') return formatLrc(c.result.lines)
  if (c.plain && c.plain.trim()) return c.plain
  return c.result.kind === 'plain' ? c.result.text : ''
}
/**
 * Re-times an already-parsed candidate by `offsetMs`. The pinned row keeps the
 * unshifted body plus an offset, so the offset has to be re-applied whenever the
 * overlay renders - and re-applied from the original, not stacked on the last
 * render. Shift the rich fields together without serializing them to LRC.
 */
function shiftCandidate(c: LyricsCandidate, offsetMs: number): LyricsCandidate {
  if (offsetMs === 0 || c.result.kind !== 'synced') return c
  return { ...c, result: { kind: 'synced', lines: shiftLyricsLines(c.result.lines, offsetMs) } }
}

type OverlayCandidate = LyricsCandidate & {
  displayLabel?: string
  isEditedVersion?: boolean
  savedSourceArtist?: string | null
  savedSourceTitle?: string | null
  savedOffsetMs?: number
}

type PersistedEditedVersion = LyricsEditedVersion & {
  editorDocument: LyricsEditorDocument
}

/** A pinned row rendered as a candidate, so the dropdown can show what it is. */
function overrideCandidate(
  pinned: LyricsOverride,
  metadata: {
    displayLabel?: string
    isEditedVersion?: boolean
    sourceArtist?: string | null
    sourceTitle?: string | null
    offsetMs?: number
  } = {},
): LyricsCandidate | null {
  const overlayMetadata: Partial<OverlayCandidate> = {
    ...(metadata.displayLabel ? { displayLabel: metadata.displayLabel } : {}),
    ...(metadata.isEditedVersion ? { isEditedVersion: true } : {}),
    ...(metadata.sourceArtist !== undefined ? { savedSourceArtist: metadata.sourceArtist } : {}),
    ...(metadata.sourceTitle !== undefined ? { savedSourceTitle: metadata.sourceTitle } : {}),
    ...(metadata.offsetMs !== undefined ? { savedOffsetMs: metadata.offsetMs } : {}),
    ...(metadata.sourceArtist ? { artistName: metadata.sourceArtist } : {}),
  }
  const result = overridePlaybackResult(pinned)
  const lines = result.kind === 'synced' ? result.lines : null
  if (lines && lines.length > 0) {
    return {
      provider: pinned.provider,
      result: { kind: 'synced', lines },
      plain: null,
      syncedLrc: pinned.lrc,
      ...overlayMetadata,
    }
  }
  const text = pinned.lrc.trim()
  if (!text) return null
  return {
    provider: pinned.provider,
    result: { kind: 'plain', text },
    plain: pinned.lrc,
    syncedLrc: null,
    ...overlayMetadata,
  }
}

/**
 * Whether a candidate is the one currently pinned. Compared on provider plus the
 * head of the body: a re-fetch of the same provider hands back an equal but not
 * identical object, and the pinned row's own copy went through the DB.
 */
function samePin(c: LyricsCandidate, pinned: LyricsOverride | null): boolean {
  if (!pinned) return false
  if (c.provider !== pinned.provider) return false
  const a = candidateLrc(c).trim().slice(0, 200)
  const b = pinned.lrc.trim().slice(0, 200)
  // An edited document must render its exact saved body. The prefix heuristic is
  // only for matching a freshly fetched copy of an unedited provider result.
  return pinned.editorDocument
    ? candidateLrc(c).trim() === pinned.lrc.trim()
    : a === b
}

function sameExactPin(c: LyricsCandidate | null, pinned: LyricsOverride | null): boolean {
  return Boolean(c && pinned && c.provider === pinned.provider && candidateLrc(c).trim() === pinned.lrc.trim())
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v))
}

function resolveCoverSrc(src: string): string {
  return /^https?:\/\//.test(src) ? src : convertFileSrc(src)
}

const Backdrop = memo(function Backdrop({ coverPath }: { coverPath: string | null }) {
  const [layers, setLayers] = useState<Array<{ id: number; src: string | null }>>([])
  const nextId = useRef(1)

  useEffect(() => {
    const id = nextId.current++
    setLayers((ls) => [...ls.slice(-1), { id, src: coverPath }])
    const tm = window.setTimeout(() => {
      setLayers((ls) => ls.filter((l) => l.id === id))
    }, 900)
    return () => window.clearTimeout(tm)
  }, [coverPath])

  return (
    <div className="lyr-bg" aria-hidden="true">
      {layers.map((l) =>
        l.src ? (
          <img key={l.id} className="lyr-bg-img" src={resolveCoverSrc(l.src)} alt="" draggable={false} />
        ) : (
          <div key={l.id} className="lyr-bg-fallback" />
        ),
      )}
      <div className="lyr-bg-shade" />
      <div className="lyr-bg-vignette" />
    </div>
  )
})

function SideTimeline({ trackDuration }: { trackDuration: number }) {
  const contextualPosition = useContext(playerContext)?.position
  const duration = usePlayerField('duration')
  const { seek } = usePlayerActions()
  const t = useT()
  const dur = duration > 0 ? duration : trackDuration
  const timeRef = useRef<HTMLSpanElement>(null)
  const rangeRef = useRef<HTMLInputElement>(null)

  // Playback ticks only move the slider and clock, so update their DOM directly.
  useLayoutEffect(() => {
    const time = timeRef.current
    const range = rangeRef.current
    if (!time || !range) return
    let previousPosition: number | undefined
    const update = () => {
      const position = contextualPosition ?? playerController.getSnapshot().position
      if (position === previousPosition) return
      previousPosition = position
      const label = fmtTime(position)
      if (time.textContent !== label) time.textContent = label
      const value = clamp(position, 0, dur)
      range.valueAsNumber = value
      range.style.setProperty('--lyr-seek-progress', `${dur > 0 ? (value / dur) * 100 : 0}%`)
    }
    update()
    if (contextualPosition === undefined) return playerController.subscribe(update)
  }, [contextualPosition, dur])

  return (
    <div className="lyr-time-row">
      <span className="lyr-time lyr-time-cur" ref={timeRef} />
      <input
        ref={rangeRef}
        className="lyr-seek-range"
        type="range"
        min={0}
        max={dur}
        step={0.1}
        defaultValue={0}
        onChange={(event) => seek(event.currentTarget.valueAsNumber)}
        disabled={dur <= 0}
        aria-label={t('Seek')}
      />
      <span className="lyr-time lyr-time-total">{fmtTime(dur)}</span>
    </div>
  )
}

function LyricsVolumeRow() {
  const volume = usePlayerField('volume')
  const { setVolume } = usePlayerActions()
  const t = useT()
  const pct = Math.round(clamp(volume, 0, 1) * 100)
  const Icon = volume === 0 ? VolumeX : Volume2
  return (
    <div className="lyr-volume-row">
      <Icon size={16} className="lyr-volume-icon" />
      <PlaybackRange
        className="lyr-volume-range"
        min={0}
        max={1}
        step={0.01}
        value={volume}
        onChange={setVolume}
        valueText={`${pct}%`}
        label={t('Volume')}
      />
      <span className="lyr-volume-pct">{pct}%</span>
    </div>
  )
}


function PlainView({ text, capitalize }: { text: string; capitalize: boolean }) {
  return <div className="lyr-plain">{capitalize ? capitalizeLyricLines(text) : text}</div>
}

function LoadingMark() {
  return (
    <div className="lyr-loading" aria-hidden="true">
      <span />
      <span />
      <span />
    </div>
  )
}

function EmptyLyrics({ unavailable }: { unavailable: boolean }) {
  const t = useT()
  return (
    <div className="lyr-empty">
      <MicVocal size={46} strokeWidth={1.5} className="lyr-empty-icon" />
      <div className="lyr-empty-title">{t('No lyrics for this track')}</div>
      <div className="lyr-empty-hint">
        {unavailable ? t('Lyrics search is unavailable right now') : t('Lyrics search arrives with online sources')}
      </div>
    </div>
  )
}

/**
 * Icon only: the pin glyph in the header says "these words are pinned" at a
 * glance, and the word next to it said the same thing twice. The full sentence
 * lives in the tooltip.
 */
function PinnedBadge() {
  const t = useT()
  return (
    <span className="lyr-pinned-badge" title={t('These lyrics are pinned to this track')}>
      <Pin size={12} />
    </span>
  )
}

/**
 * The ±0.5s nudge, behind a deliberately faint pencil in the bottom-right corner.
 * Timing is something you touch once for a badly synced file and never again, so
 * it earns a corner rather than a permanent seat in the header.
 *
 * Nudging automatic lyrics pins the current selection first - the offset has
 * nowhere else to live.
 */
function LyricsEditMenu({
  offsetMs,
  lyricsRate,
  onNudge,
  onLyricsRateChange,
  onEdit,
}: {
  offsetMs: number
  lyricsRate: number | null
  onNudge: (deltaMs: number) => void
  onLyricsRateChange: (rate: number) => void
  onEdit: () => void
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!open) return
    const onDoc = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false)
    }
    // Escape closes the menu before the overlay's own handler closes the overlay
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      setOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onDoc)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open])

  const label = offsetMs === 0 ? '0.0s' : `${offsetMs > 0 ? '+' : '−'}${(Math.abs(offsetMs) / 1000).toFixed(1)}s`

  return (
    <div className="lyr-edit" ref={wrapRef}>
      {open && (
        <div className="lyr-edit-menu" role="dialog" aria-label={t('Lyrics timing')}>
          <div className="lyr-edit-title">{t('Lyrics timing')}</div>
          <button
            className="lyr-edit-content-btn"
            onClick={() => {
              setOpen(false)
              onEdit()
            }}
          >
            <Pencil size={13} />
            {t('Edit lyrics')}
          </button>
          <div className="lyr-offset">
            <button
              className="lyr-offset-btn"
              onClick={() => onNudge(-OFFSET_STEP_MS)}
              aria-label={t('Lyrics earlier by 0.5s')}
              title={t('Lyrics earlier by 0.5s')}
            >
              −0.5s
            </button>
            <span className={'lyr-offset-value' + (offsetMs === 0 ? '' : ' is-shifted')}>{label}</span>
            <button
              className="lyr-offset-btn"
              onClick={() => onNudge(OFFSET_STEP_MS)}
              aria-label={t('Lyrics later by 0.5s')}
              title={t('Lyrics later by 0.5s')}
            >
              +0.5s
            </button>
          </div>
          {lyricsRate !== null && (
            <label className="lyr-speed">
              <span className="lyr-speed-label">{t('Lyrics speed')}</span>
              <span className="lyr-speed-value">{lyricsRate.toFixed(2)}×</span>
              <input
                className="lyr-speed-range"
                type="range"
                min={LYRICS_RATE_MIN}
                max={LYRICS_RATE_MAX}
                step={LYRICS_RATE_INPUT_STEP}
                value={lyricsRate}
                onChange={(event) => onLyricsRateChange(Number(event.currentTarget.value))}
                onKeyDown={(event) => {
                  if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
                    event.preventDefault()
                    onLyricsRateChange(stepLyricsRate(lyricsRate, -1))
                  } else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
                    event.preventDefault()
                    onLyricsRateChange(stepLyricsRate(lyricsRate, 1))
                  } else if (event.key === 'Home') {
                    event.preventDefault()
                    onLyricsRateChange(LYRICS_RATE_MIN)
                  } else if (event.key === 'End') {
                    event.preventDefault()
                    onLyricsRateChange(LYRICS_RATE_MAX)
                  }
                }}
                style={{
                  '--fill': `${((lyricsRate - LYRICS_RATE_MIN) / (LYRICS_RATE_MAX - LYRICS_RATE_MIN)) * 100}%`,
                } as CSSProperties}
                aria-label={t('Lyrics speed')}
              />
            </label>
          )}
          <p className="lyr-edit-hint">{t('Shifting the timing pins these lyrics to the track.')}</p>
        </div>
      )}
      <button
        className={'lyr-edit-btn' + (open || offsetMs !== 0 ? ' is-active' : '')}
        onClick={() => setOpen((v) => !v)}
        aria-label={t('Lyrics timing')}
        title={t('Lyrics timing')}
        aria-expanded={open}
      >
        <Pencil size={15} />
      </button>
    </div>
  )
}

export default function LyricsOverlay({ onClose, onArtwork, onTrackDetails }: LyricsOverlayProps) {
  const { setPlaybackRate, clearTemporaryPlaybackRate, previous, next, toggle, seek } = usePlayerActions()
  const playbackRate = usePlayerField('playbackRate')
  const isPlaying = usePlayerField('isPlaying')
  const t = useT()
  const track = usePlayerField('currentTrack')
  const trackKey = track ? `${track.source}|${track.sourceId}|${track.title}|${track.artists.join(',')}` : ''
  const manualTrackIdentity = manualLyricsTrackIdentity(track)
  const [sideWidth, setSideWidth] = useState(readLyricsPaneWidth)
  const [sideCollapsed, setSideCollapsed] = useState(false)
  const [resizingSide, setResizingSide] = useState(false)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const updateSideWidth = (clientX: number) => {
    const body = bodyRef.current
    if (!body || body.offsetWidth <= 24) return
    const bounds = body.getBoundingClientRect()
    const ratio = (clientX - bounds.left) / bounds.width
    if (ratio < .18) { setSideCollapsed(true); return }
    if (sideCollapsed) return
    setSideWidth(lyricsPaneWidthAtPointer(clientX, bounds.left, bounds.width, body.offsetWidth))
  }
  useEffect(() => { writeLyricsPaneWidth(sideWidth) }, [sideWidth])
  const [candidates, setCandidates] = useState<LyricsCandidate[]>([])
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [candidatesTrackKey, setCandidatesTrackKey] = useState('')
  const candidateRequest = useRef(0)
  const pinRequest = useRef(0)
  const currentTrackKey = useRef(trackKey)
  currentTrackKey.current = trackKey
  useSyncExternalStore(lyricsService.subscribe, lyricsService.getVersion)
  const [loading, setLoading] = useState(false)
  const [unavailableHint, setUnavailableHint] = useState(false)
  const [manualSearch, dispatchManualSearch] = useReducer(manualLyricsSearchReducer, {
    trackIdentity: manualTrackIdentity,
    artist: track?.artists[0] ?? '',
    title: track?.title ?? '',
    visible: false,
  })
  const manualArtistRef = useRef<HTMLInputElement | null>(null)
  const [searching, setSearching] = useState(false)
  const [pinned, setPinned] = useState<LyricsOverride | null>(null)
  const [editedVersion, setEditedVersion] = useState<PersistedEditedVersion | null>(null)
  const [pinnedLoaded, setPinnedLoaded] = useState(false)
  const [editingLyrics, setEditingLyrics] = useState(false)
  const [savingLyrics, setSavingLyrics] = useState(false)
  const [publishingLyrics, setPublishingLyrics] = useState(false)
  /** the terms the last manual search actually used, for the pinned row's provenance */
  const [searchedAs, setSearchedAs] = useState<{ artist: string; title: string } | null>(null)
  const { settings } = useSettings()
  const vinyl = settings.disc.enabled && !!track

  useEffect(() => {
    if (editingLyrics) return () => clearTemporaryPlaybackRate?.()
  }, [editingLyrics, clearTemporaryPlaybackRate])

  const startLyricsEditing = (): void => {
    setEditingLyrics(true)
  }
  // Only tracks with a database row can pin - there is nothing to pin to otherwise,
  // so SoundCloud results that were never cached keep the session-only dropdown.
  const canPin = track?.dbId != null
  const sharedLyrics = lyricsService.getCurrent()
  const activeLyrics = sharedLyrics?.trackId === track?.sourceId ? sharedLyrics : null
  const activeServiceCandidate = useMemo((): LyricsCandidate | null => {
    const result = activeLyrics?.sourceResult ?? activeLyrics?.result
    if (!result) return null
    return {
      provider: activeLyrics?.provider || 'online',
      result,
      plain: result.kind === 'plain' ? result.text : null,
      syncedLrc: result.kind === 'synced' ? formatLrc(result.lines) : null,
    }
  }, [activeLyrics?.provider, activeLyrics?.sourceResult, activeLyrics?.result])
  const selectionCandidates = useMemo(
    () => candidates.length > 0 ? candidates : activeServiceCandidate ? [activeServiceCandidate] : [],
    [candidates, activeServiceCandidate],
  )

  useEffect(() => {
    let cancelled = false
    pinRequest.current++
    const id = track?.dbId ?? null
    if (id == null) {
      setPinned(null)
      setEditedVersion(null)
      setPinnedLoaded(true)
      return
    }
    setPinned(null)
    setEditedVersion(null)
    setPinnedLoaded(false)
    api
      .getLyricsOverride(id)
      .then((row) => {
        if (!cancelled) {
          const response = row
          const document = response?.editorDocument ?? null
          const version = response?.editedVersion
          const savedDocument = document && response
            ? {
                provider: version?.provider ?? response.provider,
                sourceArtist: version?.sourceArtist ?? response.sourceArtist,
                sourceTitle: version?.sourceTitle ?? response.sourceTitle,
                lrc: version?.lrc ?? response.lrc,
                offsetMs: version?.offsetMs ?? response.offsetMs,
                updatedAt: version?.updatedAt ?? response.updatedAt,
                editorDocument: document,
              }
            : null
          setPinned(response && response.isActive !== false ? response : null)
          setEditedVersion(savedDocument)
          setPinnedLoaded(true)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setPinned(null)
          setEditedVersion(null)
          setPinnedLoaded(true)
        }
      })
    return () => {
      cancelled = true
    }
    // the track identity is the trigger; dbId is a function of it
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trackKey])

  useEffect(() => {
    setEditingLyrics(false)
  }, [trackKey])

  useEffect(() => {
    const tr = track
    dispatchManualSearch({
      type: 'trackChanged',
      trackIdentity: manualTrackIdentity,
      artist: tr?.artists[0] ?? '',
      title: tr?.title ?? '',
    })
    setSearchedAs(null)
    // Manual fields follow source identity; same-track metadata updates must keep user edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manualTrackIdentity])

  useEffect(() => {
    let cancelled = false
    const request = ++candidateRequest.current
    setCandidatesTrackKey('')
    setSearching(false)
    const tr = track
    const key = tr ? `${tr.source}|${tr.sourceId}|${tr.title}|${tr.artists.join(',')}` : ''
    if (!tr) {
      setCandidates([])
      setSelectedIndex(0)
      setLoading(false)
      setUnavailableHint(false)
      return
    }
    const cached = getLyricsOverlayCache(key)
    if (cached) {
      setCandidatesTrackKey(key)
      setCandidates(cached.candidates)
      setSelectedIndex(cached.selectedIndex)
      setLoading(false)
      setUnavailableHint(false)
      return
    }
    setCandidates([])
    setSelectedIndex(0)
    setUnavailableHint(false)
    setLoading(true)
    let list: LyricsCandidate[] = []
    EmbeddedTagsLyricsProvider.getLyrics(tr)
      .catch(() => null)
      .then((embedded: LyricsResult | null) => {
        if (cancelled || request !== candidateRequest.current) return
        if (embedded) {
          list = [{ provider: 'embedded', result: embedded, plain: null, syncedLrc: null }]
          setCandidatesTrackKey(key)
          setCandidates([...list])
          setSelectedIndex(0)
          setLoading(false)
          setLyricsOverlayCache(key, { candidates: [...list], selectedIndex: 0 })
        }
        const artist = tr.artists[0] ?? ''
        const title = tr.title
        return fetchOnlineLyricsCandidates(artist, title, tr)
          .then((online) => {
            if (cancelled || request !== candidateRequest.current) return
            if (online.length === 0) {
              if (list.length === 0) {
                setUnavailableHint(true)
                setLoading(false)
              }
              return
            }
            const combined = [...list, ...online]
            let sel = 0
            if (list.length === 0) {
              const firstSynced = combined.findIndex((c) => c.result.kind === 'synced')
              sel = firstSynced >= 0 ? firstSynced : 0
            }
            setCandidatesTrackKey(key)
            setCandidates(combined)
            setSelectedIndex(sel)
            setLoading(false)
            setUnavailableHint(false)
            setLyricsOverlayCache(key, { candidates: combined, selectedIndex: sel })
          })
          .catch(() => {
            if (cancelled || request !== candidateRequest.current) return
            if (list.length === 0) {
              setLoading(false)
              setUnavailableHint(true)
            } else {
              setLoading(false)
            }
          })
      })
      .catch(() => {
        if (cancelled || request !== candidateRequest.current) return
        const artist = tr.artists[0] ?? ''
        const title = tr.title
        fetchOnlineLyricsCandidates(artist, title, tr)
          .then((online) => {
            if (cancelled || request !== candidateRequest.current) return
            if (online.length === 0) {
              setLoading(false)
              setUnavailableHint(true)
              return
            }
            const firstSynced = online.findIndex((c) => c.result.kind === 'synced')
            const sel = firstSynced >= 0 ? firstSynced : 0
            setCandidatesTrackKey(key)
            setCandidates(online)
            setSelectedIndex(sel)
            setLoading(false)
            setLyricsOverlayCache(key, { candidates: online, selectedIndex: sel })
          })
          .catch(() => {
            if (!cancelled && request === candidateRequest.current) {
              setLoading(false)
              setUnavailableHint(true)
            }
          })
      })
    return () => {
      cancelled = true
    }
    // Keyed on the track's identity rather than on `track`, so a
    // player snapshot does not restart a lyrics fetch, and so a track that
    // gains a dbId after being cached does not either.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- trackKey is the deliberate key
  }, [trackKey])

  useEffect(() => {
    const prev = document.documentElement.style.overflow
    document.documentElement.style.overflow = 'hidden'
    return () => {
      document.documentElement.style.overflow = prev
    }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const pinnedIndex = useMemo(
    () => (pinned ? selectionCandidates.findIndex((c) => samePin(c, pinned)) : -1),
    [selectionCandidates, pinned],
  )
  const offsetMs = pinned?.offsetMs ?? 0

  const editedCandidate = useMemo(() => {
    if (!editedVersion) return null
    const editedPin: LyricsOverride = {
      provider: editedVersion.provider,
      sourceArtist: editedVersion.sourceArtist,
      sourceTitle: editedVersion.sourceTitle,
      lrc: editedVersion.lrc,
      offsetMs: editedVersion.offsetMs,
      updatedAt: editedVersion.updatedAt,
      editorDocument: editedVersion.editorDocument,
    }
    return overrideCandidate(editedPin, {
      displayLabel: t('Current version'),
      isEditedVersion: true,
      sourceArtist: editedVersion.sourceArtist,
      sourceTitle: editedVersion.sourceTitle,
      offsetMs: editedVersion.offsetMs,
    })
  }, [editedVersion, t])

  /** An active pin that no provider returned is kept as its own selectable row. */
  const pinnedExtra = useMemo(
    () => pinned && pinnedIndex < 0 && !sameExactPin(editedCandidate, pinned)
      ? overrideCandidate(pinned, {
          sourceArtist: pinned.sourceArtist,
          sourceTitle: pinned.sourceTitle,
          offsetMs: pinned.offsetMs,
        })
      : null,
    [editedCandidate, pinned, pinnedIndex],
  )
  const baseCandidates = useMemo(
    () => (pinnedExtra ? [pinnedExtra, ...selectionCandidates] : selectionCandidates),
    [pinnedExtra, selectionCandidates],
  )
  const rawViewCandidates = useMemo(
    () => editedCandidate ? [...baseCandidates, editedCandidate] : baseCandidates,
    [baseCandidates, editedCandidate],
  )
  const viewPinnedIndex = pinned
    ? editedCandidate && sameExactPin(editedCandidate, pinned)
      ? rawViewCandidates.length - 1
      : baseCandidates.findIndex((candidate) => samePin(candidate, pinned))
    : -1
  const viewCandidates = useMemo(() => {
    if (offsetMs === 0 || viewPinnedIndex < 0) return rawViewCandidates
    // Only the pinned row carries the offset; the others are still their own timing.
    return rawViewCandidates.map((c, i) => (i === viewPinnedIndex ? shiftCandidate(c, offsetMs) : c))
  }, [rawViewCandidates, offsetMs, viewPinnedIndex])
  const viewSelectedIndex =
    viewPinnedIndex >= 0
      ? viewPinnedIndex
      : baseCandidates.length > 0 ? selectedIndex + (pinnedExtra ? 1 : 0) : -1
  const selected = viewCandidates[viewSelectedIndex] ?? null
  const sourceSelected = rawViewCandidates[viewSelectedIndex] ?? null
  useEffect(() => {
    if (!track || !pinnedLoaded || candidatesTrackKey !== trackKey) return
    const result = pinned ? overridePlaybackResult(pinned) : sourceSelected?.result ?? null
    if (!result) return
    lyricsService.setActiveCandidate(track.sourceId, result, track.durationSec ?? null,
      lyricSourceKey(result, pinned?.provider ?? sourceSelected?.provider ?? ''), pinned?.offsetMs ?? 0,
      pinned?.provider ?? sourceSelected?.provider ?? '')
  }, [track, trackKey, candidatesTrackKey, pinnedLoaded, pinned, sourceSelected])
  const lyricsRateKey = activeLyrics?.result?.kind === 'synced'
    ? lyricsRateStorageKey(track, activeLyrics.sourceLyricKey)
    : ''
  const [lyricsRateState, setLyricsRateState] = useState<{ key: string; value: number }>({ key: '', value: 1 })
  const lyricsRate = lyricsRateKey
    ? lyricsRateState.key === lyricsRateKey ? lyricsRateState.value : readLyricsRate(lyricsRateKey)
    : 1
  const handleLyricsRateChange = useCallback((value: number) => {
    const rate = normalizeLyricsRate(value)
    writeLyricsRate(lyricsRateKey, rate)
    setLyricsRateState({ key: lyricsRateKey, value: rate })
  }, [lyricsRateKey])
  const mode: OverlayMode =
    lyricsOverlayMode({
      activeResult: activeLyrics?.result ?? null,
      candidatesLoading: loading,
      sharedRequestLoading: lyricsService.isLoading(track?.sourceId),
      manualSearchLoading: searching,
      candidateCount: viewCandidates.length,
    })
  const durationMs = track?.durationSec != null ? track.durationSec * 1000 : null
  const editorSourceOptions = useMemo(
    () => {
      const options = baseCandidates.flatMap((candidate, index) => {
        const modes: Array<'plain' | 'synced'> = []
        if (candidate.result.kind === 'synced') modes.push('synced')
        if (candidate.plain?.trim() || candidate.result.kind === 'plain') modes.push('plain')
        const details = [
          candidate.trackName?.trim(),
          candidate.artistName?.trim(),
          candidate.albumName?.trim(),
          candidate.duration != null ? `${Math.round(candidate.duration)}s` : null,
        ].filter((part): part is string => Boolean(part))
        return modes.map((mode) => ({
          id: `candidate:${index}:${mode}`,
          label: `${providerLabel(candidate.provider, t)} · ${mode === 'synced' ? t('SYNCED') : t('TEXT')}${details.length > 0 ? ` · ${details.join(' / ')}` : ''}`,
          document: candidateDocument(candidate, durationMs, mode),
        }))
      })
      if (editedVersion) {
        options.unshift({
          id: 'edited',
          label: `${providerLabel(editedVersion.provider, t)} · ${t('Current version')}`,
          document: editedVersion.editorDocument,
        })
      }
      return options
    },
    [baseCandidates, durationMs, editedVersion, t],
  )
  const editorInitialSourceId = editedVersion
    ? 'edited'
    : viewSelectedIndex >= 0 && baseCandidates[viewSelectedIndex]
      ? `candidate:${viewSelectedIndex}:${selected?.result.kind ?? 'plain'}`
      : null
  const editorInitialDocument = useMemo(() => {
    if (editedVersion) return editedVersion.editorDocument
    if (pinned) return fromLrc(pinned.lrc, durationMs)
    if (selected) return candidateDocument(selected, durationMs, selected.result.kind)
    return fromPlainLyrics('')
  }, [pinned, selected, durationMs, editedVersion])

  /**
   * Saves the pin. The active-candidate effect updates shared playback timing
   * in place, keeping the visible lyrics and Discord selection synchronized.
   */
  const persistPin = useCallback(
    async (candidate: LyricsCandidate, nextOffsetMs: number) => {
      const tr = track
      if (!tr || tr.dbId == null) return
      const lrc = candidateLrc(candidate)
      if (!lrc.trim()) return
      const overlayCandidate = candidate as OverlayCandidate
      const mutation = ++pinRequest.current
      const requestTrackKey = trackKey
      const document = overlayCandidate.isEditedVersion ? editedVersion?.editorDocument
        : pinned && sameExactPin(candidate, pinned) ? activeOverrideDocument(pinned) : null
      const sourceArtist = overlayCandidate.isEditedVersion
        ? overlayCandidate.savedSourceArtist || tr.artists[0] || null
        : overlayCandidate.savedSourceArtist ?? (candidate.artistName?.trim() || null) ?? searchedAs?.artist ?? tr.artists[0] ?? null
      const sourceTitle = overlayCandidate.isEditedVersion
        ? overlayCandidate.savedSourceTitle || tr.title
        : overlayCandidate.savedSourceTitle ?? (candidate.trackName?.trim() || null) ?? searchedAs?.title ?? tr.title
      try {
        await api.setLyricsOverride({
          trackId: tr.dbId,
          provider: candidate.provider,
          sourceArtist,
          sourceTitle,
          lrc,
          offsetMs: nextOffsetMs,
        })
        if (mutation !== pinRequest.current || currentTrackKey.current !== requestTrackKey) return
        setPinned({
          provider: candidate.provider,
          sourceArtist,
          sourceTitle,
          lrc,
          offsetMs: nextOffsetMs,
          updatedAt: Math.floor(Date.now() / 1000),
          ...(document ? { editorDocument: document } : {}),
        })
      } catch {}
    },
    [track, searchedAs, trackKey, pinned, editedVersion],
  )

  /**
   * `viewIdx` addresses the rendered list, which may carry a stray pin in front of
   * the fetched ones. Selecting that row is a no-op - it is already the pin.
   */
  const handleSelect = useCallback(
    (viewIdx: number) => {
      const candidate = rawViewCandidates[viewIdx]
      if (!candidate) return
      const idx = viewIdx - (pinnedExtra ? 1 : 0)
      if (idx >= 0 && idx < selectionCandidates.length) {
        setSelectedIndex(idx)
        if (candidates.length === 0) setCandidates(selectionCandidates)
        const tr = track
        const key = tr ? `${tr.source}|${tr.sourceId}|${tr.title}|${tr.artists.join(',')}` : ''
        if (key) {
          setLyricsOverlayCache(key, { candidates: selectionCandidates, selectedIndex: idx })
        }
      }
      // Choosing a provider is the pin gesture - there is no separate confirm.
      // The offset is dropped, since it was tuned against the previous lines.
      void persistPin(candidate, (candidate as OverlayCandidate).savedOffsetMs ?? 0)
    },
    [track, candidates, persistPin, pinnedExtra, rawViewCandidates, selectionCandidates],
  )

  /** Back to automatic: drops the row and lets the normal chain resolve again. */
  const handleResetPin = useCallback(() => {
    const tr = track
    if (!tr || tr.dbId == null) return
    const mutation = ++pinRequest.current
    const requestTrackKey = trackKey
    setPinned(null)
    api
      .clearLyricsOverride(tr.dbId)
      .then(() => {
        if (mutation !== pinRequest.current || currentTrackKey.current !== requestTrackKey) return
        lyricsService.invalidate(tr.sourceId)
        lyricsService.ensure(tr, settings.lyrics.cacheOnline)
      })
      .catch(() => {})
  }, [track, settings.lyrics.cacheOnline, trackKey])

  /**
   * Nudging automatic lyrics has to pin them first - `offset_ms` lives on the
   * pinned row, and there is no other place to keep a per-track offset.
   */
  const handleNudgeOffset = useCallback(
    (deltaMs: number) => {
      const tr = track
      if (!tr || tr.dbId == null) return
      const next = clamp((pinned?.offsetMs ?? 0) + deltaMs, -OFFSET_LIMIT_MS, OFFSET_LIMIT_MS)
      if (pinned) {
        pinRequest.current += 1
        setPinned({ ...pinned, offsetMs: next })
        api
          .setLyricsOverrideOffset(tr.dbId, next)
          .catch(() => {})
        return
      }
      const candidate = sourceSelected
      if (candidate) void persistPin(candidate, next)
    },
    [track, pinned, sourceSelected, persistPin],
  )

  const handleManualSearch = useCallback(
    async (artist: string, title: string) => {
      const a = artist.trim()
      const tt = title.trim()
      if (!tt) return
      const request = ++candidateRequest.current
      const searchTrackKey = trackKey
      setSearching(true)
      dispatchManualSearch({ type: 'visibilityChanged', visible: true })
      setUnavailableHint(false)
      try {
        const searchTrack = track ?? undefined
        const currentEmbedded = candidates.find((candidate) => candidate.provider === 'embedded')
          ?? (activeServiceCandidate?.provider === 'embedded' ? activeServiceCandidate : null)
        const savedLocalLyricsRequest = currentEmbedded
          ? Promise.resolve(currentEmbedded.result)
          : searchTrack ? EmbeddedTagsLyricsProvider.getLyrics(searchTrack).catch(() => null) : Promise.resolve(null)
        const [savedLocalLyrics, out] = await Promise.all([
          savedLocalLyricsRequest,
          fetchOnlineLyricsCandidates(a, tt, a ? searchTrack : undefined, { forceRefresh: true }),
        ])
        if (currentTrackKey.current !== searchTrackKey || request !== candidateRequest.current) return
        setCandidatesTrackKey(searchTrackKey)
        const combined = mergeManualLyricsCandidates(candidates, out, savedLocalLyrics)
        setSearchedAs({ artist: a, title: tt })
        if (combined.length === 0) {
          setCandidates([])
          setSelectedIndex(0)
          setUnavailableHint(true)
          const tr2 = track
          const key2 = tr2 ? `${tr2.source}|${tr2.sourceId}|${tr2.title}|${tr2.artists.join(',')}` : ''
          if (key2) setLyricsOverlayCache(key2, { candidates: [], selectedIndex: 0 })
        } else {
          const firstSynced = combined.findIndex((c) => c.result.kind === 'synced')
          const sel = firstSynced >= 0 ? firstSynced : 0
          setCandidates(combined)
          setSelectedIndex(sel)
          setUnavailableHint(false)
          const tr2 = track
          const key2 = tr2 ? `${tr2.source}|${tr2.sourceId}|${tr2.title}|${tr2.artists.join(',')}` : ''
          if (key2) setLyricsOverlayCache(key2, { candidates: combined, selectedIndex: sel })
        }
      } catch {
        if (currentTrackKey.current !== searchTrackKey || request !== candidateRequest.current) return
        if (candidates.filter((c) => c.provider === 'embedded').length === 0) {
          setUnavailableHint(true)
        }
      } finally {
        if (currentTrackKey.current === searchTrackKey && request === candidateRequest.current) setSearching(false)
      }
    },
    [activeServiceCandidate, candidates, track, trackKey],
  )

  const selectedEditorSource = (sourceId: string | null): LyricsCandidate | null => {
    if (sourceId === 'edited') return editedCandidate
    if (sourceId !== null) {
      const match = sourceId.match(/^candidate:(\d+):/)
      const index = match ? Number.parseInt(match[1], 10) : -1
      if (Number.isInteger(index) && index >= 0) return baseCandidates[index] ?? null
    }
    if (viewSelectedIndex >= baseCandidates.length && editedCandidate) return editedCandidate
    return viewSelectedIndex >= 0 ? baseCandidates[viewSelectedIndex] ?? null : null
  }

  const sourceMetadata = (sourceId: string | null) => {
    if (sourceId === 'stitched') {
      return { source: null, provider: 'manual', artist: track?.artists[0] ?? '', title: track?.title ?? '', offsetMs: 0 }
    }
    const source = selectedEditorSource(sourceId)
    if (sourceId === 'edited' && editedVersion) {
      return {
        source,
        provider: editedVersion.provider,
        artist: editedVersion.sourceArtist || track?.artists[0] || '',
        title: editedVersion.sourceTitle || track?.title || '',
        offsetMs: editedVersion.offsetMs,
      }
    }
    const isSamePinnedSource = sourceId === editorInitialSourceId || sourceId === null
    return {
      source,
      provider: source?.provider ?? pinned?.provider ?? 'manual',
      artist: source?.artistName?.trim()
        || (source?.provider === pinned?.provider ? pinned?.sourceArtist : null)
        || (searchedAs ? searchedAs.artist : track?.artists[0])
        || '',
      title: source?.trackName?.trim()
        || (source?.provider === pinned?.provider ? pinned?.sourceTitle : null)
        || searchedAs?.title
        || track?.title
        || '',
      offsetMs: isSamePinnedSource ? pinned?.offsetMs ?? 0 : 0,
    }
  }

  const saveEditedLyrics = async (document: LyricsEditorDocument, sourceId: string | null): Promise<void> => {
    const tr = track
    if (!tr || tr.dbId == null) throw new Error('Track cannot store lyrics')
    const source = sourceMetadata(sourceId)
    const lrc = toPlaybackLrc(document)
    const mutation = ++pinRequest.current
    const requestTrackKey = trackKey
    setSavingLyrics(true)
    try {
      await api.saveLyricsEditorDocument({
        trackId: tr.dbId,
        provider: source.provider,
        sourceArtist: source.artist || null,
        sourceTitle: source.title || null,
        lrc,
        offsetMs: source.offsetMs,
        editorDocument: document,
      })
      if (mutation !== pinRequest.current || currentTrackKey.current !== requestTrackKey) return
      const updatedAt = Math.floor(Date.now() / 1000)
      setEditedVersion({
        provider: source.provider,
        sourceArtist: source.artist || null,
        sourceTitle: source.title || null,
        lrc,
        offsetMs: source.offsetMs,
        updatedAt,
        editorDocument: document,
      })
      setPinned({
        provider: source.provider,
        sourceArtist: source.artist || null,
        sourceTitle: source.title || null,
        lrc,
        offsetMs: source.offsetMs,
        updatedAt,
        editorDocument: document,
      })
      setEditingLyrics(false)
      lyricsService.invalidate(tr.sourceId)
      lyricsService.ensure(tr, settings.lyrics.cacheOnline)
    } finally {
      setSavingLyrics(false)
    }
  }

  const publishEditedLyrics = async (document: LyricsEditorDocument, sourceId: string | null): Promise<void> => {
    const tr = track
    if (!tr) throw new Error('No track is selected')
    const source = sourceMetadata(sourceId)
    const title = source.title || tr.title
    const artist = source.artist || tr.artists[0] || ''
    const album = source.source?.albumName?.trim() || tr.album || ''
    const duration = source.source?.duration ?? tr.durationSec ?? Number.NaN
    if (!title.trim() || !artist.trim()) throw new Error('LRCLIB_METADATA_INVALID')
    if (!Number.isFinite(duration) || duration < 1 || duration > 3600) {
      throw new Error('LRCLIB_DURATION_INVALID')
    }
    const plainLyrics = toPlainText(document)
    const request: LrclibPublishRequest = {
      trackName: title,
      artistName: artist,
      albumName: album,
      duration,
      plainLyrics,
      ...(document.mode === 'synced' ? { syncedLyrics: toPlaybackLrc(document) } : {}),
      lyricsfile: toLrclibLyricsfile(document, {
        title,
        artist,
        album,
        durationMs: tr.durationSec == null ? null : tr.durationSec * 1000,
      }),
    }
    setPublishingLyrics(true)
    try {
      await api.publishLyricsToLrclib(request)
    } finally {
      setPublishingLyrics(false)
    }
  }

  const manualForm = (
    <div className="lyr-manual">
      <div className="lyr-manual-row">
        <div className="lyr-manual-artist">
          <input
            ref={manualArtistRef}
            className="lyr-manual-input"
            value={manualSearch.artist}
            onFocus={() => dispatchManualSearch({ type: 'visibilityChanged', visible: true })}
            onChange={(e) => dispatchManualSearch({ type: 'artistChanged', value: e.target.value })}
            placeholder={t('Artist')}
            aria-label={t('Artist (optional)')}
          />
          {manualSearch.artist && (
            <button
              type="button"
              className="lyr-manual-clear"
              aria-label={t('Clear artist')}
              title={t('Clear artist')}
              onClick={() => {
                dispatchManualSearch({ type: 'artistChanged', value: '' })
                manualArtistRef.current?.focus()
              }}
            >
              <X size={14} aria-hidden="true" />
            </button>
          )}
        </div>
        <input
          className="lyr-manual-input"
          value={manualSearch.title}
          onFocus={() => dispatchManualSearch({ type: 'visibilityChanged', visible: true })}
          onChange={(e) => dispatchManualSearch({ type: 'titleChanged', value: e.target.value })}
          placeholder={t('Title')}
          aria-label={t('Title')}
        />
      </div>
      <span className="lyr-manual-hint">{t('Artist (optional)')}</span>
      <button
        className="lyr-manual-btn"
        onClick={() => void handleManualSearch(manualSearch.artist, manualSearch.title)}
        disabled={searching || !manualSearch.title.trim()}
      >
        <Search size={14} />
        {searching ? t('Searching…') : t('Search')}
      </button>
    </div>
  )

  return (
    <div className="lyr-overlay" data-white-lyrics={settings.lyrics.whiteTextInLightTheme || undefined}
      role="dialog" aria-modal="true" aria-label={t('Lyrics')}>
      <Backdrop coverPath={track?.coverPath ?? null} />
      <LyricsVisualizer coverPath={track?.coverPath ?? null} hasCurrentTrack={track !== null} />
      <button type="button" className={`lyr-restore-player${sideCollapsed ? ' is-visible' : ''}`} tabIndex={sideCollapsed ? 0 : -1} aria-hidden={!sideCollapsed} aria-label={t('Show player')} onClick={() => setSideCollapsed(false)}><ChevronRight size={19} /></button>
      <button className="lyr-close" onClick={onClose} aria-label={t('Close')}>
        <X size={20} />
      </button>
      <div className={`lyr-body${sideCollapsed ? ' is-player-hidden' : ''}${resizingSide ? ' is-resizing' : ''}`} ref={bodyRef} style={{ '--lyr-side-ratio': sideCollapsed ? 0 : sideWidth / 100, '--lyr-divider-width': sideCollapsed ? '0px' : '24px' } as CSSProperties}>
        <aside className="lyr-side" id="lyrics-player-pane">
          <div className={vinyl ? 'lyr-cover-shell is-vinyl' : 'lyr-cover-shell'}>
            {vinyl && settings.disc.ring && !sideCollapsed && <VinylSpectrum />}
            <button type="button" className="lyr-cover lyr-cover-button" data-playing={isPlaying} onClick={onArtwork} disabled={!track} aria-label={t('View artwork')}>
              <Cover path={track?.coverPath} youtubeVideoId={track?.source === 'youtube' ? track.sourceId : undefined}
                preferOriginal={track?.source === 'youtube'} loading="eager" label={track?.title ?? '?'} size={260} />
            </button>
            {settings.player.companionEnabled && (
              <img className="lyr-companion" src={dancingCat} alt="" aria-hidden="true" draggable={false} />
            )}
          </div>
          <h2 className="lyr-title">{track ? <button type="button" className="lyr-title-button" onClick={onTrackDetails}>{track.title}</button> : t('Nothing playing')}</h2>
          <p className="lyr-artists">{track ? <ArtistLinks track={track} onNavigate={onClose} /> : t('Unknown artist')}</p>
          <SideTimeline trackDuration={track?.durationSec ?? 0} />
          <div className="lyr-controls">
            <button className="lyr-skip" onClick={previous} aria-label={t('Previous')}>
              <SkipBack size={22} />
            </button>
            <button className="lyr-play" onClick={toggle} aria-label={isPlaying ? t('Pause') : t('Play')}>
              {isPlaying ? <Pause size={26} /> : <Play size={26} className="lyr-play-glyph" />}
            </button>
            <button className="lyr-skip" onClick={next} aria-label={t('Next')}>
              <SkipForward size={22} />
            </button>
          </div>
          <LyricsVolumeRow />
        </aside>
        <div className="lyr-divider-wrap">
          <div
            className="lyr-divider"
            role="separator"
            tabIndex={0}
            aria-label={t('Player width')}
            aria-controls="lyrics-player-pane"
            aria-orientation="vertical"
            aria-valuemin={0}
            aria-valuemax={65}
            aria-valuenow={sideCollapsed ? 0 : sideWidth}
            onPointerDown={(event) => {
              if (event.button !== 0) return
              event.preventDefault()
              event.currentTarget.focus()
              event.currentTarget.setPointerCapture(event.pointerId)
              setResizingSide(true)
              updateSideWidth(event.clientX)
            }}
            onPointerMove={(event) => {
              if (event.currentTarget.hasPointerCapture(event.pointerId)) updateSideWidth(event.clientX)
            }}
            onPointerUp={() => setResizingSide(false)}
            onPointerCancel={() => setResizingSide(false)}
            onLostPointerCapture={() => setResizingSide(false)}
            onKeyDown={(event) => {
              const delta = event.key === 'ArrowLeft' ? -2 : event.key === 'ArrowRight' ? 2 : 0
              if (delta) {
                event.preventDefault()
                if (delta < 0 && sideWidth <= 25) setSideCollapsed(true)
                else { setSideCollapsed(false); setSideWidth(value => clamp(value + delta, 25, 65)) }
              } else if (event.key === 'Home' || event.key === 'End') {
                event.preventDefault()
                if (event.key === 'Home') setSideCollapsed(true)
                else { setSideCollapsed(false); setSideWidth(65) }
              }
            }}
          />
        </div>
        <section
          className={`lyr-stage-col lyr-align-${settings.lyrics.alignment}${settings.lyrics.progressClipToText ? ' lyr-progress-clip-to-text' : ''}${settings.lyrics.progressColorMode === 'theme' ? ' lyr-progress-theme' : ' lyr-progress-custom'}${editingLyrics ? ' lyr-stage-col-editing' : ''}`}
          style={{
            '--lyr-text-size': `${settings.lyrics.textSizePx * (sideCollapsed && settings.lyrics.enlargeWhenCollapsed ? 1.5 : 1)}px`,
            '--lyr-progress-color': settings.lyrics.progressColor,
            '--lyr-progress-opacity': settings.lyrics.progressOpacityPct / 100,
            '--lyr-progress-thickness': `${settings.lyrics.progressThicknessPx}px`,
          } as CSSProperties}
        >
          {editingLyrics ? (
            <LyricsEditorPanel
              key={`${trackKey}-${pinned?.updatedAt ?? 'unpinned'}`}
              initialDocument={editorInitialDocument}
              initialSourceId={editorInitialSourceId}
              sourceOptions={editorSourceOptions}
              durationMs={durationMs}
              isPlaying={isPlaying}
              playbackRate={playbackRate}
              onSeek={seek}
              onTogglePlayback={toggle}
              onPlaybackRateChange={rate => setPlaybackRate(rate, false)}
              onSave={saveEditedLyrics}
              onPublish={publishEditedLyrics}
              onCancel={() => setEditingLyrics(false)}
              saving={savingLyrics}
              publishing={publishingLyrics}
            />
          ) : (
            <>
              {mode === 'empty' && <EmptyLyrics unavailable={unavailableHint} />}
              <div className="lyr-head" key="lyrics-search-panel">
                {(!canPin || pinnedLoaded) && (
                  <>
                    {canPin && pinned !== null && <PinnedBadge />}
                    {viewCandidates.length > 0 ? (
                      <LyricsProviderDropdown
                        candidates={viewCandidates}
                        selectedIndex={viewSelectedIndex}
                        onSelect={handleSelect}
                        onReset={handleResetPin}
                        pinnedIndex={viewPinnedIndex}
                        canPin={canPin}
                      />
                    ) : null}
                    {(viewCandidates.length > 0 || mode !== 'empty') && (
                      <button className="lyr-manual-toggle" onClick={() => dispatchManualSearch({
                        type: 'visibilityChanged',
                        visible: !manualSearch.visible,
                      })}>
                        {manualSearch.visible ? t('Hide') : t('Search manually')}
                      </button>
                    )}
                  </>
                )}
                {(mode === 'empty' || manualSearch.visible) && manualForm}
              </div>
              {selected?.copyright?.trim() && (
                <div className="lyr-copyright">{selected.copyright}</div>
              )}
              {searching && viewCandidates.length > 0 && <LoadingMark />}
              {mode === 'synced' && activeLyrics?.result?.kind === 'synced' && (
                <SyncedView
                  layoutReflowKey={`${sideCollapsed}:${settings.lyrics.textSizePx}:${settings.lyrics.enlargeWhenCollapsed}`}
                  key={trackKey}
                  timing={activeLyrics.timing}
                  playbackRate={playbackRate}
                  onSeek={seek}
                  getPosition={getLyricMediaPosition}
                  lyricsRate={lyricsRate}
                  offsetMs={activeLyrics.offsetMs}
                  alignment={settings.lyrics.alignment}
                  progressClipToText={settings.lyrics.progressClipToText}
                  progressDirection={settings.lyrics.progressDirection}
                  fillEnabled={settings.lyrics.fillEnabled}
                  motionStyle={settings.lyrics.motionStyle}
                  textFillMode={settings.lyrics.textFillMode}
                  capitalizeLines={settings.lyrics.capitalizeLines}
                />
              )}
              {activeLyrics?.result?.kind === 'plain' && <PlainView text={activeLyrics.result.text} capitalize={settings.lyrics.capitalizeLines} />}
              {mode === 'loading' && !searching && <LoadingMark />}
            </>
          )}
          {canPin && pinnedLoaded && !editingLyrics && (
            <LyricsEditMenu
              offsetMs={offsetMs}
              lyricsRate={activeLyrics?.result?.kind === 'synced' ? lyricsRate : null}
              onNudge={handleNudgeOffset}
              onLyricsRateChange={handleLyricsRateChange}
              onEdit={startLyricsEditing}
            />
          )}
        </section>
      </div>
    </div>
  )
}
