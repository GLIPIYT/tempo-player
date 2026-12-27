import { useEffect, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react'
import { ChevronDown, Layers3, ListMusic, Pause, Play, Shuffle, SkipBack, SkipForward } from 'lucide-react'
import { Icon } from '../../library/CatalogControls'
import type { FlowMix } from './songs'
import CoverWheel, { type WheelOptions } from './CoverWheel'
import Silk from './Silk'
import WideSilk from './WideSilk'
import './hero.css'

type Props = WheelOptions & {
  like?: ReactNode
  dislike?: ReactNode
  mix: FlowMix
  index: number
  playing: boolean
  motion: boolean
  choose: (index: number, wheel?: boolean) => void
  shuffle: () => void
  open: (dialog: 'mixes' | 'songs') => void
  onMixMenu?: (event: MouseEvent) => void
  onSectionMenu?: (event: MouseEvent) => void
}

export default function FlowHero({ like, dislike, mix, index, motion, playing, choose, shuffle, open, onMixMenu, onSectionMenu, t, Artwork, onTrackMenu, onArtist, endless }: Props) {
  const section = useRef<HTMLElement>(null)
  const light = useRef<HTMLDivElement>(null)
  const [coverTint, setCoverTint] = useState<string | null>(null)
  const [visible, setVisible] = useState(true)
  const playLabel = t(playing ? 'Pause' : 'Play mix')
  const animate = visible && motion
  const size = mix.songs.length

  useEffect(() => {
    const element = section.current
    if (!element) return
    let inView = true
    const update = () => setVisible(inView && !document.hidden)
    const observer = new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting
      update()
    })
    observer.observe(element)
    update()
    document.addEventListener('visibilitychange', update)
    return () => {
      document.removeEventListener('visibilitychange', update)
      observer.disconnect()
    }
  }, [])

  useEffect(() => {
    const element = section.current
    const background = light.current
    if (!element || !background || !animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    let frame = 0
    let x = 0, y = 0
    const move = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') return
      x = event.clientX
      y = event.clientY
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        const rect = element.getBoundingClientRect()
        background.style.setProperty('--shift', (x - rect.left - rect.width / 2) * .043 + 'px')
        background.style.setProperty('--lift', (y - rect.top - rect.height / 2) * .05 + 'px')
      })
    }
    const reset = () => {
      cancelAnimationFrame(frame)
      frame = 0
      background.style.removeProperty('--shift')
      background.style.removeProperty('--lift')
    }
    element.addEventListener('pointermove', move, { passive: true })
    element.addEventListener('pointerleave', reset)
    return () => {
      reset()
      element.removeEventListener('pointermove', move)
      element.removeEventListener('pointerleave', reset)
    }
  }, [animate])

  return (
    <section ref={section} className="tempo-flow" data-mix-key={mix.key} aria-label={t('Mixes')} data-motion={animate} data-playing={playing}
      style={{ '--tint': size ? coverTint ?? mix.tint : mix.tint } as CSSProperties} onContextMenu={onMixMenu}>
      <div ref={light} className="flow-light">{visible && <><WideSilk /><Silk /></>}</div>
      <header className="flow-heading" key={`title:${mix.title}`}>
        <h1 title={mix.title}>{mix.title}</h1>
        <p title={mix.subtitle}>{mix.subtitle}</p>
      </header>
      {size > 0 ? <CoverWheel key={`wheel:${mix.key ?? mix.title}`} songs={mix.songs}
        index={index} visible={visible} playing={playing} choose={i => choose(i, true)} onTint={setCoverTint} t={t}
        Artwork={Artwork} onTrackMenu={onTrackMenu} onArtist={onArtist} endless={endless} />
        : <p className="flow-empty">{t(mix.key === 'mix' ? 'No flow tracks yet. Add music or change your flow settings.' : 'No tracks match this rule. Try widening the filters.')}</p>}
      <div className="flow-foot">
        <button type="button" className="mix-menu" onClick={() => open('mixes')} aria-label={t('Choose a mix')}
          onContextMenu={onSectionMenu}>
          <Layers3 size={17} /><span>{t('Mixes')}</span><ChevronDown size={14} />
        </button>
        <div className="transport">
          {dislike}
          {size > 1 && <Icon label={t('Previous track')} onClick={() => choose(index - 1)}><SkipBack fill="currentColor" size={19} /></Icon>}
          {size > 0 && <Icon className="primary" label={playLabel} onClick={() => choose(index)}>
            {playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
          </Icon>}
          {size > 1 && <Icon label={t('Next track')} onClick={() => choose(index + 1)}><SkipForward fill="currentColor" size={19} /></Icon>}
          {like}
        </div>
        <div className="flow-more">
          {size > 1 && <Icon label={t('Shuffle')} onClick={shuffle}><Shuffle size={17} /></Icon>}
          {mix.key !== 'mix' && <Icon label={t('View tracks')} onClick={() => open('songs')}><ListMusic size={19} /></Icon>}
        </div>
      </div>
    </section>
  )
}
