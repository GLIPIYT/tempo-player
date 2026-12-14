import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { ChevronDown, Headphones, MicVocal, Music2, Pause, Play, Search, Star, StarOff } from 'lucide-react'
import { useNav } from '../state/nav'
import { api } from '../api/client'
import type { Artist } from '../types/models'
import { useAsync } from '../hooks/useAsync'
import { useLibraryVersion } from '../hooks/useLibraryVersion'
import { resolveLang, useT } from '../i18n'
import { formatCount } from '../i18n/count'
import { useSettings } from '../state/settings'
import { usePlayerActions, usePlayerField } from '../player'
import { tracksToUnified } from '../utils/unified'
import { bumpLibraryVersion } from '../utils/libraryVersion'
import { openContextMenu, type ContextMenuItem } from '../components/common/ContextMenu'
import Cover from '../components/common/Cover'
import EmptyState from '../components/common/EmptyState'
import CacheBadge from '../soundcloud/CacheBadge'
import { normalizeSearchText } from '../utils/searchText'
import { Icon, SearchBox, SortBy } from '../components/library/CatalogControls'
import '../components/common/collectionDesign.css'
import '../components/library/catalog.css'

const INITIAL_CATALOG_ROWS = 6
const CATALOG_BATCH_ROWS = 6
const CATALOG_ROW_HEIGHT = 98
const CATALOG_OVERSCAN_ROWS = 2

type ArtistActions = {
  onOpen: (artist: Artist) => void
  onContextMenu: (event: ReactMouseEvent, artist: Artist) => void
  onPlay: (artistId: number) => void
  onFavorite: (artistId: number) => void
  favorites: Set<number>
  playing: string | null
  t: (key: string) => string
  lang: 'en' | 'ru'
}

function ArtistTile({ artist, index, actions, plays, onKey }: {
  artist: Artist
  index: number
  actions: ArtistActions
  plays?: number
  onKey?: (e: ReactKeyboardEvent<HTMLButtonElement>, index: number, action: 'open' | 'play') => void
}) {
  const { t, lang, favorites, playing, onFavorite, onPlay, onOpen, onContextMenu } = actions
  const saved = favorites.has(artist.id)
  const active = playing === artist.name
  const ranked = plays !== undefined
  const lead = ranked && index === 0
  const count = formatCount(artist.trackCount ?? 0, 'track', t, lang)
  const category = ranked && new Intl.PluralRules(lang).select(plays)
  const unit = lang === 'ru' ? category === 'one' ? 'прослушивание' : category === 'few' ? 'прослушивания' : t('plays')
    : plays === 1 ? 'play' : t('plays')

  return <article className={ranked ? 'spotlight' : 'artist-tile'} data-artist-index={index} data-playing={active}
    onContextMenu={e => onContextMenu(e, artist)}>
    <button className="artist-open artists-catalog-open" onClick={() => onOpen(artist)} title={artist.name}
      onKeyDown={e => onKey?.(e, index, 'open')}>
      <span className={ranked ? 'artist-wall' : 'sleeve'} aria-hidden="true">
        <CacheBadge kind="artist" scId={null} localId={artist.id}>
          <Cover path={artist.imagePath} label={artist.name} size={lead ? 512 : ranked ? 300 : 58}
            thumbnailOnly loading={lead ? 'eager' : 'lazy'} fetchPriority={lead ? 'high' : 'auto'}/>
        </CacheBadge>
      </span>
      {ranked && <span className="rank">{String(index + 1).padStart(2, '0')}</span>}
      <span className="artist-name"><b>{artist.name}</b>
        <small>{ranked ? <><Headphones size={13}/>{plays.toLocaleString(lang)} {unit}</> :
          <><Music2 size={12}/><span>{count}</span></>}</small>
      </span>
    </button>
    <Icon className="star" label={t(saved ? 'Remove from favorites' : 'Add to favorites') + ' • ' + artist.name}
      pressed={saved} onClick={() => onFavorite(artist.id)}><Star size={15} fill={saved ? 'currentColor' : 'none'}/></Icon>
    <button className="tool play-artist artists-catalog-play" disabled={!artist.trackCount}
      aria-label={t(active ? 'Pause' : 'Play all') + ' • ' + artist.name}
      onClick={() => onPlay(artist.id)} onKeyDown={e => onKey?.(e, index, 'play')}>
      {active ? <Pause size={15} fill="currentColor"/> : <Play size={15} fill="currentColor"/>}
    </button>
  </article>
}

