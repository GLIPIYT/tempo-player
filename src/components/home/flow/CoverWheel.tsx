import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent, type MouseEvent, type ComponentType } from 'react'
import { Pause, Play } from 'lucide-react'
import { WheelGrab } from '../../library/wheelMotion'
import { arcPitch, arcPose, closestTurn, coastTarget } from './arcMotion'
import { useCoverTint } from './coverTint'
import { arcSlots, wrapped, type FlowSong } from './songs'

export type ArtworkProps = { item: FlowSong; active: boolean }
export type WheelOptions = {
  t: (key: string) => string
  Artwork?: ComponentType<ArtworkProps>
  onTrackMenu?: (event: MouseEvent, index: number) => void
}

type Props = WheelOptions & {
  songs: FlowSong[]
  index: number
  visible: boolean
  playing: boolean
  choose: (index: number) => void
  onTint: (color: string | null) => void
}

export default function CoverWheel({ songs, index, visible, playing, choose, onTint, t, Artwork, onTrackMenu }: Props) {
  const [position, paint] = useState(index)
  const cursor = useRef(index)
  const frame = useRef(0)
  const grab = useRef<WheelGrab | null>(null)
  const dragged = useRef(false)
  const target = useRef(index)
  const size = songs.length

  const settle = useCallback((end: number) => {
    cancelAnimationFrame(frame.current)
    target.current = end
    const start = cursor.current
    const distance = end - start
    const duration = Math.min(600, 240 + 135 * Math.abs(distance))
    const startTime = performance.now()
    const draw = (now: number) => {
      const t = Math.max(0, Math.min(1, (now - startTime) / duration))
      cursor.current = end - distance * (1 - t) ** 3
      paint(cursor.current)
      if (t < 1) frame.current = requestAnimationFrame(draw)
    }
    if (!visible || !distance || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      cursor.current = end
      paint(end)
    } else frame.current = requestAnimationFrame(draw)
  }, [visible])

  useEffect(() => () => cancelAnimationFrame(frame.current), [])
  useEffect(() => {
    if (!grab.current && (!visible || wrapped(target.current, size) !== index)) {
      settle(closestTurn(cursor.current, index, size))
    }
  }, [index, size, visible, settle])

  function move(event: PointerEvent<HTMLDivElement>) {
    if (grab.current?.pointer !== event.pointerId) return
    const travel = grab.current.move(event.clientX, event.timeStamp, event.clientY)
    if (!travel) return
    if (!dragged.current) {
      // The starting cover may rotate off-screen before the gesture ends.
      event.currentTarget.setPointerCapture(event.pointerId)
      event.currentTarget.dataset.dragging = 'true'
      dragged.current = true
    }
    cursor.current += travel
    if (!frame.current) frame.current = requestAnimationFrame(() => {
      frame.current = 0
      paint(cursor.current)
    })
  }

  function finish(event: PointerEvent<HTMLDivElement>) {
    if (grab.current?.pointer !== event.pointerId) return
    const released = event.type === 'pointerup'
    if (released) cursor.current += grab.current.move(event.clientX, event.timeStamp, event.clientY)
    const { click, speed } = grab.current.release(event.timeStamp)
    grab.current = null
    delete event.currentTarget.dataset.dragging
    dragged.current = !released || !click
    if (!released || click) {
      settle(closestTurn(cursor.current, index, size))
      return
    }
    const end = coastTarget(cursor.current, window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : speed, size)
    settle(end)
    const next = wrapped(end, size)
    if (next !== index) choose(next)
  }

  const centre = Math.round(position)
  const song = songs[wrapped(centre, size)]
  const art = useCoverTint(song, visible, onTint)
  const playLabel = t(playing ? 'Pause' : 'Play mix')
  return <>
    <div className="arc" role="group" aria-label={t('Mix tracks')}
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0 || grab.current || size < 2) return
        const rect = event.currentTarget.getBoundingClientRect()
        const cover = (event.target as Element).closest('button')
        if (!cover) return
        cover.setPointerCapture(event.pointerId)
        cancelAnimationFrame(frame.current)
        frame.current = 0
        grab.current = new WheelGrab(event.pointerId, event.clientX, event.timeStamp, arcPitch(rect.width, rect.height), event.clientY)
        dragged.current = false
      }}
      onPointerMove={move}
      onPointerCancel={finish}
      onLostPointerCapture={event => { if (event.target === event.currentTarget) finish(event) }}
      onPointerUp={finish}
      onKeyDown={event => {
        if (size > 1 && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
          event.preventDefault()
          event.stopPropagation()
          choose(index + (event.key === 'ArrowRight' ? 1 : -1))
        }
      }}>
      {arcSlots(songs, centre).map(({ offset, song: item }) => {
        const pose = arcPose(offset + centre - position, size)
        return <button type="button" className="arc-song" key={item.id} ref={offset === 0 ? art : undefined} data-slot={Math.abs(offset)}
          tabIndex={offset === 0 ? 0 : -1}
          style={pose as CSSProperties}
          title={item.artist + ' — ' + item.title}
          aria-label={offset === 0 ? playLabel + ' · ' + item.title : item.title}
          onContextMenu={event => onTrackMenu?.(event, wrapped(centre + offset, size))}
          onClick={event => { if (!dragged.current || !event.detail) choose(centre + offset) }}>
          <span className="arc-art">{Artwork ? <Artwork item={item} active={!offset} /> : <img src={item.image ?? undefined} alt="" draggable={false} />}</span>
          {!offset && (playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />)}
        </button>
      })}
    </div>
    <div className="flow-caption" key={song.id} aria-live="polite">
      <strong>{song.title}</strong><span>{song.artist}</span>
    </div>
  </>
}
