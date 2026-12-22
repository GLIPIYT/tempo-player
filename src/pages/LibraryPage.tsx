import { useRef, useState } from 'react'
import { Check, FolderPlus, Heart, LayoutGrid, List, Music2, Play, RefreshCw, RotateCw, Shuffle, X } from 'lucide-react'
import { api } from '../api/client'
import type { LibraryOverview, SourceId } from '../types/models'
import { useAsync } from '../hooks/useAsync'
import { useFolders } from '../hooks/useFolders'
import { useLibraryVersion } from '../hooks/useLibraryVersion'
import { useScanProgress } from '../hooks/useScanProgress'
import { resolveLang, useT } from '../i18n'
import { useFormatCount } from '../i18n/count'
import { useSettings } from '../state/settings'
import { usePlayerField } from '../player'
import ScanLine from '../components/common/ScanLine'
import TrackSourceIcon from '../components/common/TrackSourceIcon'
import CoverWheel from '../components/library/CoverWheel'
import { Icon, SearchBox, SortBy } from '../components/library/CatalogControls'
import { StorageMeter, formatSize } from '../components/library/StorageMeter'
import LibrarySongs, { Artwork } from '../components/library/LibrarySongs'
import { isCurrent } from '../components/common/TrackNumber'
import { useLibraryTracks } from '../components/library/useLibraryTracks'
import '../components/common/collectionDesign.css'
import '../components/library/catalog.css'
import '../components/library/libraryHero.css'

const filters = { all: 'All tracks', recent: 'Recent', popular: 'Most played', unplayed: 'Never played', likes: 'Likes' }

