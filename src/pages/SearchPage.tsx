import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'
import { listen } from '@tauri-apps/api/event'
import { Ellipsis, ExternalLink, Lock, Play, Plus, Search } from 'lucide-react'
import { api } from '../api/client'
import type {
  Playlist,
  YtCollectionHit,
  YtCollectionInfo,
  ScArtist,
  ScPlaylist,
  ScTrack,
  SearchResults,
  Track,
  UnifiedTrack,
  YtEnrichment,
  YtSearchHit,
} from '../types/models'
import { useSearchQuery } from '../hooks/useSearchQuery'
import { useSettings } from '../state/settings'
import { useLibraryVersion } from '../hooks/useLibraryVersion'
import TrackList from '../components/common/TrackList'
import { openContextMenu } from '../components/common/ContextMenu'
import TrackPlaybackMenu from '../components/common/TrackPlaybackMenu'
import { useMenuPosition, type MenuPoint } from '../components/common/useMenuPosition'
import CreatePlaylistDialog from '../components/common/CreatePlaylistDialog'
import Cover from '../components/common/Cover'
import EmptyState from '../components/common/EmptyState'
import ScArtwork, { Spinner } from '../components/common/ScArtwork'
import BrandIcon, { type BrandMark } from '../components/common/BrandIcon'
import { toast } from '../components/common/Toast'
import { openExternalUrl } from '../utils/externalLinks'
import { ScArtistRow, ScPlaylistCard } from '../components/common/ScCards'
import YtCard from '../components/common/YtCard'
import { useNav } from '../state/nav'
import { usePlayerActions } from '../player'
import { useT } from '../i18n'
import { fmtTime } from '../utils/format'
import { scTrackToUnified, scTracksToUnified } from '../utils/unified'
import { ytHitToUnified, ytdlpPath } from '../providers/youtubeProvider'
import { bumpLibraryVersion } from '../utils/libraryVersion'
import { canPlaySoundCloudTrack } from '../soundcloud/playability'
import { normalizeProviderSearchQuery } from '../utils/searchText'

/** Emitted once per track as its metadata resolves. */
const YT_ENRICH_EVENT = 'ytdlp://enriched'
/** Emitted when a run stops, so nothing can wait on an event that never comes. */
const YT_ENRICH_DONE_EVENT = 'ytdlp://enriched-done'
/** Emitted once per album, artist or playlist as its name resolves. */
const YT_BROWSE_EVENT = 'ytdlp://browsed'
const YT_BROWSE_DONE_EVENT = 'ytdlp://browsed-done'
// YouTube Music is sensitive to rapid repeat searches. Let typing settle before
// starting provider requests; keep SoundCloud and local search independently fast.
const YT_SEARCH_DEBOUNCE_MS = 650
const YT_REQUEST_MIN_INTERVAL_MS = 500
const SC_SEARCH_DEBOUNCE_MS = 450

let ytRequestQueue = Promise.resolve()
let ytLastRequestStartedAt = 0

/** Reserve YouTube request starts one at a time with a small gap, without waiting
 * for earlier responses. A canceled effect never starts its delayed request. */
function scheduleYtProviderRequest<T>(
  request: () => Promise<T>,
  isCancelled: () => boolean,
): Promise<T | undefined> {
  const reservation = ytRequestQueue.then(async () => {
    if (isCancelled()) return false
    const waitMs = Math.max(0, YT_REQUEST_MIN_INTERVAL_MS - (Date.now() - ytLastRequestStartedAt))
    if (waitMs > 0) await new Promise<void>((resolve) => window.setTimeout(resolve, waitMs))
    if (isCancelled()) return false
    ytLastRequestStartedAt = Date.now()
    return true
  })
  ytRequestQueue = reservation.then(() => undefined, () => undefined)
  return reservation.then((allowed) => (allowed ? request() : undefined))
}

type ScStatus = 'idle' | 'loading' | 'error' | 'done'
type ScSearchKind = 'tracks' | 'playlists' | 'artists'
type YtCollectionSection = 'albums' | 'artists' | 'playlists'

const SC_SEARCH_KINDS: ScSearchKind[] = ['tracks', 'playlists', 'artists']
const SC_SEARCH_KIND_LABELS: Record<ScSearchKind, string> = {
  tracks: 'Tracks',
  playlists: 'Playlists',
  artists: 'Artists',
}

const emptyScErrors = (): Record<ScSearchKind, string | null> => ({
  tracks: null,
  playlists: null,
  artists: null,
})

const YT_COLLECTION_SECTIONS: YtCollectionSection[] = ['albums', 'artists', 'playlists']

const emptyYtCollectionHits = (): Record<YtCollectionSection, YtCollectionHit[]> => ({
  albums: [],
  artists: [],
  playlists: [],
})

const idleYtCollectionStatuses = (): Record<YtCollectionSection, ScStatus> => ({
  albums: 'idle',
  artists: 'idle',
  playlists: 'idle',
})

/**
 * What the search is looking for. Tabs rather than a dropdown, so the scope is
 * visible at a glance and switching costs one click.
 *
 * Albums are their own tab even though the request only named tracks,
 * playlists and artists: local albums are already a search category, and
 * without a tab of their own they would be reachable only from "All".
 */
type SearchTab = 'all' | 'tracks' | 'albums' | 'playlists' | 'artists'

/**
 * Which catalogue to search. Picking one narrows the whole page to it - the
 * local library included - because the question being answered is "where do I
 * want to look", and a half-filtered page answers it badly.
 */
type SearchSource = 'all' | 'soundcloud' | 'youtube'

