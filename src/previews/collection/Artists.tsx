import { useState } from 'react'
import { ChevronDown, Headphones, Music2, Pause, Play, Star } from 'lucide-react'
import { byName, catalog, count, findText, top, type Artist } from './catalog'
import { Empty, Icon, SearchBox, SortBy, useSelection, type Deck } from './controls'

const orders = { name: 'По имени', count: 'По числу треков', plays: 'По прослушиваниям' }
type Favorites = ReturnType<typeof useSelection<string>>

function ArtistTile({ artist, rank, favorites, deck }: {
  artist: Artist; rank?: number; favorites: Favorites; deck: Deck
}) {
  const { name, songs, image } = artist
  const saved = favorites.selected.has(name)
  const playing = deck.playing && deck.current.artist === name
  return <article className={rank ? 'spotlight' : 'artist-tile'} data-playing={playing}>
    <a href={'#artists/' + encodeURIComponent(name)} title={name}>
      {rank ? <img alt="" src={image} decoding="async"/> :
        <span className="sleeve"><img alt="" src={image} loading="lazy" decoding="async"/></span>}
      {rank && <span className="rank">{String(rank).padStart(2, '0')}</span>}
      <span className="artist-name">
        <b>{name}</b>
        <small>{rank ? <><Headphones size={13}/>{count(artist.plays, 'plays')}</> :
          <><Music2 size={12}/><span>{songs.length === 1 ? songs[0].title : count(songs.length)}</span></>}</small>
      </span>
    </a>
    <Icon className="star" label={(saved ? 'Убрать из избранного • ' : 'В избранное • ') + name}
      pressed={saved} onClick={() => favorites.toggle(name)}><Star size={15} fill={saved ? 'currentColor' : 'none'}/></Icon>
    <Icon className="play-artist" label={(playing ? 'Пауза • ' : 'Слушать • ') + name}
      onClick={() => playing ? deck.toggle() : deck.play(songs)}>
      {playing ? <Pause size={15} fill="currentColor"/> : <Play size={15} fill="currentColor"/>}
    </Icon>
  </article>
}

export default function Artists({ deck, favorites }: { deck: Deck; favorites: Favorites }) {
  const [query, search] = useState('')
  const [saved, setSaved] = useState(false)
  const [open, setOpen] = useState(true)
  const [sort, setSort] = useState<keyof typeof orders>('name')
  const browse = !query.trim() && !saved
  const featured = browse && open
  const visible = catalog.filter(artist =>
    (!featured || !top.includes(artist)) && (!saved || favorites.selected.has(artist.name)) && findText(artist.name, query))
    .sort((a, b) => sort === 'name' ? byName(a, b) : sort === 'plays' ? b.plays - a.plays : b.songs.length - a.songs.length || byName(a, b))
  return <div className="artists-page-preview">
    <header className="artist-heading">
      <h1>Исполнители<span className="collection-count">{catalog.length}</span></h1>
      <SearchBox value={query} onChange={search} label="Найти исполнителя"/>
      <button className="secondary" aria-pressed={saved} onClick={() => setSaved(!saved)}>
        <Star size={15} fill={saved ? 'currentColor' : 'none'}/>Избранные
      </button>
    </header>
    {browse && <section>
      <h2><button className="fold" aria-expanded={open} onClick={() => setOpen(!open)}>
        Часто слушаете<ChevronDown size={18}/></button></h2>
      {open && <div className="highlights">
        {top.map((artist, i) => <ArtistTile key={artist.name} rank={i + 1} {...{ artist, favorites, deck }}/>)}
      </div>}
    </section>}
    <section>
      <div className="bar">
        <h2>{saved ? 'Избранные' : query.trim() ? 'Результаты поиска' : featured ? 'Другие исполнители' : 'Все исполнители'}
          <span>{visible.length}</span></h2>
        <SortBy value={sort} options={orders} onChange={setSort}/>
      </div>
      {visible.length ? <div className="directory">
        {visible.map(artist => <ArtistTile key={artist.name} {...{ artist, favorites, deck }}/>)}
      </div> : <Empty reset={() => { search(''); setSaved(false) }}/>}
    </section>
  </div>
}
