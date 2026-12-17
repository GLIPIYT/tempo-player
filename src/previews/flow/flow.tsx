import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Check, ChevronLeft, ChevronRight, Clock3, Heart, History, ThumbsDown, Pause, Play, Plus, SlidersHorizontal,
  Sparkles, X, type LucideIcon,
} from 'lucide-react'
import { Icon, SearchBox } from '../../components/library/CatalogControls'
import { count, findText, lengthOf, tracks, type Song } from '../collection/catalog'
import { added, favorites, mixes, picks, recent, time, type Mix } from './music'
import { ru } from '../../i18n/ru'
import { wrapped } from '../../components/home/flow/songs'
import FlowHero from '../../components/home/flow/FlowHero'
import WideSilk from './WideSilk'
import './flow.css'

type Panel = 'mixes' | 'songs' | 'settings' | 'added' | 'create'
type Session = { songs: Song[]; index: number; playing: boolean }
type Actions = { active?: Song; select: (songs: Song[], index: number) => void; like: (song: Song) => void; liked: Song[] }

function Like({ song, actions }: { song: Song; actions: Actions }) {
  const liked = actions.liked.includes(song)
  return <Icon className="like" label={liked ? 'Убрать из любимых' : 'В любимые'} pressed={liked}
    onClick={() => actions.like(song)}><Heart size={16} fill={liked ? 'currentColor' : 'none'} /></Icon>
}

function List({ songs, actions, limit = songs.length }: { songs: Song[]; actions: Actions; limit?: number }) {
  return <div className="songs">
    {songs.slice(0, limit).map((song, index) => (
      <div className="song" key={song.id}>
        <button type="button" onClick={() => actions.select(songs, index)} aria-pressed={actions.active === song}>
          <img src={song.image} alt="" loading="lazy" />
          <span><strong>{song.title}</strong><small>{song.artist}</small></span>
          {actions.active === song ? <Pause size={15} fill="currentColor" /> : <small>{time(song.duration)}</small>}
        </button>
        <Like song={song} actions={actions} />
      </div>
    ))}
  </div>
}

function Shelf({ title, icon: Symbol, songs, actions }: { title: string; icon: LucideIcon; songs: Song[]; actions: Actions }) {
  const strip = useRef<HTMLDivElement>(null)
  function slide(direction: number) {
    const row = strip.current!
    const limit = row.scrollWidth - row.clientWidth
    if (direction > 0 && row.scrollLeft >= limit - 2) row.scrollTo(0, 0)
    else if (direction < 0 && row.scrollLeft < 2) row.scrollTo(limit, 0)
    else row.scrollBy(direction * row.clientWidth * 0.9, 0)
  }
  if (!songs.length) return null
  return <section className="shelf">
    <div className="section-title">
      <h2><Symbol size={19} />{title}</h2>
      <Icon label="Назад" onClick={() => slide(-1)}><ChevronLeft size={17} /></Icon>
      <Icon label="Вперёд" onClick={() => slide(1)}><ChevronRight size={17} /></Icon>
    </div>
    <div className="strip" ref={strip}>
      {songs.map((song, index) => (
        <div key={song.id} className="tile">
          <button type="button" onClick={() => actions.select(songs, index)} aria-pressed={song === actions.active}>
            <span className="thumb">
              <img src={song.image} alt="" loading="lazy" />
              {song === actions.active ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
            </span>
            <strong>{song.title}</strong><small>{song.artist}</small>
          </button>
          <Like song={song} actions={actions} />
        </div>
      ))}
    </div>
  </section>
}

function Sheet({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const sheet = ref.current!
    sheet.showModal()
    return () => sheet.close()
  }, [])
  return <dialog ref={ref} aria-label={title} onCancel={close}
    onClick={event => { if (event.target === event.currentTarget) close() }}>
    <div className="sheet">
      <div className="section-title"><h2>{title}</h2><Icon label="Закрыть" onClick={close}><X size={17} /></Icon></div>
      {children}
    </div>
  </dialog>
}

function CreateMix({ save }: { save: (mix: Mix) => void }) {
  const [name, rename] = useState('')
  const [source, change] = useState('all')
  const [favorite, filter] = useState(false)
  const songs = tracks.filter(song => (source === 'all' || song.source === source) && (!favorite || song.plays > 20))
  return <form onSubmit={event => {
    event.preventDefault()
    if (name.trim() && songs.length) save({ title: name.trim(), subtitle: 'Своя подборка', songs, tint: '#95cfff' })
  }}>
    <label>Название<input autoFocus value={name} onChange={event => rename(event.target.value)} maxLength={26} /></label>
    <label>Источник<select value={source} onChange={event => change(event.target.value)}>
      <option value="all">Вся медиатека</option>
      <option value="local">Локальные файлы</option>
      <option value="soundcloud">SoundCloud</option>
      <option value="youtube">YouTube Music</option>
    </select></label>
    <label>Больше 20 прослушиваний<input type="checkbox" checked={favorite} onChange={() => filter(!favorite)} /></label>
    <button className="wide" disabled={!name.trim() || !songs.length}>Создать · {count(songs.length)}</button>
  </form>
}

