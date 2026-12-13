import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Pause } from 'lucide-react'

const slots = [0, 1, 2, 3, 4, 5]
const stepSeconds = 6

// Fixed slots follow the same CSS arc one step apart. Only the sleeve
// crossing the invisible seam changes its image, once per six seconds.
export default function CoverWheel<T extends { id: number; title: string }>({
  items, artwork, artist, active, play, t,
}: {
  items: T[]
  artwork: (song: T) => ReactNode
  artist: (song: T) => string
  active: (song: T) => boolean
  play: (song: T) => void
  t: (key: string) => string
}) {
  const wheel = useRef<HTMLDivElement>(null)
  const [running, setRunning] = useState(false)
  const [step, setStep] = useState(0)

  useEffect(() => {
    const node = wheel.current
    if (!node) return
    let visible = false
    const update = () => setRunning(visible && !document.hidden)
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting
      update()
    })
    observer.observe(node)
    document.addEventListener('visibilitychange', update)
    return () => {
      observer.disconnect()
      document.removeEventListener('visibilitychange', update)
    }
  }, [])

  const pool = items.length
  const size = Math.min(pool, slots.length)
  return <div ref={wheel} role="group" aria-label={t('Library covers')}
    className="fan" data-running={running && size > 1}
    style={{ '--step': stepSeconds + 's', '--slots': size } as CSSProperties}>
    {pool > 0 && <div className="sleeve-light" aria-hidden="true">
      {Array.from({ length: Math.min(2, pool) }, (_, i) => {
        const song = items[(step + Math.floor(size / 2) - 1 + i + pool) % pool]
        return <span key={song.id}>{artwork(song)}</span>
      })}
    </div>}
    {slots.slice(0, size).map(slot => {
      const song = items[wheelIndex(slot, step, pool)]
      const playing = active(song)
      // Each visible sleeve stays behind its right neighbour. Only the
      // fully faded sleeve moves from back to front at the seam.
      const layer = wheelLayer(slot, step, size)
      const phase = slot - size + (size < slots.length ? 0.5 : 1)
      return <div key={slot} className="orbit" style={{ '--phase': phase, '--layer': layer } as CSSProperties}
        onAnimationIteration={event => {
          if (event.animationName === 'sleeve-orbit') setStep(n => (n + 1) % (size * pool))
        }}>
        <button title={[artist(song), song.title].filter(Boolean).join(' — ')} aria-pressed={playing}
          aria-label={t(playing ? 'Pause' : 'Play') + ' • ' + song.title} onClick={() => play(song)}>
          {artwork(song)}
          {playing && <Pause size={23} fill="currentColor"/>}
        </button>
      </div>
    })}
  </div>
}

function wheelLayer(slot: number, step: number, size: number) {
  return (slot - step % size + size) % size
}

export function wheelIndex(slot: number, step: number, pool: number) {
  const size = Math.min(pool, slots.length)
  return (step + wheelLayer(slot, step, size)) % pool
}
