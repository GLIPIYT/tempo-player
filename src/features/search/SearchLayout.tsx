import { useEffect, useState, type ReactNode } from 'react'
import { Clock3, Disc3, Globe2, LayoutGrid, Library, ListMusic, Mic2, Music2, Pencil, Play, Search } from 'lucide-react'
import { api } from '../../api/client'
import { useT } from '../../i18n'
import { usePlayerActions } from '../../player'
import type { Track } from '../../types/models'
import { tracksToUnified } from '../../utils/unified'
import { searchStore } from '../../utils/searchStore'
import Cover from '../../components/common/Cover'
import BrandIcon from '../../components/common/BrandIcon'
import TrackList from '../../components/common/TrackList'
import type { SearchSource, SearchTab } from './scope'

const sources = [
  ['all', 'All sources', Globe2], ['library', 'Your library', Library],
  ['soundcloud', 'SoundCloud', null], ['youtube', 'YouTube Music', null],
] as const
const tabs = [
  ['all', 'All', LayoutGrid], ['tracks', 'Tracks', Music2], ['artists', 'Artists', Mic2],
  ['albums', 'Albums', Disc3], ['playlists', 'Playlists', ListMusic],
] as const

type HeaderProps = { source: SearchSource; setSource: (source: SearchSource) => void }
export type Sleeve = { key: string; label: string; art: ReactNode; open: () => void; plays?: boolean }

function focusSearch() {
  const field = document.getElementById('tempo-catalog-search') as HTMLInputElement | null
  field?.focus()
  field?.select()
}

export function SearchHeader({ query, source, setSource, sleeves }: HeaderProps & { query: string; sleeves: Sleeve[] }) {
  const t = useT()
  return <header className="find-head">
    <div className="find-copy">
      <button type="button" className="find-edit" onClick={focusSearch}>
        <Search size={15} />{query ? t('Results for') : t('Search tracks, albums, artists')}
        {query && <Pencil size={12} />}
      </button>
      <h1 title={query || undefined}>{query || t('Search')}</h1>
      <div className="find-sources" role="group" aria-label={t('Where to search')}>
        {sources.map(([id, label, Icon]) => <button key={id} type="button"
          aria-pressed={id === source} onClick={() => setSource(id)}>
          {Icon ? <Icon size={15} /> : <BrandIcon mark={id === 'youtube' ? 'youtubemusic' : 'soundcloud'} brand size={16} />}
          {t(label)}
        </button>)}
      </div>
    </div>
    <div className="find-art" data-count={sleeves.length}>
      <div className="find-disc" aria-hidden="true" />
      {sleeves.map(item => <button type="button" key={item.key} aria-label={item.label} title={item.label} onClick={item.open}>
        {item.art}
        {item.plays && <span className="find-play"><Play size={22} fill="currentColor" /></span>}
      </button>)}
    </div>
  </header>
}

export function SearchTabs({ tab, select, count }: {
  tab: SearchTab; select: (tab: SearchTab) => void; count: (tab: SearchTab) => number
}) {
  const t = useT()
  return <div className="find-tabs" role="group" aria-label={t('Search scope')}>
    {tabs.map(([id, name, Icon]) => <button type="button" key={id} aria-pressed={tab === id} onClick={() => select(id)}>
      <Icon size={15} />{t(name)}{count(id) > 0 && <span>{count(id)}</span>}
    </button>)}
  </div>
}

export function SearchGroup({ title, kind, count, compact, children }: {
  title: string; kind: SearchTab; count: number; compact: boolean; children: (limit: number) => ReactNode
}) {
  const t = useT()
  const [expanded, setExpanded] = useState(false)
  const size = kind === 'tracks' || kind === 'artists' ? 5 : 6
  const truncate = compact && count > size
  return <section className="search-result-kind" data-kind={kind}>
    {compact && <div className="find-kind-head"><h3>{title}</h3>
      {truncate && <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {t(expanded ? 'Show less' : 'Show all')}{!expanded && ' · ' + count}
      </button>}
    </div>}
    {children(truncate && !expanded ? size : count)}
  </section>
}

export function SearchStart(props: HeaderProps) {
  const t = useT()
  const player = usePlayerActions()
  const [songs, setSongs] = useState<Track[]>([])
  useEffect(() => {
    let active = true
    const timer = window.setTimeout(() => {
      void api.getHistory(30, 0).then(entries => {
        const unique = new Map<number, Track>()
        for (const { track } of entries) if (!unique.has(track.id)) unique.set(track.id, track)
        if (active) setSongs([...unique.values()].slice(0, 12))
      }).catch(() => {})
    }, 120)
    return () => { active = false; window.clearTimeout(timer) }
  }, [])
  const artists = [...new Set(songs.map(song => song.artistName).filter(Boolean))].slice(0, 6)
  const sleeves = songs.flatMap((song, index) => !song.coverPath ? [] : [{
    key: String(song.id), label: t('Play') + ' · ' + song.title, plays: true,
    art: <Cover path={song.coverPath} label={song.title} size={160} thumbnailOnly
      youtubeVideoId={song.source === 'youtube' ? song.externalId : undefined} />,
    open: () => player.playTracks(tracksToUnified(songs), index),
  }]).slice(0, 3)
  return <>
    <SearchHeader {...props} query="" sleeves={sleeves} />
    {artists.length > 0 && <div className="find-suggestions">
      {artists.map(name => name && <button key={name} onClick={() => searchStore.set(name)}><Search size={14} />{name}</button>)}
    </div>}
    {songs.length > 0 && <section className="search-provider-group">
      <header className="search-provider-head"><Clock3 size={19} /><strong>{t('Recently played')}</strong></header>
      <TrackList tracks={songs} showSource />
    </section>}
  </>
}
