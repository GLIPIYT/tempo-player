import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowUpDown, Heart, Image, Library, MicVocal, Moon, Pause, Play, Search, SkipBack, SkipForward, Sun, Volume2, VolumeX, X } from 'lucide-react'
import { fmtTime } from '../../utils/format'
import { applyTheme } from '../../theme/engine'
import { tracks, type Song } from './catalog'

export function Icon({ label, children, pressed, onClick, className = '' }: {
  label: string; children: ReactNode; pressed?: boolean; onClick: () => void; className?: string
}) {
  return <button className={'tool ' + className} type="button" aria-label={label} title={label}
    aria-pressed={pressed} onClick={onClick}>{children}</button>
}

export function Header({ artists }: { artists: boolean }) {
  const [light, setLight] = useState(false)
  const [wall, setWall] = useState(false)
  useEffect(() => applyTheme({ kind: 'preset', presetId: light ? 'lilac-light' : 'violet' }), [light])
  useEffect(() => { document.documentElement.classList.toggle('show-wall', wall) }, [wall])
  return <header className="preview-nav">
    <strong><img alt="" src="/src-tauri/icons/64x64.png" />Tempo<small>Превью</small></strong>
    <nav>
      <a href="#library" aria-current={!artists ? 'page' : undefined}><Library size={16}/>Библиотека</a>
      <a href="#artists" aria-current={artists ? 'page' : undefined}><MicVocal size={16}/>Исполнители</a>
    </nav>
    <div>
      <Icon label="Обои" pressed={wall} onClick={() => setWall(!wall)}><Image size={17}/></Icon>
      <Icon label={light ? 'Тёмная тема' : 'Светлая тема'} onClick={() => setLight(!light)}>{light ? <Moon size={17}/> : <Sun size={17}/>}</Icon>
    </div>
  </header>
}

export function SearchBox({ value, label, onChange }: { value: string; label: string; onChange: (q: string) => void }) {
  const input = useRef<HTMLInputElement>(null)
  return <label className="collection-catalog-search">
    <Search size={16}/><input ref={input} type="search" aria-label={label} placeholder={label} value={value}
      onChange={event => onChange(event.target.value)} />
    {value && <button aria-label="Очистить поиск" onClick={() => { onChange(''); input.current?.focus() }}><X size={15}/></button>}
  </label>
}

export function SortBy<T extends string>({ value, options, onChange }: {
  value: T; options: Record<T, string>; onChange: (key: T) => void
}) {
  return <label className="collection-catalog-sort"><ArrowUpDown size={15}/>
    <select value={value} aria-label="Сортировка" onChange={event => onChange(event.target.value as T)}>
      {Object.keys(options).map(key => <option key={key} value={key}>{options[key as T]}</option>)}
    </select>
  </label>
}

export function Empty({ reset }: { reset: () => void }) {
  return <div className="empty"><Search size={24}/>Ничего не найдено<button onClick={reset}>Сбросить фильтры</button></div>
}

export function useSelection<T>(initial: T[]) {
  const [selected, set] = useState(() => new Set(initial))
  const toggle = (id: T) => set(prev => {
    const next = new Set(prev)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })
  return { selected, toggle }
}

export function useDeck() {
  const [queue, setQueue] = useState(tracks)
  const [current, setCurrent] = useState(tracks[0])
  const [playing, setPlaying] = useState(false)
  const likes = useSelection([85, 222, 8362, 8219, 1042, 471])
  const play = (songs: Song[], song = songs[0]) => {
    if (!song) return
    setQueue(songs)
    setCurrent(song)
    setPlaying(current.id === song.id ? !playing : true)
  }
  const skip = (step: number) => {
    setCurrent(queue[(queue.indexOf(current) + step + queue.length) % queue.length])
    setPlaying(true)
  }
  const active = (song: Song) => current === song && playing
  return { playing, current, likes, play, skip, active, toggle: () => setPlaying(!playing) }
}

export type Deck = ReturnType<typeof useDeck>

export function Like({ song, deck }: { song: Song; deck: Deck }) {
  const liked = deck.likes.selected.has(song.id)
  return <Icon label={(liked ? 'Убрать лайк • ' : 'Поставить лайк • ') + song.title} pressed={liked}
    onClick={() => deck.likes.toggle(song.id)}><Heart size={16} fill={liked ? 'currentColor' : 'none'}/></Icon>
}

export function Transport({ deck }: { deck: Deck }) {
  const { current, playing, skip } = deck
  const [seconds, setSeconds] = useState(0)
  const [volume, setVolume] = useState(48)
  const [muted, setMuted] = useState(false)
  const skipRef = useRef(skip)
  skipRef.current = skip
  useEffect(() => setSeconds(0), [current])
  useEffect(() => {
    if (!playing) return
    const id = window.setInterval(() => setSeconds(value => value + 1), 1000)
    return () => clearInterval(id)
  }, [playing, current])
  useEffect(() => {
    if (seconds >= current.duration) {
      setSeconds(0)
      skipRef.current(1)
    }
  }, [seconds, current.duration])
  return <footer className="transport" aria-label="Демонстрация плеера без звука">
    <div><img src={current.image} alt=""/><span className="identity"><b>{current.title}</b><small>{current.artist}</small></span><Like song={current} deck={deck}/></div>
    <section>
      <div>
        <Icon label="Предыдущий трек" onClick={() => skip(-1)}><SkipBack size={17} fill="currentColor"/></Icon>
        <Icon label={playing ? 'Пауза' : 'Воспроизвести'} onClick={deck.toggle} className="solid">
          {playing ? <Pause size={17} fill="currentColor"/> : <Play size={17} fill="currentColor"/>}
        </Icon>
        <Icon label="Следующий трек" onClick={() => skip(1)}><SkipForward size={17} fill="currentColor"/></Icon>
      </div>
      <div>{fmtTime(seconds)}<input type="range" min="0" max={current.duration} value={seconds}
        aria-label="Позиция" onChange={e => setSeconds(+e.target.value)}/>{fmtTime(current.duration)}</div>
    </section>
    <div>
      <Icon label={muted ? 'Включить звук' : 'Выключить звук'} onClick={() => setMuted(!muted)}>
        {muted || !volume ? <VolumeX size={17}/> : <Volume2 size={17}/>}
      </Icon>
      <input type="range" min="0" max="100" value={muted ? 0 : volume}
        aria-label="Громкость" onChange={e => { setVolume(+e.target.value); setMuted(false) }}/>
    </div>
  </footer>
}
