import { useMemo, useRef, useState } from 'react'
import { ArrowLeft, Check, Clock3, Folder, FolderPlus, Headphones, Heart, LayoutGrid, List, Music2, Pause, Play, Shuffle, X } from 'lucide-react'
import BrandIcon from '../../components/common/BrandIcon'
import TrackNumber from '../../components/common/TrackNumber'
import { fmtTime } from '../../utils/format'
import { byPlays, catalog, count, randomCovers, findText, isRecent, lengthOf, tracks, type Artist, type Song } from './catalog'
import { Empty, Icon, Like, SearchBox, SortBy, type Deck } from './controls'
import CoverWheel from '../../components/library/CoverWheel'
import { StorageMeter, formatSize } from '../../components/library/StorageMeter'
import { ru } from '../../i18n/ru'

const t = (key: string) => ru[key] ?? key
const MB = 1024 ** 2
// The storage snapshot covers the whole player cache, independent of the
// sample rows and any filters selected in this preview.
const cache = { soundcloud: 4860 * MB, youtube: 150 * MB, local: 200 * MB, limit: 8000 * MB }

const orders = { added: 'По дате добавления', name: 'По названию', artist: 'По исполнителю', length: 'По длительности', plays: 'По прослушиваниям' }
const filters = { all: 'Все треки', recent: 'Недавние', popular: 'Часто слушаете', new: 'Ещё не слушали', likes: 'Лайки' }
type Filter = keyof typeof filters
type Sort = keyof typeof orders
const sources = { local: 'На устройстве', youtube: 'YouTube Music', soundcloud: 'SoundCloud' }
const date = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'short' })

function SongArt({ song, deck, queue }: { song: Song; deck: Deck; queue: Song[] }) {
  const active = deck.active(song)
  return <button className="song-art" aria-label={(active ? 'Пауза • ' : 'Слушать • ') + song.title}
    aria-pressed={active} onClick={() => deck.play(queue, song)}>
    <img alt="" loading="lazy" decoding="async" src={song.image}/>
    <span>{active ? <Pause size={17} fill="currentColor"/> : <Play size={17} fill="currentColor"/>}</span>
  </button>
}