function ArtistCatalog({ items, actions }: { items: Artist[]; actions: ArtistActions }) {
  const { t, lang } = actions
  const grid = useRef<HTMLDivElement>(null)
  const loadMore = useRef<HTMLDivElement>(null)
  const [columns, setColumns] = useState(6)
  const [loadedCount, setLoadedCount] = useState(0)
  const [windowRows, setWindowRows] = useState({ start: 0, end: INITIAL_CATALOG_ROWS + CATALOG_OVERSCAN_ROWS })
  const [pendingFocus, setPendingFocus] = useState<{ index: number; action: 'open' | 'play' } | null>(null)
  const totalRows = Math.ceil(items.length / columns)

  useLayoutEffect(() => {
    const container = grid.current
    if (!container) return
    const root = container.closest('.app-content') as HTMLElement | null
    const gridNode = container.querySelector<HTMLDivElement>('.artists-catalog-grid')
    let frame = 0

    const measure = () => {
      if (!gridNode) return
      const template = window.getComputedStyle(gridNode).gridTemplateColumns
      const nextColumns = template.trim().split(/\s+/).filter(Boolean).length
      if (nextColumns > 0) setColumns((current) => current === nextColumns ? current : nextColumns)

      const containerRect = container.getBoundingClientRect()
      const scale = container.offsetWidth > 0 ? containerRect.width / container.offsetWidth : 1
      const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1
      const rootRect = root?.getBoundingClientRect()
      const relativeTop = rootRect ? (rootRect.top - containerRect.top) / safeScale : -containerRect.top / safeScale
      const viewportHeight = rootRect ? rootRect.height / safeScale : window.innerHeight
      const start = Math.max(0, Math.floor(relativeTop / CATALOG_ROW_HEIGHT) - CATALOG_OVERSCAN_ROWS)
      const end = Math.min(
        totalRows,
        Math.max(start + 1, Math.ceil((relativeTop + viewportHeight) / CATALOG_ROW_HEIGHT) + CATALOG_OVERSCAN_ROWS),
      )
      setWindowRows((current) => current.start === start && current.end === end ? current : { start, end })
    }

    measure()
    const schedule = () => {
      if (frame) return
      frame = window.requestAnimationFrame(() => {
        frame = 0
        measure()
      })
    }

    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule)
    if (observer) {
      observer.observe(container)
      if (root) observer.observe(root)
    }
    root?.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', schedule)
    if (!root) window.addEventListener('scroll', schedule, { passive: true })
    return () => {
      observer?.disconnect()
      root?.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      if (!root) window.removeEventListener('scroll', schedule)
      if (frame) window.cancelAnimationFrame(frame)
    }
  }, [totalRows])

  const initialCount = Math.min(items.length, columns * INITIAL_CATALOG_ROWS)
  const visibleCount = Math.min(items.length, Math.max(loadedCount, initialCount))
  const remainingCount = items.length - visibleCount
  const firstIndex = Math.min(visibleCount, windowRows.start * columns)
  const endIndex = Math.min(visibleCount, windowRows.end * columns)
  const addRows = useCallback(() => {
    setLoadedCount((current) => Math.min(
      items.length,
      Math.max(current, visibleCount) + columns * CATALOG_BATCH_ROWS,
    ))
  }, [columns, items.length, visibleCount])

  useEffect(() => {
    const sentinel = loadMore.current
    if (!sentinel || remainingCount <= 0 || typeof IntersectionObserver === 'undefined') return
    const scrollRoot = sentinel.closest('.app-content')
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) addRows()
    }, { root: scrollRoot, rootMargin: '360px 0px' })
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [addRows, remainingCount])

  useLayoutEffect(() => {
    if (pendingFocus === null) return
    const article = grid.current?.querySelector<HTMLElement>('[data-artist-index="' + pendingFocus.index + '"]')
    const target = article?.querySelector<HTMLButtonElement>('.artists-catalog-' + pendingFocus.action)
    target?.focus()
    setPendingFocus(null)
  }, [pendingFocus, windowRows, visibleCount])

  const handleCatalogKey = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    index: number,
    action: 'open' | 'play',
  ) => {
    if (event.key !== 'Tab') return

    const lastIndex = endIndex - 1
    const lastAction = (items[lastIndex]?.trackCount ?? 0) > 0 ? 'play' : 'open'
    if (!event.shiftKey && index === lastIndex && action === lastAction && index + 1 < items.length) {
      event.preventDefault()
      const nextIndex = index + 1
      const nextRow = Math.floor(nextIndex / columns)
      setLoadedCount((current) => Math.min(
        items.length,
        Math.max(current, visibleCount) + (nextIndex >= visibleCount ? columns * CATALOG_BATCH_ROWS : 0),
      ))
      setWindowRows({ start: Math.max(0, nextRow - CATALOG_OVERSCAN_ROWS), end: nextRow + INITIAL_CATALOG_ROWS + CATALOG_OVERSCAN_ROWS })
      setPendingFocus({ index: nextIndex, action: 'open' })
      return
    }

    const firstIndexInWindow = Math.min(visibleCount, windowRows.start * columns)
    if (event.shiftKey && index === firstIndexInWindow && action === 'open' && index > 0) {
      event.preventDefault()
      const previousIndex = index - 1
      const previousAction = (items[previousIndex]?.trackCount ?? 0) > 0 ? 'play' : 'open'
      const previousRow = Math.floor(previousIndex / columns)
      setWindowRows({ start: Math.max(0, previousRow - CATALOG_OVERSCAN_ROWS), end: previousRow + INITIAL_CATALOG_ROWS + CATALOG_OVERSCAN_ROWS })
      setPendingFocus({ index: previousIndex, action: previousAction })
    }
  }

  return (
    <>
      <div
        className="artists-catalog-window"
        ref={grid}
        style={{ height: Math.ceil(visibleCount / columns) * CATALOG_ROW_HEIGHT, '--artists-catalog-row-height': CATALOG_ROW_HEIGHT + 'px' } as CSSProperties}
      >
        <div className="artists-catalog-grid directory" style={{ top: windowRows.start * CATALOG_ROW_HEIGHT }}>
          {items.slice(firstIndex, endIndex).map((artist, offset) =>
            <ArtistTile key={artist.id} artist={artist} index={firstIndex + offset} actions={actions} onKey={handleCatalogKey}/>
          )}
        </div>
      </div>
      {remainingCount > 0 ? (
        <div className="artists-catalog-more" ref={loadMore}>
          <button
            type="button"
            aria-label={t('Load more') + ' ' + formatCount(remainingCount, 'artist', t, lang)}
            title={t('Load more')}
            onClick={addRows}
          >
            <ChevronDown size={16} />
          </button>
        </div>
      ) : null}
    </>
  )
}

