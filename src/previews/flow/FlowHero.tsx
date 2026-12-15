import { useRef, type CSSProperties } from 'react'
import { ChevronDown, Layers3, ListMusic, Pause, Play, Shuffle, SkipBack, SkipForward } from 'lucide-react'
import { Icon } from '../../components/library/CatalogControls'
import { arcSlots, type Mix } from './music'
import Silk from './Silk'

type Props = {
  mix: Mix
  index: number
  playing: boolean
  motion: boolean
  choose: (index: number) => void
  shuffle: () => void
  open: (dialog: 'mixes' | 'songs') => void
}

export default function FlowHero({ mix, index, motion, playing, choose, shuffle, open }: Props) {
  const song = mix.songs[index]
  const press = useRef<number | null>(null)
  const dragged = useRef(false)
  const playLabel = playing ? 'Пауза' : 'Слушать подборку'
  return (
    <section className="flow" aria-label="Подборки" data-motion={motion} data-playing={playing}
      style={{ '--tint': mix.tint } as CSSProperties}
      onPointerMove={event => {
        if (!motion || event.pointerType !== 'mouse') return
        const rect = event.currentTarget.getBoundingClientRect()
        event.currentTarget.style.setProperty('--shift', (event.clientX - rect.left - rect.width / 2) * 0.055 + 'px')
      }}
      onPointerLeave={event => event.currentTarget.style.removeProperty('--shift')}>
      <div className="flow-light"><Silk /></div>
      <header className="flow-heading" key={mix.title}>
        <h1>{mix.title}</h1>
        <p>{mix.subtitle}</p>
      </header>
      <div className="arc" role="group" aria-label="Треки подборки"
        onPointerDown={event => {
          if (event.button !== 0) return
          press.current = event.clientX
          dragged.current = false
        }}
        onPointerMove={event => {
          if (press.current === null || Math.abs(event.clientX - press.current) < 7) return
          dragged.current = true
          event.currentTarget.setPointerCapture(event.pointerId)
          event.currentTarget.style.setProperty('--drag', Math.max(-65, Math.min(65, (event.clientX - press.current) / 2)) + 'px')
        }}
        onPointerCancel={event => {
          press.current = null
          event.currentTarget.style.removeProperty('--drag')
        }}
        onPointerUp={event => {
          if (press.current === null) return
          const dx = press.current - event.clientX
          press.current = null
          event.currentTarget.style.removeProperty('--drag')
          if (dragged.current && Math.abs(dx) > 25) choose(index + Math.sign(dx) * Math.min(3, Math.ceil(Math.abs(dx) / 145)))
        }}
        onPointerLeave={() => { if (!dragged.current) press.current = null }}
        onKeyDown={event => {
          if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
            event.preventDefault()
            choose(index + (event.key === 'ArrowRight' ? 1 : -1))
          }
        }}>
        {arcSlots(mix.songs, index).map(({ offset, song: item }) => {
          const distance = Math.abs(offset)
          return <button type="button" className="arc-song" key={item.id} data-slot={distance}
            tabIndex={offset === 0 ? 0 : -1}
            style={{ '--side': Math.sign(offset), zIndex: 6 - distance } as CSSProperties}
            title={item.artist + ' — ' + item.title}
            aria-label={offset === 0 ? playLabel + ' · ' + item.title : item.title}
            onClick={event => { if (!dragged.current || !event.detail) choose(index + offset) }}>
            <img src={item.image} alt="" draggable={false} />
            {!offset && (playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />)}
          </button>
        })}
      </div>
      <div className="flow-caption" key={song.id} aria-live="polite">
        <strong>{song.title}</strong><span>{song.artist}</span>
      </div>
      <div className="flow-foot">
        <button type="button" className="mix-menu" onClick={() => open('mixes')} aria-label="Выбрать подборку">
          <Layers3 size={17} /><span>Подборки</span><ChevronDown size={14} />
        </button>
        <div className="transport">
          <Icon label="Предыдущий трек" onClick={() => choose(index - 1)}><SkipBack fill="currentColor" size={19} /></Icon>
          <Icon className="primary" label={playLabel} onClick={() => choose(index)}>
            {playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
          </Icon>
          <Icon label="Следующий трек" onClick={() => choose(index + 1)}><SkipForward fill="currentColor" size={19} /></Icon>
        </div>
        <div className="flow-more">
          <Icon label="Перемешать" onClick={shuffle}><Shuffle size={17} /></Icon>
          <Icon label="Посмотреть треки" onClick={() => open('songs')}><ListMusic size={19} /></Icon>
        </div>
      </div>
    </section>
  )
}