function Sources({ source, select, info, reload }: {
  source: SourceId | 'all'
  select: (next: SourceId | 'all') => void
  info: LibraryOverview | null
  reload: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const t = useT()
  const lang = resolveLang(useSettings().settings.lang)
  const folders = useFolders()
  const scan = useScanProgress()
  const [error, setError] = useState('')
  const sources = { all: t('All sources'), local: t('Local files'), youtube: 'YouTube Music', soundcloud: 'SoundCloud' }
  const limit = info?.limitBytes
  const counts = { all: info?.trackCount, local: info?.localCount, soundcloud: info?.soundcloudCount, youtube: info?.youtubeCount }
  const close = () => ref.current?.close()
  const rescan = async () => {
    close()
    setError('')
    try {
      await api.rescanLibrary()
      reload()
    } catch (e) { setError(String(e)) }
  }
  return <>
    <button className="secondary" onClick={() => ref.current?.showModal()}>
      <FolderPlus size={16}/>{source === 'all' ? t('Sources') : sources[source]}
    </button>
    <dialog ref={ref} aria-label={t('Sources')} onClick={e => { if (e.target === e.currentTarget) close() }}>
      <section>
        <header><h2>{t('Sources')}</h2><Icon label={t('Close')} onClick={close}><X size={17}/></Icon></header>
        {(Object.keys(sources) as (keyof typeof sources)[]).map(key =>
          <button key={key} aria-pressed={key === source} onClick={() => { select(key); close() }}>
            {key === 'all' ? <Music2 size={16}/> : <TrackSourceIcon source={key}/>}
            {sources[key]}<small>{counts[key]}</small>{source === key && <Check size={16}/>}
          </button>)}
        <hr/>
        <button onClick={() => { close(); void folders.addFolder() }} disabled={folders.busy}><FolderPlus size={16}/>{t('Add folder')}</button>
        <button onClick={() => void rescan()} disabled={scan.active}><RefreshCw size={16}/>{t('Rescan library')}</button>
        <button onClick={() => { close(); reload() }}><RotateCw size={16}/>{t('Reload library list')}</button>
        {limit !== undefined && <>
          <div className="cache-limit">{t('SoundCloud cache limit')}<strong>{limit > 0 ? formatSize(limit, lang) : t('Unlimited')}</strong></div>
          <p>{t('Local files and YouTube Music do not count towards this limit.')}</p>
        </>}
      </section>
    </dialog>
    {(error || folders.error) && <div className="error-line">{error || folders.error}</div>}
  </>
}

export default function LibraryPage() {
  const t = useT()
  const count = useFormatCount()
  const lang = resolveLang(useSettings().settings.lang)
  const version = useLibraryVersion()
  const [refresh, setRefresh] = useState(0)
  const [coverSeed] = useState(() => crypto.getRandomValues(new Uint32Array(1))[0])
  const overview = useAsync(() => api.libraryOverview(coverSeed), [version, refresh, coverSeed])
  const info = overview.data
  const list = useLibraryTracks(version, refresh)
  const [grid, setGrid] = useState(() => localStorage.getItem('tempo.library.layout') === 'grid')
  const layout = (value: boolean) => {
    setGrid(value)
    localStorage.setItem('tempo.library.layout', value ? 'grid' : 'list')
  }
  const current = usePlayerField('currentTrack')
  const playing = usePlayerField('isPlaying')
  const disabled = list.loading || list.queuing || !list.tracks.length
  const orders = { added: t('By date added'), title: t('By title'), artist: t('By artist'), duration: t('By duration'), plays: t('By plays') }
  return <div className="page media-catalog">
    <div className="library-page">
      <section className="library-hero">
        <div>
          <h1>{t('Library')}</h1>
          {info ? <>
            <p>{count(info.trackCount, 'track')}<i/>
              {Math.floor(info.durationSec / 3600)} {t('h')} {Math.floor(info.durationSec / 60) % 60} {t('min')}<i/>
              {count(info.artistCount, 'artist')}</p>
            <StorageMeter t={t} lang={lang} source={list.source} select={list.setSource}
              cache={{ local: info.localBytes, soundcloud: info.soundcloudBytes, youtube: info.youtubeBytes, limit: info.limitBytes }}/>
          </> : <p>{overview.error ?? t('Counting…')}</p>}
          <div className="actions">
            <button className="listen" disabled={disabled} onClick={() => void list.playAll(false)}>
              <Play size={15} fill="currentColor"/>{list.queuing ? t('Loading…') : t('Play all')}
            </button>
            <button className="tool" aria-label={t('Shuffle')} title={t('Shuffle')} disabled={disabled}
              onClick={() => void list.playAll(true)}><Shuffle size={18}/></button>
            <Sources source={list.source} select={list.setSource} info={info} reload={() => setRefresh(n => n + 1)}/>
          </div>
        </div>
        {info && info.covers.length > 0 && <CoverWheel items={info.covers} key={info.covers.length} t={t}
          artwork={song => <Artwork song={song} size={230} eager/>} artist={song => song.artistName ?? ''}
          active={song => playing && isCurrent(song, current)}
          play={song => list.play(info.covers, info.covers.indexOf(song), isCurrent(song, current))}/>}
      </section>
      <ScanLine/>
      {(list.error || (info && overview.error)) && <div className="error-line">{list.error || overview.error}</div>}
      <div className="bar">
        <div className="filters" role="group" aria-label={t('Library views')}>
          {(Object.keys(filters) as (keyof typeof filters)[]).map(key =>
            <button key={key} aria-pressed={key === list.view} onClick={() => list.chooseView(key)}>
              {key === 'likes' && <Heart size={14}/>}{t(filters[key])}
            </button>)}
        </div>
        <SearchBox label={t('Search in library')} clearLabel={t('Clear search')} value={list.query} onChange={list.search}/>
        <SortBy label={t('Sort by')} value={list.sort} options={orders} onChange={list.changeSort}/>
        <div className="view-switch">
          <Icon label={t('List')} onClick={() => layout(false)} pressed={!grid}><List size={16}/></Icon>
          <Icon label={t('Grid')} onClick={() => layout(true)} pressed={grid}><LayoutGrid size={15}/></Icon>
        </div>
      </div>
      {list.loading ? <div className="muted">{t('Loading…')}</div> : list.tracks.length ? <>
        <LibrarySongs songs={list.tracks} grid={grid} current={current} playing={playing} play={list.play}/>
        {list.more && <div className="load-more"><button className="btn" onClick={() => void list.loadMore()} disabled={list.loadingMore}>
          {list.loadingMore ? t('Loading…') : t('Load more')}
        </button></div>}
      </> : !list.error && <div className="empty">
        {info?.trackCount === 0 ? t('No tracks yet. Add a folder in Settings to start scanning.') : <>
          {t('No tracks found')}
          <button onClick={() => { list.search(''); list.setSource('all'); list.chooseView('all') }}>{t('Reset filters')}</button>
        </>}
      </div>}
    </div>
  </div>
}
