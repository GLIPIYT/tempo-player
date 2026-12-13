import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Pause } from 'lucide-react'
import { attachWheelMotion } from './attachWheelMotion'
import { maxSlots, wheelIndex, wheelLayer } from './wheelMotion'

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
  const track = useRef<HTMLDivElement>(null)
  const [step, setStep] = useState(0)
  const pool = items.length
  const size = Math.min(pool, maxSlots)

  useLayoutEffect(() => {
    if (track.current) return attachWheelMotion(track.current, setStep)
  }, [size])

  return <div className="fan" role="group" aria-label={t('Library covers')}>
    {pool > 0 && <div className="sleeve-light" aria-hidden="true">
      {Array.from({ length: Math.min(2, pool) }, (_, i) => {
        const song = items[((step + Math.floor(size / 2) - 1 + i) % pool + pool) % pool]
        return <span key={song.id}>{artwork(song)}</span>
      })}
    </div>}
    <div ref={track} className="wheel-track">
      {Array.from({ length: size }, (_, slot) => {
        const song = items[wheelIndex(slot, step, pool)]
        const playing = active(song)
        // The hit area always stays behind the next button, even when its
        // artwork is raised above all the other sleeves.
        return <div key={slot} className="wheel-slot" style={{ '--layer': wheelLayer(slot, step, size) } as CSSProperties}>
          <button type="button" className="wheel-hit" aria-pressed={playing}
            title={[artist(song), song.title].filter(Boolean).join(' — ')}
            aria-label={t(playing ? 'Pause' : 'Play') + ' • ' + song.title} onClick={() => play(song)}/>
          <div className="orbit" aria-hidden="true">
            <div className="sleeve-face">
              {artwork(song)}
              {playing && <Pause size={23} fill="currentColor"/>}
            </div>
          </div>
        </div>
      })}
    </div>
  </div>
}