export default function ArtistsPage() {
  const { navigate } = useNav()
  const t = useT()
  const { settings } = useSettings()
  const lang = resolveLang(settings.lang)
  const player = usePlayerActions()
  const version = useLibraryVersion()
  const { data, loading, error } = useAsync(() => api.listArtists(''), [version])
  const stats = useAsync(api.libraryArtistPlays, [version])
  const saved = useAsync(api.listFavoriteArtists, [version])
  const favorites = useMemo(() => new Set(saved.data?.map(item => item.id)), [saved.data])
  const plays = useMemo(() => new Map(stats.data ?? []), [stats.data])
  const [query, setQuery] = useState('')
  const [favoritesOnly, setFavoritesOnly] = useState(false)
  const [expanded, setExpanded] = useState(true)
  const [sort, setSort] = useState<'name' | 'count' | 'plays'>('name')
  const search = normalizeSearchText(query.trim())
  const current = usePlayerField('currentTrack')
  const playing = usePlayerField('isPlaying') ? current?.artists[0] ?? null : null
  const featured = useMemo(() => {
    const byId = new Map((data ?? []).map(artist => [artist.id, artist]))
    const top: Artist[] = []
    for (const id of plays.keys()) {
      const artist = byId.get(id)
      if (artist && artist.trackCount) top.push(artist)
      if (top.length === 9) break
    }
    return top
  }, [data, plays])
  const browse = !search && !favoritesOnly && featured.length > 0
  const showTop = browse && expanded
  const visibleArtists = useMemo(() => {
    const compare = new Intl.Collator(lang, { numeric: true, sensitivity: 'base' }).compare
    return (data ?? []).filter(artist =>
      (!showTop || !featured.includes(artist)) && (!favoritesOnly || favorites.has(artist.id)) &&
      (!search || normalizeSearchText(artist.name).includes(search)),
    ).sort((a, b) => {
      const delta = sort === 'plays' ? (plays.get(b.id) ?? 0) - (plays.get(a.id) ?? 0) :
        sort === 'count' ? (b.trackCount ?? 0) - (a.trackCount ?? 0) : 0
      return delta || compare(a.name, b.name)
    })
  }, [data, favorites, favoritesOnly, featured, lang, plays, search, showTop, sort])

  const playArtist = async (artistId: number) => {
    try {
      const tracks = await api.getArtistTracks(artistId)
      if (tracks.length > 0) player.playTracks(tracksToUnified(tracks), 0)
    } catch {}
  }

  const toggleFavorite = (id: number) => {
    void api.toggleFavoriteArtist(id).then(() => bumpLibraryVersion()).catch(() => saved.reload())
  }
  const artistMenu = (event: ReactMouseEvent, artist: Artist) => {
    event.preventDefault()
    const favorite = favorites.has(artist.id)
    const items: ContextMenuItem[] = [
      { id: 'play', label: t('Play all'), icon: <Play size={13}/>, disabled: !artist.trackCount,
        onSelect: () => void playArtist(artist.id) },
      { id: 'fav', label: t(favorite ? 'Remove from favorites' : 'Add to favorites'),
        icon: favorite ? <StarOff size={13}/> : <Star size={13}/>, onSelect: () => toggleFavorite(artist.id) },
    ]
    openContextMenu({ target:'artist', x: event.clientX, y: event.clientY, title: artist.name, items })
  }
  const actions: ArtistActions = {
    lang, t, favorites, playing, onFavorite: toggleFavorite, onContextMenu: artistMenu,
    onOpen: artist => navigate({ name: 'artist', id: artist.id }),
    onPlay: id => {
      const artist = data?.find(item => item.id === id)
      if (artist?.name === playing) player.toggle()
      else void playArtist(id)
    },
  }
  const orders = { name: t('By name'), count: t('By track count'), plays: t('By plays') }
  return <div className="page media-catalog">
    <header className="artist-heading">
      <h1>{t('Artists')}{data && <span className="collection-count">{data.length}</span>}</h1>
      <SearchBox value={query} onChange={setQuery} label={t('Search artists')} clearLabel={t('Clear search')}/>
      <button className="secondary" aria-pressed={favoritesOnly} onClick={() => setFavoritesOnly(!favoritesOnly)}>
        <Star size={15} fill={favoritesOnly ? 'currentColor' : 'none'}/>{t('Favorites')}
      </button>
    </header>
    {(error || saved.error || stats.error) && <div className="error-line">{error || saved.error || stats.error}</div>}
    {loading && !data ? <div className="muted">{t('Loading…')}</div> : !data ? null : data.length === 0 ?
      <EmptyState icon={<MicVocal size={34}/>} title={t('No artists found')} hint={t('Artists appear after your library has been scanned.')}/> :
      <>
        {browse && <section>
          <h2><button className="fold" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {t('Most played')}<ChevronDown size={18}/></button></h2>
          {expanded && <div className="highlights">
            {featured.map((artist, index) => <ArtistTile key={artist.id} artist={artist} actions={actions}
              index={index} plays={plays.get(artist.id)}/>)}
          </div>}
        </section>}
        {(!showTop || visibleArtists.length > 0) && <section>
          <div className="bar">
            <h2>{t(favoritesOnly ? 'Favorites' : search ? 'Search results' : showTop ? 'Other artists' : 'All artists')}
              <span>{visibleArtists.length}</span></h2>
            <SortBy label={t('Sort by')} value={sort} options={orders} onChange={setSort}/>
          </div>
          {visibleArtists.length ? <ArtistCatalog key={[search, favoritesOnly, sort, showTop].join('/')}
            items={visibleArtists} actions={actions}/> :
            <div className="empty"><Search size={24}/>{t('No artists match')}
              <button onClick={() => { setQuery(''); setFavoritesOnly(false) }}>{t('Reset filters')}</button>
            </div>}
        </section>}
      </>}
  </div>
}