const SEARCH_SOURCES: { id: SearchSource; label: string; mark: BrandMark | null }[] = [
  { id: 'all', label: 'Everything', mark: null },
  { id: 'soundcloud', label: 'SoundCloud', mark: 'soundcloud' },
  { id: 'youtube', label: 'YouTube Music', mark: 'youtubemusic' },
]

const SEARCH_TABS: { id: SearchTab; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'tracks', label: 'Tracks' },
  { id: 'albums', label: 'Albums' },
  { id: 'playlists', label: 'Playlists' },
  { id: 'artists', label: 'Artists' },
]

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function sanitizeScSearchError(error: unknown): string | null {
  const sanitized = errText(error)
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[URL]')
    .replace(/\b(authorization)\s*:\s*(?:bearer|basic)\s+[^\s,;]+/gi, '$1: [redacted]')
    .replace(/\b(cookie|set-cookie)\s*:\s*[^\r\n]+/gi, '$1: [redacted]')
    .replace(/\b(client[_-]?id|track[_-]?authorization|authorization|cookie|set[_-]?cookie|access[_-]?token|token)\b\s*[:=]\s*["']?[^&\s,;}'"]+["']?/gi, '$1=[redacted]')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return sanitized ? sanitized.slice(0, 160) : null
}

interface ScRowMenuHandle {
  openAt: (x: number, y: number) => void
}

interface ScRowMenuProps {
  track: ScTrack
  unified: UnifiedTrack
  onPlay: () => void
}

const ScRowMenu = forwardRef<ScRowMenuHandle, ScRowMenuProps>(function ScRowMenu(
  { track, unified, onPlay },
  ref,
) {
  const t = useT()
  const [position, setPosition] = useState<MenuPoint | null>(null)
  const open = position !== null
  const [sub, setSub] = useState(false)
  const [creating, setCreating] = useState(false)
  const [playlists, setPlaylists] = useState<Playlist[] | null>(null)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const popRef = useRef<HTMLDivElement | null>(null)

  useMenuPosition(popRef, position)

  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node
      if (!rootRef.current?.contains(target) && !popRef.current?.contains(target)) setPosition(null)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPosition(null)
    }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  useEffect(() => {
    if (!open || !sub || playlists !== null) return
    let cancelled = false
    api
      .listPlaylists()
      .then((list) => {
        if (!cancelled) setPlaylists(list)
      })
      .catch(() => {
        if (!cancelled) setPlaylists([])
      })
    return () => {
      cancelled = true
    }
  }, [open, sub, playlists])

  const close = useCallback(() => {
    setPosition(null)
    setSub(false)
    setCreating(false)
    setPlaylists(null)
  }, [])

  const openAt = useCallback((point: MenuPoint) => {
    setSub(false)
    setCreating(false)
    setPlaylists(null)
    setPosition(point)
  }, [])

  useImperativeHandle(ref, () => ({ openAt: (x, y) => openAt({ x, y }) }), [openAt])

  const toggleOpen = (event: MouseEvent<HTMLButtonElement>) => {
    if (open) {
      close()
      return
    }
    const anchor = event.currentTarget.getBoundingClientRect()
    openAt({ x: anchor.right, y: anchor.bottom + 4, align: 'right' })
  }

  const addTo = async (pl: Playlist) => {
    try {
      await api.addScTrackToPlaylist(pl.id, track, ytdlpPath())
      bumpLibraryVersion()
      setSub(false)
      toast.show(`${t('Added to')} ${pl.name}`)
    } catch (e: unknown) {
      toast.show(errText(e), 'error')
    }
  }

  const createAndAdd = async (name: string, coverPath: string | null) => {
    const playlist = await api.createPlaylist(name, coverPath)
    await api.addScTrackToPlaylist(playlist.id, track, ytdlpPath())
    bumpLibraryVersion()
    setSub(false)
    toast.show(`${t('Added to')} ${playlist.name}`)
  }

  const openOnSoundCloud = () => {
    if (!track.permalinkUrl) return
    void openExternalUrl(track.permalinkUrl).catch(() => toast.show(t('Could not open external link'), 'error'))
    close()
  }

  return (
    <div
      ref={rootRef}
      className={'sc-cell' + (open ? ' is-open' : '')}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <button
        className="icon-btn sc-menu-btn"
        aria-label={`${t('More actions for')} ${track.title}`}
        onClick={toggleOpen}
      >
        <Ellipsis size={15} />
      </button>
      {position
        ? createPortal(
            <div
              ref={popRef}
              className="menu-pop menu-pop-at-point has-track-playback-settings"
              onContextMenu={(event) => {
                event.preventDefault()
                event.stopPropagation()
              }}
            >
              <TrackPlaybackMenu
                key={`${position.x}:${position.y}:${position.align ?? ''}`}
                track={unified}
                showEntry={!sub}
                items={{
                  play: (
                    <button
                      className="menu-item"
                      role="menuitem"
                      disabled={!unified.playable}
                      onClick={() => {
                        close()
                        onPlay()
                      }}
                    >
                      <Play size={13} />
                      {t('Play now')}
                    </button>
                  ),
                  save: (
                    <button
                      className="menu-item"
                      role="menuitem"
                      onClick={() => {
                        setPlaylists(null)
                        setSub(true)
                      }}
                    >
                      {t('Add to playlist')}
                    </button>
                  ),
                  external: (
                    <button
                      className={'menu-item' + (track.permalinkUrl ? '' : ' is-static')}
                      role="menuitem"
                      disabled={!track.permalinkUrl}
                      onClick={openOnSoundCloud}
                    >
                      <ExternalLink size={13} />
                      {t('Open on SoundCloud')}
                    </button>
                  ),
                }}
              >
                {sub && (
                  <>
                    <div className="menu-title">{t('Add to playlist')}</div>
                    {playlists === null ? (
                      <div className="menu-item is-static">{t('Loading…')}</div>
                    ) : playlists.length === 0 ? (
                      <div className="menu-item is-static">{t('No playlists yet')}</div>
                    ) : (
                      playlists.map((pl) => (
                        <button key={pl.id} className="menu-item" role="menuitem" onClick={() => void addTo(pl)}>
                          {pl.name}
                        </button>
                      ))
                    )}
                    <div className="menu-sep" />
                    <button className="menu-item" role="menuitem" onClick={() => setCreating(true)}>
                      <Plus size={13} />
                      {t('New playlist…')}
                    </button>
                  </>
                )}
              </TrackPlaybackMenu>
            </div>,
            document.body
          )
        : null}
      {creating ? (
        <CreatePlaylistDialog
          initialCoverPath={track.artworkUrl}
          forTrack
          onClose={() => setCreating(false)}
          onCreate={createAndAdd}
        />
      ) : null}
    </div>
  )
})

export default function SearchPage() {
  const t = useT()
  const { settings } = useSettings()
  const [lyricMatches, setLyricMatches] = useState<{ query: string; tracks: Track[] }>({ query: '', tracks: [] })
  const query = useSearchQuery()
  const { navigate } = useNav()
  const version = useLibraryVersion()
  const player = usePlayerActions()
  const [results, setResults] = useState<SearchResults | null>(null)
  const resultsForQuery = useRef<{ query: string; results: SearchResults | null }>({ query: '', results: null })
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [scStatuses, setScStatuses] = useState<Record<ScSearchKind, ScStatus>>({
    tracks: 'idle', playlists: 'idle', artists: 'idle',
  })
  const [scErrors, setScErrors] = useState<Record<ScSearchKind, string | null>>(emptyScErrors)
  const [scTracks, setScTracks] = useState<ScTrack[]>([])
  const scRowMenus = useRef(new Map<string, ScRowMenuHandle>())
  const [ytHits, setYtHits] = useState<YtSearchHit[]>([])
  const [ytStatus, setYtStatus] = useState<ScStatus>('idle')
  /** Ids whose artist, album and duration have not come back yet. */
  const [ytPending, setYtPending] = useState<ReadonlySet<string>>(new Set())
  /** The enrichment the current results belong to; anything else is stale. */
  const ytJob = useRef('')
  /** Albums, artists and playlists keep results and status independently. */
  const [ytHitsColl, setYtHitsColl] = useState<Record<YtCollectionSection, YtCollectionHit[]>>(emptyYtCollectionHits)
  const [ytInfo, setYtInfo] = useState<Record<string, YtCollectionInfo>>({})
  const [ytCollStatus, setYtCollStatus] = useState<Record<YtCollectionSection, ScStatus>>(idleYtCollectionStatuses)
  const ytBrowseJobs = useRef<Record<YtCollectionSection, string>>({ albums: '', artists: '', playlists: '' })
  const [scPlaylists, setScPlaylists] = useState<ScPlaylist[]>([])
  const [scArtists, setScArtists] = useState<ScArtist[]>([])
  const [tab, setTab] = useState<SearchTab>('all')
  /** Which of YouTube Music's collection sections the current tab is asking for, if any. */
  const ytSection: YtCollectionSection | null =
    tab === 'albums' ? 'albums' : tab === 'artists' ? 'artists' : tab === 'playlists' ? 'playlists' : null
  const [source, setSource] = useState<SearchSource>('all')
  const trimmed = query.trim()
  const providerQuery = normalizeProviderSearchQuery(trimmed)
  const lyricsSearchEnabled = settings.lyrics.cacheOnline && settings.lyrics.searchCached
    && source === 'all' && (tab === 'all' || tab === 'tracks')
  useEffect(() => {
    if (!lyricsSearchEnabled || !trimmed) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      void api.searchCachedLyrics(trimmed).then(tracks => {
        if (!cancelled) setLyricMatches({ query: trimmed, tracks })
      }).catch(() => { if (!cancelled) setLyricMatches({ query: trimmed, tracks: [] }) })
    }, 250)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [lyricsSearchEnabled, trimmed, version])
  const ytTrackRequested = source !== 'soundcloud' && (tab === 'all' || tab === 'tracks')
  const ytCollectionSections = useMemo<YtCollectionSection[]>(
    () =>
      source === 'soundcloud' || trimmed.length === 0
        ? []
        : tab === 'all'
          ? YT_COLLECTION_SECTIONS
          : ytSection
            ? [ytSection]
            : [],
    [source, tab, trimmed.length, ytSection],
  )

  useEffect(() => {
    if (trimmed.length === 0) {
      setResults(null)
      resultsForQuery.current = { query: '', results: null }
      setError(null)
      setLoading(false)
      return
    }
    const hasCurrentResults = resultsForQuery.current.query === trimmed && resultsForQuery.current.results !== null
    if (!hasCurrentResults) {
      setResults(null)
      setLoading(true)
    }
    setError(null)
    let cancelled = false
    const timer = window.setTimeout(() => {
      api
        .searchAll(trimmed)
        .then((r) => {
          if (cancelled) return
          resultsForQuery.current = { query: trimmed, results: r }
          setResults(r)
          setError(null)
          setLoading(false)
        })
        .catch((e: unknown) => {
          if (cancelled) return
          if (hasCurrentResults) {
            setError(null)
          } else {
            setError(e instanceof Error ? e.message : String(e))
            setLoading(false)
          }
        })
    }, 250)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [trimmed, version])

  useEffect(() => {
    if (trimmed.length === 0 || source === 'youtube') {
      setScStatuses({ tracks: 'idle', playlists: 'idle', artists: 'idle' })
      setScErrors(emptyScErrors())
      setScTracks([])
      setScPlaylists([])
      setScArtists([])
      return
    }
    setScStatuses({ tracks: 'loading', playlists: 'loading', artists: 'loading' })
    setScErrors(emptyScErrors())
    setScTracks([])
    setScPlaylists([])
    setScArtists([])
    let cancelled = false
    const timer = window.setTimeout(() => {
      // Each kind appears as soon as it arrives; another kind's delay or error
      // must not hold back tracks and their artwork.
      const status = (kind: ScSearchKind, value: ScStatus) => {
        if (!cancelled) setScStatuses((previous) => ({ ...previous, [kind]: value }))
      }
      const fail = (kind: ScSearchKind, cause: unknown) => {
        if (cancelled) return
        setScErrors((previous) => ({ ...previous, [kind]: sanitizeScSearchError(cause) }))
        status(kind, 'error')
      }
      void api.scSearchTracks(providerQuery, 50, 0).then((tracks) => {
        if (!cancelled) setScTracks(tracks)
        status('tracks', 'done')
      }).catch((cause: unknown) => fail('tracks', cause))
      void api.scSearchPlaylists(providerQuery, 24, 0).then((playlists) => {
        if (!cancelled) setScPlaylists(playlists)
        status('playlists', 'done')
      }).catch((cause: unknown) => fail('playlists', cause))
      void api.scSearchArtists(providerQuery, 24, 0).then((artists) => {
        if (!cancelled) setScArtists(artists)
        status('artists', 'done')
      }).catch((cause: unknown) => fail('artists', cause))
    }, SC_SEARCH_DEBOUNCE_MS)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [providerQuery, trimmed, source])

  useEffect(() => {
    const previous = ytJob.current
    ytJob.current = ''
    if (previous) void api.ytdlpEnrichCancel(previous).catch(() => undefined)
    if (!ytTrackRequested || trimmed.length === 0) {
      setYtStatus('idle')
      setYtHits([])
      setYtPending(new Set())
      return
    }
    setYtStatus('loading')
    setYtHits([])
    setYtPending(new Set())
    let cancelled = false
    const timer = window.setTimeout(() => {
      // The backend tries the public music search before the yt-dlp fallback.
      void scheduleYtProviderRequest(
        () => api.ytdlpSearch(ytdlpPath(), providerQuery, 20),
        () => cancelled,
      )
        .then((hits) => {
          if (cancelled || hits === undefined) return
          setYtHits(hits)
          setYtStatus('done')
          const unresolved = hits.filter((hit) => !hit.metadataComplete)
          // Normally search already supplies metadata. Only fallback/partial
          // rows need the more expensive yt-dlp enrichment pass.
          if (unresolved.length === 0) {
            setYtPending(new Set())
            return
          }
          const job = `${Date.now()}:${trimmed}`
          ytJob.current = job
          setYtPending(new Set(unresolved.map((hit) => hit.id)))
          void api
            .ytdlpEnrich(ytdlpPath(), job, unresolved.map((hit) => hit.id))
            .catch(() => { if (!cancelled && ytJob.current === job) setYtPending(new Set()) })
        })
        .catch(() => {
          if (cancelled) return
          setYtStatus('error')
        })
    }, YT_SEARCH_DEBOUNCE_MS)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      const active = ytJob.current
      ytJob.current = ''
      if (active) void api.ytdlpEnrichCancel(active).catch(() => undefined)
    }
  }, [providerQuery, trimmed, source, ytTrackRequested])

  // Collection search normally includes titles and covers. Bare fallback hits
  // are resolved separately without delaying the already complete cards. In
  // the All view, each collection type starts independently so one slow or
  // failed request cannot hide results from the other types.
  useEffect(() => {
    ytBrowseJobs.current = { albums: '', artists: '', playlists: '' }
    if (ytCollectionSections.length === 0) {
      setYtCollStatus(idleYtCollectionStatuses())
      setYtHitsColl(emptyYtCollectionHits())
      setYtInfo({})
      return
    }
    const nextStatuses = idleYtCollectionStatuses()
    for (const section of ytCollectionSections) nextStatuses[section] = 'loading'
    setYtCollStatus(nextStatuses)
    setYtHitsColl(emptyYtCollectionHits())
    setYtInfo({})
    let cancelled = false
    const jobs: Partial<Record<YtCollectionSection, string>> = {}
    const timer = window.setTimeout(() => {
      for (const section of ytCollectionSections) {
        void scheduleYtProviderRequest(
          () => api.ytdlpSearchCollections(ytdlpPath(), providerQuery, 12, section),
          () => cancelled,
        )
          .then((hits) => {
            if (cancelled || hits === undefined) return
            setYtHitsColl((previous) => ({ ...previous, [section]: hits }))
            const unresolved = hits.filter((hit) => !hit.metadataComplete)
            if (unresolved.length === 0) {
              setYtCollStatus((previous) => ({ ...previous, [section]: 'done' }))
              return
            }
            const job = 'browse:' + Date.now() + ':' + section + ':' + trimmed
            jobs[section] = job
            ytBrowseJobs.current = { ...ytBrowseJobs.current, [section]: job }
            void api.ytdlpBrowse(ytdlpPath(), job, unresolved).catch(() => {
              if (!cancelled && ytBrowseJobs.current[section] === job) {
                setYtCollStatus((previous) => ({ ...previous, [section]: 'done' }))
              }
            })
          })
          .catch(() => {
            if (!cancelled) setYtCollStatus((previous) => ({ ...previous, [section]: 'error' }))
          })
      }
    }, YT_SEARCH_DEBOUNCE_MS)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      for (const section of ytCollectionSections) {
        if (jobs[section] && ytBrowseJobs.current[section] === jobs[section]) {
          ytBrowseJobs.current = { ...ytBrowseJobs.current, [section]: '' }
        }
      }
    }
  }, [providerQuery, trimmed, source, tab, ytCollectionSections])

  // Results arrive one at a time rather than as a batch, so each row fills in
  // as its own track resolves instead of the whole list waiting for the last.
  useEffect(() => {
    let stop: (() => void) | null = null
    let done = false
    void listen<YtEnrichment>(YT_ENRICH_EVENT, (event) => {
      const extra = event.payload
      if (extra.jobId !== ytJob.current) return
      setYtHits((prev) =>
        prev.map((hit) =>
          hit.id === extra.id
            ? {
                ...hit,
                artist: extra.artist ?? hit.artist,
                album: extra.album ?? hit.album,
                durationMs: extra.durationMs ?? hit.durationMs,
              }
            : hit,
        ),
      )
      setYtPending((prev) => {
        if (!prev.has(extra.id)) return prev
        const next = new Set(prev)
        next.delete(extra.id)
        return next
      })
    }).then((fn) => {
      if (done) fn()
      else stop = fn
    })
    return () => {
      done = true
      stop?.()
    }
  }, [])

  // Whatever is still waiting when a run ends is never getting an answer:
  // a track yt-dlp skipped, a failure, or a cancellation. Clearing here is what
  // stops a ring hanging forever.
  useEffect(() => {
    let stop: (() => void) | null = null
    let done = false
    void listen<{ jobId: string; error: string | null }>(YT_ENRICH_DONE_EVENT, (event) => {
      const payload = event.payload
      if (payload.jobId !== ytJob.current) return
      setYtPending(new Set())
      if (payload.error) toast.show(payload.error, 'error')
    }).then((fn) => {
      if (done) fn()
      else stop = fn
    })
    return () => {
      done = true
      stop?.()
    }
  }, [])

  // One event per collection, because a page costs about three seconds and the
  // names would otherwise all arrive together at the end.
  useEffect(() => {
    let stop: (() => void) | null = null
    let done = false
    void listen<YtCollectionInfo>(YT_BROWSE_EVENT, (event) => {
      const info = event.payload
      if (!Object.values(ytBrowseJobs.current).includes(info.jobId)) return
      setYtInfo((prev) => ({ ...prev, [info.id]: info }))
    }).then((fn) => {
      if (done) fn()
      else stop = fn
    })
    return () => {
      done = true
      stop?.()
    }
  }, [])

  useEffect(() => {
    let stop: (() => void) | null = null
    let done = false
    void listen<{ jobId: string }>(YT_BROWSE_DONE_EVENT, (event) => {
      const section = YT_COLLECTION_SECTIONS.find((kind) => ytBrowseJobs.current[kind] === event.payload.jobId)
      if (section) setYtCollStatus((previous) => ({ ...previous, [section]: 'done' }))
    }).then((fn) => {
      if (done) fn()
      else stop = fn
    })
    return () => {
      done = true
      stop?.()
    }
  }, [])

  /** "All" shows everything; any other tab narrows to just its own kind. */
  const showTab = (id: SearchTab): boolean => tab === 'all' || tab === id
  // SoundCloud models a release as a playlist with `playlist_type: "album"`, so
  // the two are split here rather than in the API layer.
  const scAlbums = scPlaylists.filter((p) => p.isAlbum)
  const scPlaylistOnly = scPlaylists.filter((p) => !p.isAlbum)

  const playableTracks = scTracks.filter(canPlaySoundCloudTrack)
  const playableIdx = new Map<string, number>()
  playableTracks.forEach((t, i) => playableIdx.set(t.id, i))
  const [scNote, setScNote] = useState<string | null>(null)
  const scNoteTimer = useRef<number | null>(null)
  const flashSc = useCallback((text: string) => {
    setScNote(text)
    if (scNoteTimer.current !== null) window.clearTimeout(scNoteTimer.current)
    scNoteTimer.current = window.setTimeout(() => setScNote(null), 1500)
  }, [])
  useEffect(() => () => {
    if (scNoteTimer.current !== null) window.clearTimeout(scNoteTimer.current)
  }, [])
  const playSoundCloud = (clicked: ScTrack) => {
    const idx = playableIdx.get(clicked.id)
    if (idx === undefined) {
      flashSc(t('Track unavailable'))
      return
    }
    player.playTracks(scTracksToUnified(playableTracks), idx)
  }

  const openYouTube = (hit: YtSearchHit) => {
    void openExternalUrl(hit.url).catch(() => toast.show(t('Could not open external link'), 'error'))
  }

  const openYouTubeTrackMenu = (event: MouseEvent, hit: YtSearchHit) => {
    event.preventDefault()
    event.stopPropagation()
    const track = ytHitToUnified(hit)
    openContextMenu({
      x: event.clientX,
      y: event.clientY,
      title: track.title,
      track,
      items: [
        { id: 'play', icon: <Play size={13} />, label: t('Play now'), onSelect: () => player.playTracks([track], 0) },
        { id: 'external', icon: <ExternalLink size={13} />, label: t('Open on YouTube'), onSelect: () => openYouTube(hit) },
      ],
    })
  }

  const libraryCounts = {
    tracks: results?.tracks.length ?? 0,
    albums: results?.albums.length ?? 0,
    playlists: 0,
    artists: results?.artists.length ?? 0,
  }
  const soundCloudCounts = {
    tracks: scTracks.length,
    albums: scAlbums.length,
    playlists: scPlaylistOnly.length,
    artists: scArtists.length,
  }
  const countCategory = (category: Exclude<SearchTab, 'all'>): number => {
    let count = 0
    if (source === 'all') count += libraryCounts[category] + soundCloudCounts[category]
    else if (source === 'soundcloud') count += soundCloudCounts[category]

    if (category === 'tracks' && source !== 'soundcloud') count += ytHits.length
    if (category !== 'tracks' && source !== 'soundcloud') count += ytHitsColl[category].length
    return count
  }
  const countTab = (category: SearchTab): number =>
    category === 'all'
      ? countCategory('tracks') + countCategory('albums') + countCategory('playlists') + countCategory('artists')
      : countCategory(category)
  const currentCount = countTab(tab)

  const localCount = tab === 'all'
    ? libraryCounts.tracks + libraryCounts.albums + libraryCounts.artists
    : libraryCounts[tab]
  const scCount = tab === 'all'
    ? soundCloudCounts.tracks + soundCloudCounts.albums + soundCloudCounts.playlists + soundCloudCounts.artists
    : soundCloudCounts[tab]
  const ytTrackMode = ytTrackRequested
  const ytCollectionMode = ytCollectionSections.length > 0
  const ytCount =
    (ytTrackMode ? ytHits.length : 0) +
    ytCollectionSections.reduce((total, section) => total + ytHitsColl[section].length, 0)

  const localRelevant = source === 'all' && tab !== 'playlists'
  const localPending = localRelevant && (loading || (results === null && error === null))
  const scRelevant = source !== 'youtube'
  const activeScKinds: ScSearchKind[] = tab === 'all' ? SC_SEARCH_KINDS
    : [tab === 'albums' ? 'playlists' : tab]
  const activeScStatuses = activeScKinds.map((kind) => scStatuses[kind])
  const scErrorGroups = new Map<string, ScSearchKind[]>()
  for (const kind of activeScKinds) {
    if (scStatuses[kind] !== 'error') continue
    const reason = scErrors[kind]
    const kinds = scErrorGroups.get(reason ?? '') ?? []
    kinds.push(kind)
    scErrorGroups.set(reason ?? '', kinds)
  }
  const activeScErrors = Array.from(scErrorGroups, ([reason, kinds]) => {
    const labels = kinds.map((kind) => t(SC_SEARCH_KIND_LABELS[kind])).join(', ')
    return reason && kinds.length > 1 ? reason : reason ? `${labels}: ${reason}` : labels
  })
  const scStatus: ScStatus = activeScStatuses.every((status) => status === 'error') ? 'error'
    : activeScStatuses.some((status) => status === 'loading' || status === 'idle') ? 'loading' : 'done'
  const scFailureMessage = activeScErrors.length > 0
    ? `${scStatus === 'error' && scCount === 0 ? `${t('SoundCloud is unavailable')}: ` : ''}${activeScErrors.join(' · ')}`
    : null
  const scPending = scRelevant && scStatus === 'loading'
  const ytRelevant = ytTrackMode || ytCollectionMode
  const ytProviderPending =
    (ytTrackMode && (ytStatus === 'idle' || ytStatus === 'loading')) ||
    ytCollectionSections.some((section) => ytCollStatus[section] === 'idle' || ytCollStatus[section] === 'loading')
  const lyricCount = lyricsSearchEnabled && lyricMatches.query === trimmed ? lyricMatches.tracks.length : 0
  const lyricPending = lyricsSearchEnabled && trimmed.length > 0 && lyricMatches.query !== trimmed
  const searchPending = localPending || scPending || ytProviderPending || lyricPending
  const searchError =
    (localRelevant && error !== null) ||
    (scRelevant && activeScStatuses.some((status) => status === 'error')) ||
    (ytRelevant && ((ytTrackMode && ytStatus === 'error') || ytCollectionSections.some((section) => ytCollStatus[section] === 'error')))
  const showNoResults = trimmed.length > 0 && !searchPending && currentCount === 0 && lyricCount === 0 && !searchError

  const providerHeading = (name: string, count: number, mark: BrandMark | null) => (
    <header className="search-provider-head">
      <span className={'search-provider-mark' + (mark === null ? ' is-library' : '')} aria-hidden="true">
        {mark ? <BrandIcon mark={mark} size={13} brand /> : 'T'}
      </span>
      <strong>{name}</strong>
      <span className="search-provider-count" aria-label={`${name}: ${count}`}>{count}</span>
    </header>
  )

  const searchSkeleton = (
    <div className="search-loading-rows" role="status" aria-label={t('Searching…')}>
      <span />
      <span />
      <span />
    </div>
  )

  return (
    <div className="page search-page">
      <div className="page-head">
        <div>
          <h1 className="page-title">{t('Search')}</h1>
          <div className="page-sub">{trimmed ? `${t('Results for')} "${trimmed}"` : t('Type in the search bar above')}</div>
        </div>
      </div>
      {trimmed.length === 0 ? (
        <EmptyState
          icon={<Search size={34} />}
          title={t('Search your library')}
          hint={t('Find tracks, albums, artists and playlists. Start typing above.')}
        />
      ) : null}

      {trimmed.length > 0 ? (
        <>
          <div className="seg search-sources" role="tablist" aria-label={t('Where to search')}>
            {SEARCH_SOURCES.map((entry) => (
              <button
                key={entry.id}
                type="button"
                role="tab"
                aria-selected={source === entry.id}
                className={source === entry.id ? 'seg-btn is-active' : 'seg-btn'}
                onClick={() => setSource(entry.id)}
              >
                {entry.mark ? <BrandIcon mark={entry.mark} size={13} brand={source === entry.id} /> : null}
                <span>{t(entry.label)}</span>
              </button>
            ))}
          </div>

          <div className="search-catalog-layout">
            <div className="search-type-rail" role="group" aria-label={t('Search scope')}>
              {SEARCH_TABS.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  className="search-type-button"
                  aria-pressed={tab === entry.id}
                  onClick={() => setTab(entry.id)}
                >
                  <span>{t(entry.label)}</span>
                  {entry.id !== 'all' && countTab(entry.id) > 0 ? (
                    <span className="search-type-count">{countTab(entry.id)}</span>
                  ) : null}
                </button>
              ))}
            </div>

            <div className="search-results-column">
              <h2 className="search-current-scope">
                {t(SEARCH_TABS.find((entry) => entry.id === tab)?.label ?? 'All')}
              </h2>
              {localRelevant && (localPending || error !== null || localCount > 0) ? (
                <section className="search-provider-group">
                  {providerHeading(t('Your library'), localCount, null)}
                  {localPending ? (
                    searchSkeleton
                  ) : error ? (
                    <div className="search-provider-message error-line">{error}</div>
                  ) : results ? (
                    <>
                      {showTab('tracks') && results.tracks.length > 0 ? (
                        <section className="search-result-kind">
                          {tab === 'all' ? <h3 className="search-kind-title">{t('Tracks')}</h3> : null}
                          <TrackList tracks={results.tracks} showAlbum showIndex />
                        </section>
                      ) : null}
                      {showTab('albums') && results.albums.length > 0 ? (
                        <section className="search-result-kind">
                          {tab === 'all' ? <h3 className="search-kind-title">{t('Albums')}</h3> : null}
                          <div className="cards-grid cards-grid-tight">
                            {results.albums.map((album) => (
                              <button
                                key={album.id}
                                className="card"
                                onClick={() => navigate({ name: 'album', id: album.id })}
                                title={album.title}
                              >
                                <Cover path={album.coverPath} label={album.title} size={120} />
                                <span className="card-title">{album.title}</span>
                                <span className="card-sub">{album.artistName ?? t('Unknown artist')}</span>
                              </button>
                            ))}
                          </div>
                        </section>
                      ) : null}
                      {showTab('artists') && results.artists.length > 0 ? (
                        <section className="search-result-kind">
                          {tab === 'all' ? <h3 className="search-kind-title">{t('Artists')}</h3> : null}
                          <div className="arow-list">
                            {results.artists.map((artist) => (
                              <button
                                key={artist.id}
                                className="arow"
                                onClick={() => navigate({ name: 'artist', id: artist.id })}
                              >
                                <Cover label={artist.name} size={40} rounded />
                                <span className="arow-name">{artist.name}</span>
                                <span className="arow-meta">
                                  {artist.albumCount ?? 0} {t('albums')} · {artist.trackCount ?? 0} {t('tracks')}
                                </span>
                              </button>
                            ))}
                          </div>
                        </section>
                      ) : null}
                    </>
                  ) : null}
                </section>
              ) : null}

              {lyricsSearchEnabled && lyricMatches.query === trimmed && lyricMatches.tracks.length > 0 ? (
                <section className="search-provider-group">
                  {providerHeading(t('Cached lyrics'), lyricMatches.tracks.length, null)}
                  <TrackList tracks={lyricMatches.tracks} showAlbum showIndex />
                </section>
              ) : null}
              {scRelevant && (scPending || activeScErrors.length > 0 || scCount > 0) ? (
                <section className="search-provider-group">
                  {providerHeading(t('SoundCloud'), scCount, 'soundcloud')}
                  {scPending && scCount === 0 ? searchSkeleton : null}
                  {scFailureMessage ? (
                    <div className="search-provider-message error-line">{scFailureMessage}</div>
                  ) : null}
                  {showTab('tracks') && scTracks.length > 0 ? (
                    <section className="search-result-kind">
                      {tab === 'all' ? <h3 className="search-kind-title">{t('Tracks')}</h3> : null}
                      <div className="sc-list">
                        {scTracks.map((track) => {
                          const unified = scTrackToUnified(track)
                          const idx = playableIdx.get(track.id)
                          return (
                            <div
                              key={track.id}
                              className={'sc-row' + (idx === undefined ? ' is-disabled' : '')}
                              onClick={() => playSoundCloud(track)}
                              onContextMenu={(event) => {
                                event.preventDefault()
                                event.stopPropagation()
                                scRowMenus.current.get(track.id)?.openAt(event.clientX, event.clientY)
                              }}
                            >
                              <ScArtwork url={track.artworkUrl} title={track.title} compact />
                              <div className="sc-meta">
                                <span className="sc-title">{track.title}</span>
                                <span className="sc-artist">{track.artist}</span>
                              </div>
                              {idx === undefined ? (
                                <span className="sc-duration"><Lock size={13} /></span>
                              ) : (
                                <span className="sc-duration">{fmtTime(unified.durationSec)}</span>
                              )}
                              {unified.externalUrl ? (
                                <button
                                  className="icon-btn sc-open"
                                  aria-label={t('Open on SoundCloud')}
                                  onClick={(event) => {
                                    event.stopPropagation()
                                    void openExternalUrl(unified.externalUrl ?? '').catch(() => toast.show(t('Could not open external link'), 'error'))
                                  }}
                                >
                                  <ExternalLink size={14} />
                                </button>
                              ) : (
                                <span className="sc-open-spacer" />
                              )}
                              <ScRowMenu
                                ref={(handle) => {
                                  if (handle) scRowMenus.current.set(track.id, handle)
                                  else scRowMenus.current.delete(track.id)
                                }}
                                track={track}
                                unified={unified}
                                onPlay={() => playSoundCloud(track)}
                              />
                            </div>
                          )
                        })}
                      </div>
                    </section>
                  ) : null}

                  {showTab('albums') && scAlbums.length > 0 ? (
                    <section className="search-result-kind">
                      {tab === 'all' ? <h3 className="search-kind-title">{t('Albums')}</h3> : null}
                      <div className="cards-grid cards-grid-tight">
                        {scAlbums.map((playlist) => <ScPlaylistCard key={playlist.id} playlist={playlist} />)}
                      </div>
                    </section>
                  ) : null}

                  {showTab('playlists') && scPlaylistOnly.length > 0 ? (
                    <section className="search-result-kind">
                      {tab === 'all' ? <h3 className="search-kind-title">{t('Playlists')}</h3> : null}
                      <div className="cards-grid cards-grid-tight">
                        {scPlaylistOnly.map((playlist) => <ScPlaylistCard key={playlist.id} playlist={playlist} />)}
                      </div>
                    </section>
                  ) : null}

                  {showTab('artists') && scArtists.length > 0 ? (
                    <section className="search-result-kind">
                      {tab === 'all' ? <h3 className="search-kind-title">{t('Artists')}</h3> : null}
                      <div className="arow-list">
                        {scArtists.map((artist) => <ScArtistRow key={artist.id} artist={artist} />)}
                      </div>
                    </section>
                  ) : null}
                  {scNote ? <div className="sc-toast">{scNote}</div> : null}
                </section>
              ) : null}

              {ytRelevant && (ytProviderPending || (ytTrackMode && ytStatus === 'error') || ytCollectionSections.some((section) => ytCollStatus[section] === 'error') || ytCount > 0) ? (
                <section className="search-provider-group">
                  {providerHeading(t('YouTube Music'), ytCount, 'youtubemusic')}
                  {ytTrackMode && ytStatus === 'loading' && ytHits.length === 0 ? searchSkeleton : null}
                  {ytTrackMode && ytStatus === 'error' && ytHits.length === 0 ? (
                    <div className="search-provider-message muted">{t('YouTube needs yt-dlp')}</div>
                  ) : null}
                  {ytTrackMode && ytHits.length > 0 ? (
                    <section className="search-result-kind">
                      {tab === 'all' ? <h3 className="search-kind-title">{t('Tracks')}</h3> : null}
                      <div className="sc-list">
                        {ytHits.map((hit) => (
                          <div
                            key={hit.id}
                            className="sc-row"
                            onClick={() => player.playTracks([ytHitToUnified(hit)], 0)}
                            onContextMenu={(event) => openYouTubeTrackMenu(event, hit)}
                          >
                            <ScArtwork url={hit.thumbnailUrl} title={hit.title} />
                            <div className="sc-meta">
                              <span className="sc-title">{hit.title}</span>
                              <span className="sc-artist">
                                {ytPending.has(hit.id) ? <Spinner size={10} /> : hit.artist || hit.album || ''}
                              </span>
                            </div>
                            <span className="sc-duration">
                              {ytPending.has(hit.id) ? <Spinner size={10} /> : hit.durationMs > 0 ? fmtTime(hit.durationMs / 1000) : '—'}
                            </span>
                            <button
                              className="icon-btn sc-open"
                              aria-label={t('Open on YouTube')}
                              onClick={(event) => {
                                event.stopPropagation()
                                openYouTube(hit)
                              }}
                            >
                              <ExternalLink size={14} />
                            </button>
                          </div>
                        ))}
                      </div>
                    </section>
                  ) : null}
                  {ytCollectionSections.map((section) => {
                    const hits = ytHitsColl[section]
                    const status = ytCollStatus[section]
                    const label = section === 'albums' ? 'Albums' : section === 'artists' ? 'Artists' : 'Playlists'
                    const kind = section === 'albums' ? 'album' : section === 'artists' ? 'artist' : 'playlist'
                    if (status === 'done' && hits.length === 0) return null
                    return (
                      <section className="search-result-kind" key={section}>
                        {tab === 'all' ? <h3 className="search-kind-title">{t(label)}</h3> : null}
                        {status === 'loading' && hits.length === 0 ? searchSkeleton : null}
                        {status === 'error' && hits.length === 0 ? (
                          <div className="search-provider-message muted">{t('YouTube needs yt-dlp')}</div>
                        ) : null}
                        {hits.length > 0 ? (
                          <div className="cards-grid cards-grid-tight">
                            {hits.map((hit) => {
                              const info = ytInfo[hit.id]
                              const name =
                                section === 'artists'
                                  ? (info?.uploader ?? hit.uploader ?? info?.title ?? hit.title ?? null)
                                  : section === 'albums'
                                    ? ((info?.title ?? hit.title)?.replace(/^Album - /i, '') ?? null)
                                    : (info?.title ?? hit.title ?? null)
                              return (
                                <YtCard
                                  key={hit.id}
                                  kind={kind}
                                  id={hit.id}
                                  name={name}
                                  sub={info?.uploader ?? hit.uploader ?? null}
                                  count={info?.count ?? hit.count ?? null}
                                  thumbnailUrl={info?.thumbnailUrl ?? hit.thumbnailUrl}
                                  fallbackUrls={info?.thumbnailUrls ?? hit.thumbnailUrls}
                                  pending={!info && !hit.metadataComplete}
                                />
                              )
                            })}
                          </div>
                        ) : null}
                      </section>
                    )
                  })}
                </section>
              ) : null}

              {showNoResults ? (
                <EmptyState title={`${t('No results for')} "${trimmed}"`} hint={t('Check the spelling or try a shorter term.')} />
              ) : null}
            </div>
          </div>
        </>
      ) : null}
    </div>
  )
}
