import { useState, type CSSProperties } from 'react'
import { ChevronDown, Layers3, ListMusic, Pause, Play, Shuffle, SkipBack, SkipForward } from 'lucide-react'
import { Icon } from '../../components/library/CatalogControls'
import { type Mix } from './music'
import CoverWheel from './CoverWheel'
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
  const [coverTint, setCoverTint] = useState<string | null>(null)
  const playLabel = playing ? 'Пауза' : 'Слушать подборку'
  return (
    <section className="flow" aria-label="Подборки" data-motion={motion} data-playing={playing}
      style={{ '--tint': coverTint ?? mix.tint } as CSSProperties}
      onPointerMove={event => {
        if (!motion || event.pointerType !== 'mouse') return
        const rect = event.currentTarget.getBoundingClientRect()
        event.currentTarget.style.setProperty('--shift', (event.clientX - rect.left - rect.width / 2) * 0.043 + 'px')
        event.currentTarget.style.setProperty('--lift', (event.clientY - rect.top - rect.height / 2) * 0.05 + 'px')
      }}
      onPointerLeave={event => {
        event.currentTarget.style.removeProperty('--shift')
        event.currentTarget.style.removeProperty('--lift')
      }}>
      <div className="flow-light"><Silk /></div>
      <header className="flow-heading" key={mix.title}>
        <h1>{mix.title}</h1>
        <p>{mix.subtitle}</p>
      </header>
      <CoverWheel key={mix.songs.map(item => item.id).join(',')} songs={mix.songs}
        index={index} playing={playing} choose={choose} onTint={setCoverTint} />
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
