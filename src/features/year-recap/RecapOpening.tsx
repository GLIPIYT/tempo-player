import { useEffect, useRef, useState } from 'react'
import { ArrowRight, AudioLines, Disc3, Headphones, Music2, Snowflake, Volume2, VolumeX } from 'lucide-react'
import { Artwork, type RecapArtwork } from './RecapArtwork'
import './recapOpening.css'

const loadingSteps = [
  { icon: Music2, text: ['Собираем ноты…', 'Gathering the notes…'] },
  { icon: Headphones, text: ['Перелистываем историю…', 'Turning back the pages…'] },
  { icon: Disc3, text: ['Расставляем обложки…', 'Lining up the covers…'] },
  { icon: Snowflake, text: ['Ловим снежинки…', 'Catching snowflakes…'] },
] as const

export function RecapLoading({ ru }: { ru: boolean }) {
  const [step, setStep] = useState(0)
  useEffect(() => {
    const timer = window.setInterval(() => setStep(index => (index + 1) % loadingSteps.length), 1750)
    return () => window.clearInterval(timer)
  }, [])
  const { icon: Icon, text } = loadingSteps[step]
  return <div className="yr-loading" role="status" aria-label={ru ? 'Собираем итоги года' : 'Preparing your year in review'}>
    <div key={step} className="yr-loading-step" aria-hidden="true">
      <Icon size={34} strokeWidth={1.5} />
      <span>{text[ru ? 0 : 1]}</span>
    </div>
  </div>
}

export function RecapWelcome({ year, ru, tracks, onStart, musicEnabled, onMusicChange }: {
  year: number
  ru: boolean
  tracks: RecapArtwork[]
  onStart: () => void
  musicEnabled: boolean
  onMusicChange: (enabled: boolean) => void
}) {
  const [leaving, setLeaving] = useState(false)
  const art = useRef<HTMLDivElement>(null)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const covers = [...new Map(tracks.filter(track => track.cover).map(track => [track.cover, track])).values()].slice(0, 10)

  const start = () => {
    if (leaving) return
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      onStart()
      return
    }
    setLeaving(true)
    art.current?.querySelectorAll('.yr-welcome-belt').forEach(belt => {
      belt.getAnimations().forEach(animation => animation.updatePlaybackRate(5))
    })
    timer.current = window.setTimeout(onStart, 600)
  }

  return <div className="yr-welcome" data-leaving={leaving}>
    <div ref={art} className="yr-welcome-art" aria-hidden="true">
      {covers.length > 0 && Array.from({ length: 5 }, (_, row) => (
        <div className="yr-welcome-belt" key={row}>
          {[0, 1].map(copy => (
            <div className="yr-welcome-strip" key={copy}>
              {Array.from({ length: Math.max(9, covers.length) }, (_, index) => {
                const track = covers[(index + row * 3) % covers.length]
                return <Artwork key={index} name={track.title} path={track.cover} size={160} />
              })}
            </div>
          ))}
        </div>
      ))}
    </div>
    <div className="yr-welcome-copy">
      <span className="yr-welcome-year"><AudioLines size={18} /> Tempo <b>{year}</b></span>
      <h1>{ru ? 'Твой музыкальный год' : 'Your year in music'}</h1>
      <p>{ru ? 'Какие песни остались с тобой? Давай послушаем, как прошёл твой год.' : 'Which songs stayed with you? Hear how your year went.'}</p>
    </div>
    <button className="yr-welcome-start" type="button" aria-disabled={leaving} onClick={start}>
      {ru ? 'Посмотреть мой год' : 'See my year'}<ArrowRight size={19} />
    </button>
    <button className="yr-welcome-sound" type="button" aria-label={ru ? 'Музыка в итогах' : 'Recap soundtrack'}
      aria-pressed={musicEnabled} disabled={leaving} onClick={() => onMusicChange(!musicEnabled)}
      title={musicEnabled ? (ru ? 'Выключить музыку в итогах' : 'Mute recap soundtrack') : (ru ? 'Включить музыку в итогах' : 'Enable recap soundtrack')}>
      {musicEnabled ? <Volume2 size={20} /> : <VolumeX size={20} />}
    </button>
  </div>
}
