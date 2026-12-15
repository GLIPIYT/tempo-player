import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type CSSProperties, type MouseEvent, type PointerEvent } from 'react'
import { AudioLines, ChevronLeft, ChevronRight, Download, LoaderCircle, Play, RefreshCw, Sparkles } from 'lucide-react'
import type { ScTrack } from '../../types/models'
import { useT } from '../../i18n'
import { beginTrackDrag, consumeDragClick } from '../../dnd/trackDrag'
import { useSoundCloudGenreRecommendations } from '../../hooks/useSoundCloudGenreRecommendations'
import { getTrackCacheProgress, subscribeTrackCacheProgress } from '../../soundcloud/cacheJobs'
import { useSettings } from '../../state/settings'
import ScArtwork from '../common/ScArtwork'
import { transientSoundCloudTrack } from '../../utils/transientTracks'
import { HomeLike } from './HomeTrackRows'
import HomeSectionTitle from './HomeSectionTitle'
import { HOME_RAIL_GAP, onHomeRailKeyDown, scrollHomeRail, useRecommendationRail } from './useRecommendationRail'

interface RecommendationsShelfProps {
  recent?: ReactNode
  cardSize: number
  tracks: ScTrack[]
  favoriteGenre: { key: string; label: string } | null
  loading: boolean
  error: string | null
  persistenceError: string | null
  hasLoaded: boolean
  hasMore: boolean
  exhausted: boolean
  retryAt: number | null
  cachedTrackIds: ReadonlySet<string>
  onPlay: (index: number) => void
  onPlayFavoriteGenre: (tracks: ScTrack[], index: number) => void
  onTrackMenu: (event: MouseEvent, track: ScTrack, playNow: () => void, isGenre: boolean) => void
  onCache: (track: ScTrack) => void
  onDropToPlaylist: (playlistId: number, track: ScTrack) => void
  onRetry: () => void
  onLoadMore: () => void
  onNearViewport: () => void
  onImpression: (trackKey: string) => void
  onVisibleIds: (ids: string[]) => void
  onTrimPassed: (trackKeys: string[]) => void
  onSectionMenu: (event: MouseEvent) => void
}

interface RecommendationCacheControlProps {
  track: ScTrack
  cached: boolean
  onCache: (track: ScTrack) => void
}

const RecommendationCacheControl = memo(function RecommendationCacheControl({ track, cached, onCache }: RecommendationCacheControlProps) {
  const t = useT()
  const subscribe = useCallback((listener: () => void) => subscribeTrackCacheProgress(track.id, listener), [track.id])
  const getSnapshot = useCallback(() => getTrackCacheProgress(track.id), [track.id])
  const progress = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)

  if (progress) {
    if (progress.state === 'failed') {
      return (
        <button
          type="button"
          className={`home-recommendation-cache is-failed${progress.exiting ? ' is-exiting' : ''}`}
          aria-label={`${t('Retry')}: ${track.title}`}
          title={progress.error || t('Caching failed')}
          onClick={() => onCache(track)}
        >
          <RefreshCw size={13} />
        </button>
      )
    }
    const percent = progress.state === 'done'
      ? 100
      : typeof progress.progress === 'number' && Number.isFinite(progress.progress)
        ? Math.min(99, Math.max(0, Math.round(progress.progress * 100)))
        : progress.totalBytes > 0
          ? Math.min(99, Math.round(progress.downloadedBytes / progress.totalBytes * 100))
          : null
    const progressRing = percent ?? 12
    return (
      <button
        type="button"
        className={`home-recommendation-cache is-progress${percent === null ? ' is-indeterminate' : ''}${progress.exiting ? ' is-exiting' : ''}`}
        style={{ '--cache-progress': `${progressRing}%` } as CSSProperties}
        aria-label={`${t('Caching…')}${percent === null ? '' : ` ${percent}%`}: ${track.title}`}
        title={`${t('Caching…')}${percent === null ? '' : ` ${percent}%`}`}
        disabled
      >
        <span className="home-cache-spinner" aria-hidden="true"><LoaderCircle size={17} strokeWidth={1.8} /></span>
        <span className="home-cache-percent" aria-hidden="true">{percent === null ? '' : `${percent}%`}</span>
      </button>
    )
  }

  if (!/^[1-9]\d*$/.test(track.id) || cached) return null
  return (
    <button
      type="button"
      className="home-recommendation-cache"
      aria-label={`${t('Cache track')}: ${track.title}`}
      title={t('Cache track')}
      onClick={() => onCache(track)}
    >
      <Download size={13} />
    </button>
  )
})

