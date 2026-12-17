import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent, type MouseEvent, type ComponentType } from 'react'
import { Pause, Play } from 'lucide-react'
import { WheelGrab } from '../../library/wheelMotion'
import { arcPitch, arcPose, closestTurn, coastTarget } from './arcMotion'
import { useCoverTint } from './coverTint'
import { arcSlots, captionChanged, wrapped, type FlowSong } from './songs'
import { openExternalUrl } from '../../../utils/externalLinks'
import { toast } from '../../common/Toast'
import { useCatalogInfo } from '../../../features/home/flowCatalog'

export type ArtworkProps = { item: FlowSong; active: boolean }
export type WheelOptions = {
  t: (key: string) => string
  Artwork?: ComponentType<ArtworkProps>
  onTrackMenu?: (event: MouseEvent, index: number) => void
  onArtist?: (index: number) => void
  endless?: boolean
}

type Props = WheelOptions & {
  songs: FlowSong[]
  index: number
  visible: boolean
  playing: boolean
  choose: (index: number) => void
  onTint: (color: string | null) => void
}

export default function CoverWheel({ songs, index, visible, playing, choose, onTint, t, Artwork, onTrackMenu, onArtist, endless }: Props) {
  const [position, paint] = useState(index)
  const cursor = useRef(index)
  const frame = useRef(0)
  const grab = useRef<WheelGrab | null>(null)
  const dragged = useRef(false)
  const target = useRef(index)
  const previousSongs = useRef(songs)
  const size = songs.length

  const settle = useCallback((end: number, flick = false) => {
    cancelAnimationFrame(frame.current)
    frame.current = 0
    target.current = end
    const start = cursor.current
    const distance = end - start
    const duration = Math.min(600, (flick ? 240 : 320) + 135 * Math.abs(distance))
    let startTime: number | undefined
    const draw = (now: number) => {
      startTime ??= now
      const t = Math.min(1, (now - startTime) / duration)
      const eased = flick ? 1 - (1 - t) ** 3 : t * t * (3 - 2 * t)
      cursor.current = start + distance * eased
      paint(cursor.current)
      frame.current = t < 1 ? requestAnimationFrame(draw) : 0
    }
    if (!visible || !distance || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      cursor.current = end
      paint(end)
    } else frame.current = requestAnimationFrame(draw)
  }, [visible])

  useEffect(() => () => cancelAnimationFrame(frame.current), [])
  useLayoutEffect(() => {
    const previous = previousSongs.current
    previousSongs.current = songs
    if (grab.current) return
    // Keep the actual centre cover anchored if shuffle or a queue edit moves
    // it to a new slot. A fresh native snapshot may have identical contents.
    const centre = Math.round(cursor.current)
    const oldId = previous[wrapped(centre, previous.length)].id
    const reordered = songs[wrapped(centre, size)].id !== oldId
    if (reordered) {
      const anchor = songs.findIndex(item => item.id === oldId)
      cursor.current = anchor < 0 ? index : anchor + (cursor.current - centre)
      paint(cursor.current)
    }
    if (reordered || !visible || (endless ? target.current : wrapped(target.current, size)) !== index) {
      settle(endless ? index : closestTurn(cursor.current, index, size))
    }
  }, [index, size, visible, settle, songs, endless])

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
    if (endless) cursor.current = Math.min(size - 1, Math.max(0, cursor.current))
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
      settle(endless ? index : closestTurn(cursor.current, index, size))
      return
    }
    const coast = coastTarget(cursor.current, window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : speed, size)
    const end = endless ? Math.min(size - 1, Math.max(0, coast)) : coast
    settle(end, true)
    const next = wrapped(end, size)
    if (next !== index) choose(next)
  }

  const centre = Math.round(position)
  // The wheel can cross several covers during a single skip. Follow the
  // selected queue entry for the caption, the moving cover for its tint.
  const song = songs[index]
  const catalogInfo = useCatalogInfo(song.catalogId)
  const art = useCoverTint(songs[wrapped(centre, size)], visible, onTint)
  const caption = useRef<HTMLDivElement>(null)
  const previousCaption = useRef(song)
  useLayoutEffect(() => {
    const changed = captionChanged(previousCaption.current, song)
    previousCaption.current = song
    const el = caption.current
    if (!changed || !el || !visible || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    for (const animation of el.getAnimations()) animation.cancel()
    el.animate([{ opacity: 0, transform: 'translateY(5px)' }, { opacity: 1, transform: 'translateY(0)' }],
      { duration: 320, easing: 'ease-out' })
  }, [song, visible])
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
      {visible && arcSlots(songs, centre).map(({ offset, song: item }) => {
        if (endless && centre + offset >= size) return null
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
    <div className="flow-caption" ref={caption} aria-live="polite">
      {song.songUrl ? <button type="button" className="flow-song-link"
        title={t(song.original ? 'Open original on SoundCloud' : 'Open on SoundCloud') + catalogInfo}
        onClick={() => void openExternalUrl(song.songUrl!).catch(() => toast.show(t('Could not open external link'), 'error'))}>
        {song.title}
      </button> : <strong>{song.title}</strong>}
      <span>{onArtist && song.artist !== t('Unknown artist')
        ? <button type="button" className="flow-artist" title={song.artist} onClick={() => onArtist(index)}>{song.artist}</button>
        : song.artist}</span>
    </div>
  </>
}