function Sources({ value, select }: { value: string; select: (value: string) => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  return <>
    <button className="secondary" onClick={() => ref.current?.showModal()}>
      <FolderPlus size={16}/>{sources[value as keyof typeof sources] ?? 'Источники'}
    </button>
    <dialog ref={ref} aria-label="Источники библиотеки" onClick={e => { if (e.target === e.currentTarget) ref.current?.close() }}>
      <section><header><h2>Источники</h2><Icon label="Закрыть" onClick={() => ref.current?.close()}><X size={17}/></Icon></header>
        {Object.entries({ all: 'Все источники', ...sources }).map(([key, title]) =>
          <button key={key} aria-pressed={key === value} onClick={() => { select(key); ref.current?.close() }}>
            <Source source={key}/>{title}<small>{tracks.filter(song => key === 'all' || song.source === key).length}</small>
            {key === value && <Check size={16}/>}
          </button>)}
        <div className="cache-limit">Лимит кэша SoundCloud<strong>{cache.limit ? formatSize(cache.limit) : 'Без лимита'}</strong></div>
        <p>Локальные треки и YouTube Music не расходуют этот лимит. В превью показаны демоданные.</p>
      </section>
    </dialog>
  </>
}

function Source({ source }: { source: string }) {
  if (source === 'all') return <Music2 size={16}/>
  if (source === 'local') return <Folder size={15}/>
  return <BrandIcon mark={source === 'youtube' ? 'youtubemusic' : 'soundcloud'} brand size={17}/>
}

function Songs({ songs, grid, deck }: { songs: Song[]; grid: boolean; deck: Deck }) {
  return <div className={grid ? 'song-grid' : 'song-list'}>
    {!grid && <div className="song-row labels">
      <span>#</span><span>Название</span><span className="provider">Источник</span><span className="added">Добавлено</span>
      <span className="plays"><Headphones size={14}/> Прослушивания</span><span/><Clock3 size={15}/>
    </div>}
    {songs.map((song, i) => <article key={song.id} className="song-row" data-current={song === deck.current}
      onDoubleClick={e => { if (!(e.target as Element).closest('a,button')) deck.play(songs, song) }}>
      {!grid && <span className="index"><TrackNumber index={i} active={deck.active(song)} /></span>}
      <div className="song-name">
        <SongArt song={song} queue={songs} deck={deck}/>
        <span className="identity"><button title={song.title} onClick={() => deck.play(songs, song)}>{song.title}</button>
          <small><a href={'#artists/' + encodeURIComponent(song.artist)}>{song.artist}</a>
            {song.album && song.album !== song.title && <span> · {song.album}</span>}</small></span>
        <span className="source" title={sources[song.source as keyof typeof sources]}><Source source={song.source}/></span>
      </div>
      {!grid && <>
        <span className="provider"><Source source={song.source}/>{sources[song.source as keyof typeof sources]}</span>
        <span className="added">{date.format(song.added * 1000)}</span>
        <span className="plays">{song.plays || '—'}</span>
      </>}
      <Like song={song} deck={deck}/>
      <time>{fmtTime(song.duration)}</time>
    </article>)}
  </div>
}

export default function Library({ deck, artist }: { deck: Deck; artist?: Artist }) {
  const [covers] = useState(randomCovers)
  const [query, search] = useState('')
  const [order, sort] = useState<Sort>(artist ? 'plays' : 'added')
  const [grid, setGrid] = useState(false)
  const [filter, setFilter] = useState<Filter>('all')
  const [source, setSource] = useState('all')
  const library = artist?.songs ?? tracks
  const result = useMemo(() => library.filter(song =>
    (source === 'all' || song.source === source) &&
    (filter === 'all' || (filter === 'new' && !song.plays) || (filter === 'likes' && deck.likes.selected.has(song.id)) ||
      (filter === 'popular' && song.plays > 0) || (filter === 'recent' && isRecent(song))) &&
    findText([song.title, song.artist, song.album].join(' '), query)
  ).sort((a, b) => {
    if (order === 'plays') return byPlays(a, b)
    if (order === 'name') return a.title.localeCompare(b.title, 'ru')
    if (order === 'artist') return a.artist.localeCompare(b.artist, 'ru')
    if (order === 'length') return b.duration - a.duration
    return b.added - a.added
  }), [library, source, filter, deck.likes.selected, query, order])
  const shuffle = () => {
    const queue = [...result]
    for (let i = queue.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[queue[i], queue[j]] = [queue[j], queue[i]]
    }
    deck.play(queue)
  }
  return <div className="library-page">
    <section className={'library-hero' + (artist ? ' detail' : '')}>
      <div>
        {artist && <a className="back" href="#artists"><ArrowLeft size={15}/>Исполнители</a>}
        <h1>{artist?.name ?? 'Библиотека'}</h1>
        <p>{count(library.length)}<i/>{lengthOf(library)}<i/>{artist ? count(artist.plays, 'plays') : count(catalog.length, 'artists')}</p>
        {!artist && <StorageMeter t={t} cache={cache} lang="ru" source={source} select={setSource}/>}
        <div className="actions">
          <button className="listen" disabled={!result.length} onClick={() => deck.play(result)}>
            {result[0] && deck.active(result[0]) ? <><Pause size={15} fill="currentColor"/>Пауза</> :
              <><Play size={15} fill="currentColor"/>Воспроизвести все</>}
          </button>
          <button aria-label="Перемешать" title="Перемешать" disabled={!result.length} className="tool" onClick={shuffle}><Shuffle size={18}/></button>
          {!artist && <Sources value={source} select={setSource}/>}
        </div>
      </div>
      {artist ? <img className="portrait" src={artist.image} alt=""/> : <CoverWheel items={covers} active={deck.active} t={t}
        play={song => deck.play(covers, song)} artist={song => song.artist}
        artwork={song => <img alt="" src={song.image} decoding="async" draggable={false}/>}/>}
    </section>
    <div className="bar">
      {artist ? <h2>Треки</h2> : <div className="filters">{(Object.keys(filters) as Filter[]).map(key =>
        <button key={key} aria-pressed={key === filter} onClick={() => { setFilter(key); sort(key === 'popular' ? 'plays' : 'added') }}>
          {key === 'likes' && <Heart size={14}/>}{filters[key]}
        </button>)}</div>}
      <SearchBox label="Найти трек" value={query} onChange={search}/>
      <SortBy value={order} options={orders} onChange={sort}/>
      <div className="view-switch"><Icon label="Список" onClick={() => setGrid(false)} pressed={!grid}><List size={16}/></Icon>
        <Icon label="Обложки" onClick={() => setGrid(true)} pressed={grid}><LayoutGrid size={15}/></Icon></div>
    </div>
    {result.length ? <Songs songs={result} deck={deck} grid={grid}/> :
      <Empty reset={() => { search(''); setSource('all'); setFilter('all'); sort('added') }}/>}
  </div>
}