function Home() {
  const [library, setLibrary] = useState(mixes)
  const [mix, setMix] = useState(library[0])
  const [session, setSession] = useState<Session>({ songs: mix.songs, index: 0, playing: false })
  const [panel, open] = useState<Panel | null>(null)
  const [query, search] = useState('')
  const [liked, like] = useState(favorites)
  const [motion, animate] = useState(!window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [compact, compactView] = useState(false)
  const current = session.songs[session.index]
  const inMix = session.songs === mix.songs
  const index = inMix ? session.index : 0
  const rated = mix.key === 'mix' ? mix.songs[index] : null
  const titles = { mixes: 'Подборки', songs: mix.title, settings: 'Вид главной', added: 'Недавно добавленные', create: 'Своё правило' }
  const actions: Actions = {
    active: session.playing ? current : undefined,
    select(songs, index) {
      const cursor = wrapped(index, songs.length)
      setSession({ songs, index: cursor, playing: !session.playing || songs !== session.songs || cursor !== session.index })
    },
    like(song) { like(previous => previous.includes(song) ? previous.filter(s => s !== song) : [song, ...previous]) },
    liked,
  }
  function selectMix(next: Mix) {
    setMix(next)
    open(null)
  }
  function shuffle() {
    const songs = [...mix.songs]
    for (let i = songs.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[songs[i], songs[j]] = [songs[j], songs[i]]
    }
    const next = { ...mix, songs }
    setLibrary(library.map(item => item === mix ? next : item))
    selectMix(next)
    actions.select(songs, 0)
  }
  const hours = new Date().getHours()
  const greeting = hours < 5 ? 'Доброй ночи' : hours < 12 ? 'Доброе утро' : hours < 18 ? 'Добрый день' : 'Добрый вечер'
  const results = query.trim() ? tracks.filter(song => findText(song.title + ' ' + song.artist, query.trim())) : null
  return <main data-compact={compact}>
    <header className="welcome">
      <img src="/docs/design/changelog-1.5.0/figures/avatar.jpg" alt="" />
      <h2>{greeting}, Глиппи</h2>
      <SearchBox label="Найти трек" value={query} onChange={search} />
      <Icon label="Вид главной" onClick={() => open('settings')}><SlidersHorizontal size={17} /></Icon>
    </header>
    {results ? (results.length ? <List songs={results} actions={actions} /> : <p>Треки не найдены</p>) : <>
      <FlowHero t={key => ru[key] ?? key} mix={mix} index={index} playing={inMix && session.playing}
        backdrop={<WideSilk />}
        dislike={rated && <Icon className="flow-down" label="Дизлайк в потоке" onClick={() => actions.select(mix.songs, index + 1)}>
          <ThumbsDown size={19} />
        </Icon>}
        like={rated && <Icon className="flow-heart" label={liked.includes(rated) ? 'Убрать лайк' : 'Нравится'}
          pressed={liked.includes(rated)} onClick={() => actions.like(rated)}>
          <Heart size={20} fill={liked.includes(rated) ? 'currentColor' : 'none'} />
        </Icon>}
        motion={motion} choose={cursor => actions.select(mix.songs, cursor)} shuffle={shuffle} open={open} />
      <div className="browse">
        <Shelf title="Рекомендации для вас" icon={Sparkles} songs={picks} actions={actions} />
        <aside>
          <div className="section-title">
            <h2><Clock3 size={18} />Недавно добавленные</h2>
            <Icon label="Все добавленные" onClick={() => open('added')}><ChevronRight size={17} /></Icon>
          </div>
          <List songs={added} actions={actions} limit={4} />
        </aside>
      </div>
      <Shelf title="Любимые треки" icon={Heart} songs={liked} actions={actions} />
      <Shelf title="Слушали недавно" icon={History} songs={recent} actions={actions} />
    </>}
    {(!inMix || results) && <div className="now">
      <img src={current.image} alt="" />
      <div><strong>{current.title}</strong><small>{current.artist}</small></div>
      <Like song={current} actions={actions} />
      <Icon label={session.playing ? 'Пауза' : 'Слушать'} className="primary"
        onClick={() => actions.select(session.songs, session.index)}>
        {session.playing ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" />}
      </Icon>
    </div>}
    {panel && <Sheet title={titles[panel]} close={() => open(null)}>
      {panel === 'mixes' && <>
        {library.map((item, index) => (
          <button className="option" key={index} aria-pressed={item === mix} onClick={() => selectMix(item)}>
            <img src={item.songs[0].image} alt="" />
            <span><strong>{item.title}</strong><small>{count(item.songs.length)} · {lengthOf(item.songs)}</small></span>
            {item === mix && <Check size={18} />}
          </button>
        ))}
        <button type="button" className="wide" onClick={() => open('create')}><Plus size={16} />Своё правило</button>
      </>}
      {panel === 'create' && <CreateMix save={next => { setLibrary([...library, next]); selectMix(next) }} />}
      {panel === 'songs' && <List songs={mix.songs} actions={{ ...actions,
        select(songs, index) { actions.select(songs, index); open(null) },
      }} />}
      {panel === 'added' && <List songs={added} actions={actions} />}
      {panel === 'settings' && <>
        <label>Движение фона<input type="checkbox" role="switch" checked={motion} onChange={() => animate(!motion)} /></label>
        <label>Компактные обложки<input type="checkbox" role="switch" checked={compact} onChange={() => compactView(!compact)} /></label>
      </>}
    </Sheet>}
  </main>
}

createRoot(document.getElementById('root')!).render(<Home />)