export default function RecommendationsShelf({
  recent,
  cardSize,
  tracks,
  favoriteGenre,
  loading,
  error,
  persistenceError,
  hasLoaded,
  hasMore,
  exhausted,
  retryAt,
  cachedTrackIds,
  onPlay,
  onPlayFavoriteGenre,
  onTrackMenu,
  onCache,
  onDropToPlaylist,
  onRetry,
  onLoadMore,
  onNearViewport,
  onImpression,
  onVisibleIds,
  onTrimPassed,
  onSectionMenu,
}: RecommendationsShelfProps) {
  const t = useT()
  const { settings } = useSettings()
  const step = cardSize + HOME_RAIL_GAP
  const artworkPixels = cardSize * (Math.max(50, Math.min(200, settings.font.uiScalePct)) / 100) * (window.devicePixelRatio || 1)
  const resolution = artworkPixels <= 200 ? 'small-card' : 'card'
  const {
    tracks: favoriteGenreTracks,
    cachedTrackIds: genreCachedIds,
    loading: genreLoading,
    error: genreError,
    hasMore: genreHasMore,
    loadMore: loadMoreGenre,
    retry: retryGenre,
  } = useSoundCloudGenreRecommendations(favoriteGenre, tracks)
  const genreCachedTrackIds = useMemo(() => new Set([...cachedTrackIds, ...genreCachedIds]), [cachedTrackIds, genreCachedIds])
  const sectionRef = useRef<HTMLElement>(null)
  const mainRail = useRecommendationRail(tracks.length, step)
  const genreRail = useRecommendationRail(favoriteGenreTracks.length, step)
  const { ref: railRef, measure: measureMainRail } = mainRail
  const { ref: genreRailRef } = genreRail
  const mainMounted = mainRail.end > mainRail.start
  const genreMounted = genreRail.end > genreRail.start
  const endRef = useRef<HTMLSpanElement>(null)
  const genreEndRef = useRef<HTMLSpanElement>(null)
  const trimAnchor = useRef<{ id: string; position: number } | null>(null)
  const trimFrame = useRef<number | null>(null)
  const [expiredRetryAt, setExpiredRetryAt] = useState<number | null>(() => retryAt === null || retryAt <= Date.now() ? retryAt : null)
  const coolingDown = retryAt !== null && retryAt > Date.now() && expiredRetryAt !== retryAt

  useEffect(() => {
    const section = sectionRef.current
    if (!section) return
    if (typeof IntersectionObserver === 'undefined') {
      onNearViewport()
      return
    }
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return
      observer.disconnect()
      onNearViewport()
    }, { rootMargin: '420px 0px' })
    observer.observe(section)
    return () => observer.disconnect()
  }, [onNearViewport])

  useEffect(() => {
    if (!retryAt || retryAt <= Date.now()) {
      setExpiredRetryAt(retryAt)
      return
    }
    const timer = window.setTimeout(() => setExpiredRetryAt(retryAt), retryAt - Date.now())
    return () => window.clearTimeout(timer)
  }, [retryAt])

  useEffect(() => {
    const rail = railRef.current, end = endRef.current
    if (!mainMounted || !rail || !end || !hasMore || loading || error || coolingDown || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) onLoadMore()
    }, { root: rail, rootMargin: '0px 300px', threshold: 0 })
    observer.observe(end)
    return () => observer.disconnect()
  }, [tracks, hasMore, loading, error, coolingDown, onLoadMore, railRef, mainMounted])

  useEffect(() => {
    const rail = genreRailRef.current, end = genreEndRef.current
    if (!genreMounted || !rail || !end || !genreHasMore || genreLoading || genreError
      || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) loadMoreGenre()
    }, { root: rail, rootMargin: '0px 300px', threshold: 0 })
    observer.observe(end)
    return () => observer.disconnect()
  }, [favoriteGenreTracks, genreHasMore, genreLoading, genreError, loadMoreGenre, genreRailRef, genreMounted])

  const hasTracks = tracks.length > 0
  useEffect(() => {
    const section = sectionRef.current, rail = railRef.current
    if (!hasTracks || !section || !rail || typeof IntersectionObserver === 'undefined') return
    const timers = new Map<string, ReturnType<typeof setTimeout>>()
    const visible = new Set<string>()
    const recorded = new Set<string>()
    let reportedVisible: Set<string> | null = null
    let sectionVisible = false
    const stop = (id: string) => { const timer = timers.get(id); if (timer) clearTimeout(timer); timers.delete(id) }
    const sync = (force = false) => {
      const allowed = sectionVisible && document.visibilityState === 'visible'
      const visibleIds = allowed ? [...visible] : []
      if (force || reportedVisible === null || visibleIds.length !== reportedVisible.size
        || visibleIds.some(id => !reportedVisible!.has(id))) {
        reportedVisible = new Set(visibleIds)
        onVisibleIds(visibleIds)
      }
      for (const id of timers.keys()) if (!allowed || !visible.has(id)) stop(id)
      if (!allowed) return
      for (const id of visible) {
        if (timers.has(id) || recorded.has(id)) continue
        timers.set(id, setTimeout(() => {
          timers.delete(id)
          if (!sectionVisible || document.visibilityState !== 'visible' || !visible.has(id)) return
          recorded.add(id)
          onImpression(`soundcloud:${id}`)
        }, 750))
      }
    }
    // Viewport root includes overflow clipping and page scrolling; no prefetch margin.
    const cardsObserver = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const id = (entry.target as HTMLElement).dataset.trackId!
        if (entry.isIntersecting && entry.intersectionRatio >= 0.5) visible.add(id)
        else { visible.delete(id); stop(id) }
      }
      sync()
    }, { threshold: [0, 0.5, 1] })
    const sectionObserver = new IntersectionObserver(entries => {
      sectionVisible = entries.some(entry => entry.isIntersecting)
      sync()
    }, { threshold: 0 })
    sectionObserver.observe(section)
    const observed = new Set<HTMLElement>()
    const observeMounted = () => {
      const mounted = new Set(rail.querySelectorAll<HTMLElement>('[data-track-id]'))
      for (const card of observed) {
        if (mounted.has(card)) continue
        const id = card.dataset.trackId!
        cardsObserver.unobserve(card)
        observed.delete(card)
        visible.delete(id)
        stop(id)
      }
      for (const card of mounted) {
        if (observed.has(card)) continue
        observed.add(card)
        cardsObserver.observe(card)
      }
      sync()
    }
    const rowObserver = new MutationObserver(observeMounted)
    const row = rail.firstElementChild
    if (row) rowObserver.observe(row, { childList: true })
    observeMounted()
    const onVisibilityChange = () => sync(true)
    document.addEventListener('visibilitychange', onVisibilityChange)
    const cacheTimer = setInterval(() => sync(true), 60_000)
    return () => {
      rowObserver.disconnect(); cardsObserver.disconnect(); sectionObserver.disconnect()
      document.removeEventListener('visibilitychange', onVisibilityChange)
      clearInterval(cacheTimer)
      for (const id of timers.keys()) stop(id)
      onVisibleIds([])
    }
  }, [hasTracks, railRef, onImpression, onVisibleIds])

  const trimPassed = useCallback(() => {
    if (trimFrame.current !== null) return
    trimFrame.current = window.requestAnimationFrame(() => {
      trimFrame.current = null
      const rail = railRef.current
      if (!rail || tracks.length < 280 || trimAnchor.current) return
      const fullyPassed = Math.floor((rail.scrollLeft - cardSize) / step) + 1
      const count = Math.min(20, fullyPassed)
      if (count <= 0) return
      const anchor = tracks[count]
      trimAnchor.current = { id: anchor.id, position: rail.scrollLeft / step - count }
      onTrimPassed(tracks.slice(0, count).map(track => `soundcloud:${track.id}`))
    })
  }, [onTrimPassed, tracks, railRef, cardSize, step])

  useEffect(() => () => {
    if (trimFrame.current !== null) window.cancelAnimationFrame(trimFrame.current)
  }, [])

  useLayoutEffect(() => {
    const rail = railRef.current
    const anchor = trimAnchor.current
    if (!rail || !anchor) return
    trimAnchor.current = null
    if (tracks[0]?.id !== anchor.id) return
    rail.scrollLeft = anchor.position * step
    measureMainRail()
  }, [tracks, railRef, measureMainRail, step])

  const renderCards = (items: ScTrack[], rail: typeof mainRail, play: (index: number) => void, isGenre: boolean, cachedIds = cachedTrackIds) => items.slice(rail.start, rail.end).map((track, offset) => (
    <div className="home-recommendation-card" key={track.id} data-track-id={track.id}
      onContextMenu={(event) => onTrackMenu(event, track, () => play(rail.start + offset), isGenre)}>
      <button
        type="button"
        className="home-rail-track"
        onClick={() => { if (!consumeDragClick()) play(rail.start + offset) }}
        onPointerDown={(event: PointerEvent<HTMLButtonElement>) => beginTrackDrag({
          e: event,
          title: track.title,
          coverPath: track.artworkUrl,
          allowButtons: true,
          scrollRail: rail.ref.current,
          onDrop: (playlistId) => onDropToPlaylist(playlistId, track),
        })}
      >
        <span className="home-recommendation-cover">
          <ScArtwork url={track.artworkUrl} title={track.title} resolution={resolution} compact={artworkPixels <= 100} loading="lazy" fetchPriority="low" />
          <Play size={22} fill="currentColor" aria-hidden="true" />
        </span>
        <strong title={track.title}>{track.title}</strong>
        <small title={track.artist}>{track.artist}</small>
      </button>
      <HomeLike track={transientSoundCloudTrack(track)} />
      <RecommendationCacheControl track={track} cached={cachedIds.has(track.id)} onCache={onCache} />
    </div>
  ))

  const renderRail = (
    rail: typeof mainRail, sentinel: typeof endRef, label: string, items: ScTrack[],
    play: (index: number) => void, isGenre: boolean, cachedIds?: ReadonlySet<string>, onScroll?: () => void,
  ) => (
    <div className="home-track-rail home-recommendation-rail" ref={rail.ref} onScroll={onScroll}
      onKeyDown={(event) => onHomeRailKeyDown(event, step)} tabIndex={0} aria-label={label}>
      <div className="home-rail-row" style={{
        width: items.length * step - HOME_RAIL_GAP + 1,
        paddingInlineStart: rail.start * step,
      }}>
        {renderCards(items, rail, play, isGenre, cachedIds)}
        <span ref={sentinel} className="home-recommendation-end" aria-hidden="true" />
      </div>
    </div>
  )

  return (
    <section className="home-recommendations" ref={sectionRef} aria-label={t('Recommended for you')}>
      <div className="home-discovery">
        <div className="home-section home-recommendations-panel">
          <div className="home-section-head" onContextMenu={onSectionMenu}>
            <div className="home-recommendations-title">
              <HomeSectionTitle icon={Sparkles}>{t('Recommended for you')}</HomeSectionTitle>
            </div>
            <div className="home-section-tools">
              <button type="button" className="home-small-action" title={t('Play all')} aria-label={t('Play all')} onClick={() => onPlay(0)} disabled={tracks.length === 0}>
                <Play size={14} fill="currentColor" />

              </button>
              {error || persistenceError ? (
                <button type="button" className="btn btn-ghost" onClick={onRetry} disabled={coolingDown || loading}>
                  <RefreshCw size={14} />
                  {t(coolingDown ? 'Retry after cooldown' : 'Try again')}
                </button>
              ) : hasMore ? (
                <button type="button" className="home-small-action" title={t('Load more')} aria-label={t('Load more')} onClick={onLoadMore} disabled={loading || coolingDown}>
                  <RefreshCw size={14} className={loading ? 'spin' : undefined} />
                </button>
              ) : null}
              {tracks.length > 0 && (mainRail.canScrollLeft || mainRail.canScrollRight) ? (
                <div className="home-rail-controls home-recommendations-scroll-controls">
                  <button type="button" aria-label={t('Scroll left')} disabled={!mainRail.canScrollLeft} onClick={() => scrollHomeRail(railRef.current, -1, step)}><ChevronLeft size={15} /></button>
                  <button type="button" aria-label={t('Scroll right')} disabled={!mainRail.canScrollRight} onClick={() => scrollHomeRail(railRef.current, 1, step)}><ChevronRight size={15} /></button>
                </div>
              ) : null}
            </div>
          </div>

          {loading && tracks.length === 0 ? (
            <div className="home-recommendation-skeletons" role="status" aria-label={t('Loading…')}>
              {Array.from({ length: 5 }, (_, index) => <span className="home-recommendation-skeleton" key={index} />)}
            </div>
          ) : tracks.length > 0 ? (
            renderRail(mainRail, endRef, t('Recommended for you'), tracks, onPlay, false, cachedTrackIds, trimPassed)
          ) : error ? (
            <div className="home-recommendation-empty" role="status">{t('Could not load recommendations')}</div>
          ) : (
            <div className="home-recommendation-empty" role="status">
              {t(exhausted ? 'No more recommendations' : hasLoaded ? 'No recommendations yet' : 'SoundCloud recommendations will appear here.')}
            </div>
          )}
          {error || persistenceError ? (
            <small className="home-recommendation-error" role="status">
              {error ? <span>{tracks.length > 0 ? `${t('Could not load recommendations')}: ` : ''}{error}</span> : null}
              {persistenceError ? <span>{t('Could not save recommendations')}: {persistenceError}</span> : null}
            </small>
          ) : null}
          {tracks.length > 0 && (exhausted || coolingDown) ? (
            <small className="muted" role="status">{t(coolingDown ? 'Retry after cooldown' : 'No more recommendations')}</small>
          ) : null}
        </div>
        {recent}
      </div>
      {favoriteGenre ? (
        <div className="home-favorite-genre">
          <div className="home-section-head">
            <div className="home-recommendations-title">
              <HomeSectionTitle icon={AudioLines}>{favoriteGenre.label}</HomeSectionTitle>
            </div>
            <div className="home-section-tools">
              {favoriteGenreTracks.length > 0 ? (
                <button type="button" className="home-small-action" title={t('Play all')} aria-label={t('Play all')} onClick={() => onPlayFavoriteGenre(favoriteGenreTracks, 0)}>
                  <Play size={14} fill="currentColor" />

                </button>
              ) : null}
              {genreError ? (
                <button type="button" className="btn btn-ghost" onClick={retryGenre} disabled={genreLoading}>
                  <RefreshCw size={14} />
                  {t('Try again')}
                </button>
              ) : null}
              {(genreRail.canScrollLeft || genreRail.canScrollRight) && favoriteGenreTracks.length > 0 && <div className="home-rail-controls">
                <button type="button" aria-label={t('Scroll left')} disabled={!genreRail.canScrollLeft} onClick={() => scrollHomeRail(genreRailRef.current, -1, step)}><ChevronLeft size={15} /></button>
                <button type="button" aria-label={t('Scroll right')} disabled={!genreRail.canScrollRight} onClick={() => scrollHomeRail(genreRailRef.current, 1, step)}><ChevronRight size={15} /></button>
              </div>}
            </div>
          </div>
          {genreLoading && favoriteGenreTracks.length === 0 ? (
            <div className="home-recommendation-skeletons" role="status" aria-label={t('Loading…')}>
              {Array.from({ length: 5 }, (_, index) => <span className="home-recommendation-skeleton" key={index} />)}
            </div>
          ) : favoriteGenreTracks.length > 0 ? (
            renderRail(genreRail, genreEndRef, `${favoriteGenre.label} · ${t('Recommended for you')}`, favoriteGenreTracks,
              (index) => onPlayFavoriteGenre(favoriteGenreTracks, index), true, genreCachedTrackIds)
          ) : genreError ? (
            <div className="home-recommendation-empty" role="status">{t('Could not load recommendations')}: {genreError}</div>
          ) : (
            <div className="home-recommendation-empty" role="status">
              {genreLoading ? t('Loading…') : t('No recommendations yet')}
              {genreHasMore && !genreLoading ? (
                <button type="button" className="btn btn-ghost" onClick={loadMoreGenre}>
                  {t('Continue with recommendations')}
                </button>
              ) : null}
            </div>
          )}
        </div>
      ) : null}
    </section>
  )
}
