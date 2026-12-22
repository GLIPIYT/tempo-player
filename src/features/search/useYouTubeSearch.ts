import { useEffect, useMemo, useRef, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import { api } from '../../api/client'
import { toast } from '../../components/common/Toast'
import { ytdlpPath } from '../../providers/youtubeProvider'
import type { YtCollectionHit, YtCollectionInfo, YtEnrichment, YtSearchHit } from '../../types/models'
import type { SearchTab, SearchStatus } from './scope'

type YtCollectionSection = 'albums' | 'artists' | 'playlists'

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

const YT_COLLECTION_SECTIONS: YtCollectionSection[] = ['albums', 'artists', 'playlists']

const emptyYtCollectionHits = (): Record<YtCollectionSection, YtCollectionHit[]> => ({
  albums: [],
  artists: [],
  playlists: [],
})

const idleYtCollectionStatuses = (): Record<YtCollectionSection, SearchStatus> => ({
  albums: 'idle',
  artists: 'idle',
  playlists: 'idle',
})

export function useYouTubeSearch(providerQuery: string, tab: SearchTab, enabled: boolean) {
  // Keep the four completed sections of this query only. Unfinished enrichment
  // is cancelled on filter changes and can be requested again on return.
  const [resultsFor, setResultsFor] = useState(providerQuery)
  const completed = useRef(new Set<Exclude<SearchTab, 'all'>>())
  const [ytHits, setYtHits] = useState<YtSearchHit[]>([])
  const [ytStatus, setYtStatus] = useState<SearchStatus>('idle')
  /** Ids whose artist, album and duration have not come back yet. */
  const [ytPending, setYtPending] = useState<ReadonlySet<string>>(new Set())
  /** The enrichment the current results belong to; anything else is stale. */
  const ytJob = useRef('')
  /** Albums, artists and playlists keep results and status independently. */
  const [ytHitsColl, setYtHitsColl] = useState<Record<YtCollectionSection, YtCollectionHit[]>>(emptyYtCollectionHits)
  const [ytInfo, setYtInfo] = useState<Record<string, YtCollectionInfo>>({})
  const [ytCollStatus, setYtCollStatus] = useState<Record<YtCollectionSection, SearchStatus>>(idleYtCollectionStatuses)
  const ytBrowseJobs = useRef<Record<YtCollectionSection, string>>({ albums: '', artists: '', playlists: '' })
  /** Which of YouTube Music's collection sections the current tab is asking for, if any. */
  const ytSection: YtCollectionSection | null =
    tab === 'albums' ? 'albums' : tab === 'artists' ? 'artists' : tab === 'playlists' ? 'playlists' : null
  const ytTrackRequested = enabled && !!providerQuery && (tab === 'all' || tab === 'tracks')
  const ytCollectionSections = useMemo<YtCollectionSection[]>(
    () =>
      !enabled || !providerQuery
        ? []
        : tab === 'all'
          ? YT_COLLECTION_SECTIONS
          : ytSection
            ? [ytSection]
            : [],
    [enabled, tab, providerQuery, ytSection],
  )

  useEffect(() => {
    completed.current.clear()
    setResultsFor(providerQuery)
    setYtStatus('idle')
    setYtHits([])
    setYtPending(new Set())
    setYtCollStatus(idleYtCollectionStatuses())
    setYtHitsColl(emptyYtCollectionHits())
    setYtInfo({})
  }, [providerQuery])

  useEffect(() => {
    if (!ytTrackRequested || completed.current.has('tracks')) return
    setYtStatus('loading')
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
            completed.current.add('tracks')
            setYtPending(new Set())
            return
          }
          const job = `${Date.now()}:${providerQuery}`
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
  }, [providerQuery, ytTrackRequested])

  // Collection search normally includes titles and covers. Bare fallback hits
  // are resolved separately without delaying the already complete cards. In
  // the All view, each collection type starts independently so one slow or
  // failed request cannot hide results from the other types.
  useEffect(() => {
    const missing = ytCollectionSections.filter(section => !completed.current.has(section))
    if (!missing.length) return
    setYtCollStatus(previous => {
      const next = { ...previous }
      for (const section of missing) next[section] = 'loading'
      return next
    })
    let cancelled = false
    const jobs: Partial<Record<YtCollectionSection, string>> = {}
    const timer = window.setTimeout(() => {
      for (const section of missing) {
        void scheduleYtProviderRequest(
          () => api.ytdlpSearchCollections(ytdlpPath(), providerQuery, 12, section),
          () => cancelled,
        )
          .then((hits) => {
            if (cancelled || hits === undefined) return
            setYtHitsColl((previous) => ({ ...previous, [section]: hits }))
            const unresolved = hits.filter((hit) => !hit.metadataComplete)
            if (unresolved.length === 0) {
              completed.current.add(section)
              setYtCollStatus((previous) => ({ ...previous, [section]: 'done' }))
              return
            }
            const job = 'browse:' + Date.now() + ':' + section + ':' + providerQuery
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
  }, [providerQuery, ytCollectionSections])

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
      if (!payload.error) completed.current.add('tracks')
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
      if (section) {
        completed.current.add(section)
        setYtCollStatus((previous) => ({ ...previous, [section]: 'done' }))
      }
    }).then((fn) => {
      if (done) fn()
      else stop = fn
    })
    return () => {
      done = true
      stop?.()
    }
  }, [])

  if (resultsFor !== providerQuery) return {
    ytTrackRequested, ytCollectionSections, ytHits: [], ytStatus: 'idle' as const, ytPending,
    ytHitsColl: emptyYtCollectionHits(), ytInfo, ytCollStatus: idleYtCollectionStatuses(),
  }
  return { ytTrackRequested, ytCollectionSections, ytHits, ytStatus, ytPending, ytHitsColl, ytInfo, ytCollStatus }
}
