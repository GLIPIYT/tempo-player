import { useEffect, useMemo, useState } from 'react'
import { Library, TextSearch } from 'lucide-react'
import { api } from '../api/client'
import type { SearchResults, Track } from '../types/models'
import { useSearchQuery } from '../hooks/useSearchQuery'
import { useSettings } from '../state/settings'
import { useLibraryVersion } from '../hooks/useLibraryVersion'
import TrackList from '../components/common/TrackList'
import Cover from '../components/common/Cover'
import EmptyState from '../components/common/EmptyState'
import BrandIcon, { type BrandMark } from '../components/common/BrandIcon'
import { ScArtistRow, ScPlaylistCard } from '../components/common/ScCards'
import YtCard from '../components/common/YtCard'
import { useNav } from '../state/nav'
import { usePlayerActions } from '../player'
import { useT } from '../i18n'
import { ytHitToUnified } from '../providers/youtubeProvider'
import { useAsync } from '../hooks/useAsync'
import { playlistDisplayName } from '../utils/playlists'
import { tracksToUnified } from '../utils/unified'
import { canPlaySoundCloudTrack } from '../soundcloud/playability'
import { soundCloudCover } from '../soundcloud/artwork'
import { normalizeSearchText, normalizeProviderSearchQuery } from '../utils/searchText'
import { YouTubeTracks } from '../features/search/YouTubeTracks'
import { useYouTubeSearch } from '../features/search/useYouTubeSearch'
import { useSoundCloudSearch } from '../features/search/useSoundCloudSearch'
import { SoundCloudTracks, playSoundCloud } from '../features/search/SoundCloudTracks'
import { type Sleeve, SearchHeader, SearchStart, SearchGroup, SearchTabs } from '../features/search/SearchLayout'
import { searchScope, type SearchSource, type SearchTab } from '../features/search/scope'
import '../features/search/search.css'

export default function SearchPage() {
  const t = useT()
  const { settings } = useSettings()
  const [lyricMatches, setLyricMatches] = useState<{ query: string; tracks: Track[] }>({ query: '', tracks: [] })
  const query = useSearchQuery()
  const { navigate } = useNav()
  const version = useLibraryVersion()
  const player = usePlayerActions()
  const [localHits, setResults] = useState<{ query: string; version: number; results: SearchResults }>()
  const [failure, setFailure] = useState<{ query: string; message: string }>()
  const [tab, setTab] = useState<SearchTab>('all')
  const [source, setSource] = useState<SearchSource>('all')
  const trimmed = query.trim()
  const providerQuery = normalizeProviderSearchQuery(trimmed)
  const scope = searchScope(source, tab)
  const wantLocal = scope.library && tab !== 'playlists'
  const wantLists = scope.library && (tab === 'all' || tab === 'playlists') && !!trimmed
  const playlistData = useAsync(() => wantLists ? api.listPlaylists() : Promise.resolve([]), [wantLists, version])
  const lists = useMemo(() => {
    const term = normalizeSearchText(trimmed)
    if (!term || !wantLists) return []
    return (playlistData.data ?? []).filter(item =>
      normalizeSearchText(playlistDisplayName(item, item.name, t)).includes(term))
  }, [trimmed, wantLists, playlistData.data, t])
  const results = wantLocal && localHits?.query === trimmed ? localHits.results : null
  const localReady = !!results && localHits?.version === version
  const error = wantLocal && failure?.query === trimmed ? failure.message : null
  const { scTracks, scPlaylists, scArtists, scPending, scFailureMessage } = useSoundCloudSearch(providerQuery, tab, scope.soundcloud)
  const { ytTrackRequested, ytCollectionSections, ytHits, ytStatus, ytPending, ytHitsColl, ytInfo, ytCollStatus } =
    useYouTubeSearch(providerQuery, tab, scope.youtube)
  const lyricsSearchEnabled = settings.lyrics.cacheOnline && settings.lyrics.searchCached
    && scope.lyrics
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
  useEffect(() => {
    if (!trimmed || !wantLocal || localReady) return
    setFailure(undefined)
    let cancelled = false
    const timer = window.setTimeout(() => {
      void api.searchAll(trimmed).then(results => {
        if (!cancelled) setResults({ query: trimmed, version, results })
      }).catch((cause: unknown) => {
        if (!cancelled && !results) {
          setFailure({ query: trimmed, message: cause instanceof Error ? cause.message : String(cause) })
        }
      })
    }, 250)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [trimmed, version, wantLocal, localReady, results])

  /** "All" shows everything; any other tab narrows to just its own kind. */
  const showTab = (id: SearchTab): boolean => tab === 'all' || tab === id
  // SoundCloud models a release as a playlist with `playlist_type: "album"`, so
  // the two are split here rather than in the API layer.
  const scAlbums = scPlaylists.filter((p) => p.isAlbum)
  const scPlaylistOnly = scPlaylists.filter((p) => !p.isAlbum)

  const libraryCounts = {
    tracks: results?.tracks.length ?? 0,
    albums: results?.albums.length ?? 0,
    playlists: lists.length,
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
    if (scope.library) count += libraryCounts[category]
    if (scope.soundcloud) count += soundCloudCounts[category]

    if (category === 'tracks' && scope.youtube) count += ytHits.length
    if (category !== 'tracks' && scope.youtube) count += ytHitsColl[category].length
    return count
  }
  const countTab = (category: SearchTab): number =>
    category === 'all'
      ? countCategory('tracks') + countCategory('albums') + countCategory('playlists') + countCategory('artists')
      : countCategory(category)
  const currentCount = countTab(tab)

  const localCount = tab === 'all'
    ? libraryCounts.tracks + libraryCounts.albums + libraryCounts.artists + libraryCounts.playlists
    : libraryCounts[tab]
  const scCount = tab === 'all'
    ? soundCloudCounts.tracks + soundCloudCounts.albums + soundCloudCounts.playlists + soundCloudCounts.artists
    : soundCloudCounts[tab]
  const ytTrackMode = ytTrackRequested
  const ytCollectionMode = ytCollectionSections.length > 0
  const ytCount =
    (ytTrackMode ? ytHits.length : 0) +
    ytCollectionSections.reduce((total, section) => total + ytHitsColl[section].length, 0)

  const localRelevant = scope.library
  const localPending = localRelevant && ((wantLocal && !results && !error) || (wantLists && playlistData.loading))
  const scRelevant = scope.soundcloud
  const ytRelevant = ytTrackMode || ytCollectionMode
  const ytProviderPending =
    (ytTrackMode && (ytStatus === 'idle' || ytStatus === 'loading')) ||
    ytCollectionSections.some((section) => ytCollStatus[section] === 'idle' || ytCollStatus[section] === 'loading')
  const lyricCount = lyricsSearchEnabled && lyricMatches.query === trimmed ? lyricMatches.tracks.length : 0
  const lyricPending = lyricsSearchEnabled && trimmed.length > 0 && lyricMatches.query !== trimmed
  const searchPending = localPending || scPending || ytProviderPending || lyricPending
  const ytError = (ytTrackMode && ytStatus === 'error') || ytCollectionSections.some(section => ytCollStatus[section] === 'error')
  const searchError =
    (localRelevant && (error || playlistData.error)) ||
    !!scFailureMessage ||
    (ytRelevant && ytError)
  const showNoResults = trimmed.length > 0 && !searchPending && currentCount === 0 && lyricCount === 0 && !searchError

  const providerHeading = (name: string, count: number, mark: BrandMark | null) => (
    <header className="search-provider-head">
      <span className={'search-provider-mark' + (mark === null ? ' is-library' : '')} aria-hidden="true">
        {mark ? <BrandIcon mark={mark} size={19} brand /> : name === t('Cached lyrics') ? <TextSearch size={18} /> : <Library size={18} />}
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


  if (!trimmed) return <div className="page search-page"><SearchStart source={source} setSource={setSource} /></div>

  const compact = tab === 'all'
  const sleeves: Sleeve[] = []
  const covers = new Set<string>()
  function addCover(path: string | null | undefined, label: string, open: () => void, plays = false, videoId?: string | null) {
    if (!path || sleeves.length >= 3 || covers.has(path)) return
    covers.add(path)
    sleeves.push({ key: path, label: plays ? t('Play') + ' · ' + label : label, plays, open,
      art: <Cover path={path} label={label} size={160} youtubeVideoId={videoId} thumbnailOnly /> })
  }
  if (showTab('tracks')) {
    if (results) results.tracks.slice(0, 6).forEach((song, i) =>
      addCover(song.coverPath, song.title, () => player.playTracks(tracksToUnified(results.tracks), i), true,
        song.source === 'youtube' ? song.externalId : undefined))
    if (scRelevant) for (const song of scTracks.slice(0, 6)) {
      if (canPlaySoundCloudTrack(song)) addCover(soundCloudCover(song), song.title, () => playSoundCloud(scTracks, song), true)
    }
    if (ytTrackMode) for (const song of ytHits.slice(0, 4)) {
      addCover(song.thumbnailUrl, song.title, () => player.playTracks([ytHitToUnified(song)], 0), true, song.id)
    }
  }
  if (showTab('albums')) for (const album of results?.albums.slice(0, 3) ?? []) {
    addCover(album.coverPath, album.title, () => navigate({ name: 'album', id: album.id }))
  }
  if (showTab('artists')) {
    for (const artist of results?.artists.slice(0, 3) ?? []) {
      addCover(artist.imagePath, artist.name, () => navigate({ name: 'artist', id: artist.id }))
    }
    if (scRelevant) for (const artist of scArtists.slice(0, 3)) {
      addCover(artist.avatarUrl, artist.username, () => navigate({ name: 'sc-artist', id: artist.id, artistName: artist.username }))
    }
  }
  for (const list of lists.slice(0, 3)) addCover(list.coverPath, playlistDisplayName(list, list.name, t),
    () => navigate({ name: 'playlist', id: list.id }))
  if (scRelevant) for (const list of scPlaylists) {
    if (showTab(list.isAlbum ? 'albums' : 'playlists')) addCover(list.artworkUrl, list.title, () => navigate({ name: 'sc-playlist', id: list.id }))
  }

  for (const section of ytCollectionSections) {
    const kind = section === 'artists' ? 'artist' : section === 'albums' ? 'album' : 'playlist'
    for (const hit of ytHitsColl[section].slice(0, 3)) {
      const info = ytInfo[hit.id]
      const name = kind === 'artist' ? info?.uploader ?? hit.uploader ?? info?.title ?? hit.title : info?.title ?? hit.title
      if (name) addCover(info?.thumbnailUrl ?? hit.thumbnailUrl, name, () =>
        navigate({ name: 'yt-collection', kind, id: hit.id, ...(kind === 'artist' ? { artistName: name } : {}) }))
    }
  }

  return <div className="page search-page">
    <SearchHeader source={source} setSource={setSource} query={trimmed} sleeves={sleeves} />
    <SearchTabs tab={tab} select={setTab} count={countTab} />
    <div className="search-results-column" key={JSON.stringify([trimmed, tab, source])}>
      {localRelevant && (localPending || error || playlistData.error || localCount > 0) &&
        <section className="search-provider-group">
          {providerHeading(t('Your library'), localCount, null)}
          {localPending && !localCount && searchSkeleton}
          {(error || playlistData.error) && <div className="search-provider-message error-line">{error || playlistData.error}</div>}
          {results && showTab('tracks') && results.tracks.length > 0 &&
            <SearchGroup kind="tracks" title={t('Tracks')} compact={compact} count={results.tracks.length}>
              {limit => <TrackList tracks={results.tracks} limit={limit} showSource showAlbum={!compact} />}
            </SearchGroup>}
          {results && showTab('artists') && results.artists.length > 0 &&
            <SearchGroup kind="artists" title={t('Artists')} compact={compact} count={results.artists.length}>
              {limit => <div className="arow-list">{results.artists.slice(0, limit).map(artist =>
                <button key={artist.id} className="arow" onClick={() => navigate({ name: 'artist', id: artist.id })}>
                  <Cover path={artist.imagePath} label={artist.name} size={40} rounded thumbnailOnly />
                  <span className="arow-name">{artist.name}</span>
                  <span className="arow-meta">{artist.trackCount ?? 0} {t('tracks')}</span>
                </button>)}</div>}
            </SearchGroup>}
          {results && showTab('albums') && results.albums.length > 0 &&
            <SearchGroup kind="albums" title={t('Albums')} compact={compact} count={results.albums.length}>
              {limit => <div className="cards-grid">{results.albums.slice(0, limit).map(album =>
                <button key={album.id} className="card" onClick={() => navigate({ name: 'album', id: album.id })} title={album.title}>
                  <Cover path={album.coverPath} label={album.title} size={152} thumbnailOnly />
                  <span className="card-title">{album.title}</span>
                  <span className="card-sub">{album.artistName ?? t('Unknown artist')}</span>
                </button>)}</div>}
            </SearchGroup>}
          {lists.length > 0 && <SearchGroup kind="playlists" title={t('Playlists')} compact={compact} count={lists.length}>
            {limit => <div className="cards-grid">{lists.slice(0, limit).map(list => {
              const name = playlistDisplayName(list, list.name, t)
              return <button key={list.id} className="card" onClick={() => navigate({ name: 'playlist', id: list.id })} title={name}>
                <Cover path={list.coverPath} label={name} size={152} thumbnailOnly />
                <span className="card-title">{name}</span>
                <span className="card-sub">{list.trackCount ?? 0} {t('tracks')}</span>
              </button>
            })}</div>}
          </SearchGroup>}
        </section>}
      {lyricCount > 0 && <section className="search-provider-group">
        {providerHeading(t('Cached lyrics'), lyricCount, null)}
        <SearchGroup kind="tracks" title={t('Tracks')} compact={compact} count={lyricCount}>
          {limit => <TrackList tracks={lyricMatches.tracks} limit={limit} showSource />}
        </SearchGroup>
      </section>}
      {scRelevant && (scPending || scFailureMessage || scCount > 0) && <section className="search-provider-group">
        {providerHeading('SoundCloud', scCount, 'soundcloud')}
        {scPending && scCount === 0 && searchSkeleton}
        {scFailureMessage && <div className="search-provider-message error-line">{scFailureMessage}</div>}
        {showTab('tracks') && scTracks.length > 0 &&
          <SearchGroup kind="tracks" title={t('Tracks')} compact={compact} count={scTracks.length}>
            {limit => <SoundCloudTracks tracks={scTracks} limit={limit} />}
          </SearchGroup>}
        {showTab('artists') && scArtists.length > 0 &&
          <SearchGroup kind="artists" title={t('Artists')} compact={compact} count={scArtists.length}>
            {limit => <div className="arow-list">{scArtists.slice(0, limit).map(artist => <ScArtistRow key={artist.id} artist={artist} />)}</div>}
          </SearchGroup>}
        {(['albums', 'playlists'] as const).map(kind => {
          const hits = kind === 'albums' ? scAlbums : scPlaylistOnly
          if (!showTab(kind) || !hits.length) return null
          return <SearchGroup key={kind} kind={kind} title={t(kind === 'albums' ? 'Albums' : 'Playlists')} compact={compact} count={hits.length}>
            {limit => <div className="cards-grid">{hits.slice(0, limit).map(list => <ScPlaylistCard key={list.id} playlist={list} />)}</div>}
          </SearchGroup>
        })}
      </section>}
      {ytRelevant && (ytProviderPending || ytError || ytCount > 0) &&
        <section className="search-provider-group">
          {providerHeading('YouTube Music', ytCount, 'youtubemusic')}
          {ytProviderPending && !ytCount && searchSkeleton}
          {ytError && <p className="search-provider-message">{t('YouTube needs yt-dlp')}</p>}
          {ytTrackMode && ytHits.length > 0 && <SearchGroup kind="tracks" title={t('Tracks')} compact={compact} count={ytHits.length}>
            {limit => <YouTubeTracks hits={ytHits} pending={ytPending} limit={limit} />}
          </SearchGroup>}
          {ytCollectionSections.map(section => {
            const hits = ytHitsColl[section]
            if (!hits.length) return null
            const label = section === 'albums' ? 'Albums' : section === 'artists' ? 'Artists' : 'Playlists'
            const kind = section === 'albums' ? 'album' : section === 'artists' ? 'artist' : 'playlist'
            return <SearchGroup key={section} kind={section} title={t(label)} compact={compact} count={hits.length}>
              {limit => <div className="cards-grid">{hits.slice(0, limit).map(hit => {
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
              })}</div>}
            </SearchGroup>
          })}
        </section>}
      {showNoResults && <EmptyState title={t('No results for') + ' «' + trimmed + '»'} hint={t('Check the spelling or try a shorter term.')} />}
    </div>
  </div>
}
