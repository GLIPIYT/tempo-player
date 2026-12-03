import { type CSSProperties, type PointerEvent } from 'react'
import { AudioLines } from 'lucide-react'
import Cover from '../../components/common/Cover'

export type RecapArtwork = { title: string; cover: string | null }

export function Artwork({ name, path, size }: { name: string; path: string | null; size: number }) {
  return <Cover path={path} label={name} size={size} loading="eager" thumbnailOnly />
}

export function CoverCorner({ tracks, corner = 'bottom-right', large = false }: {
  tracks: RecapArtwork[]
  corner?: 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left'
  large?: boolean
}) {
  const seen = new Set<string>()
  const covers = tracks.filter(track => {
    if (!track.cover || seen.has(track.cover)) return false
    seen.add(track.cover)
    return true
  }).slice(0, 7)
  if (!covers.length) return null
  const loop = covers.length > 1
  const copies = loop ? Math.ceil(8 / covers.length) + 1 : 1
  return <div className="yr-cover-corner" data-corner={corner} data-large={large} data-loop={loop} aria-hidden="true">
    <div className="yr-cover-rows" aria-hidden="true">
      {[0, 1, 2].map(row => {
        const start = row * 2 % covers.length
        const items = [...covers.slice(start), ...covers.slice(0, start)]
        return <div className="yr-cover-row" key={row}>
          <div className="yr-cover-belt" style={{ '--cover-loop-distance': `${-100 / copies}%` } as CSSProperties}>{Array.from({ length: copies }, (_, copy) => <div key={copy}>
            {items.map(track => <Artwork key={track.cover} name={track.title} path={track.cover} size={65} />)}
          </div>)}</div>
        </div>
      })}
    </div>
  </div>
}

export function GenreRecord({ track, style }: { track?: RecapArtwork; style: string }) {
  const tilt = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'mouse' || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const box = event.currentTarget.getBoundingClientRect()
    const x = (event.clientX - box.left) / box.width - .5
    const y = (event.clientY - box.top) / box.height - .5
    event.currentTarget.style.setProperty('--tilt-x', `${(-y * 24).toFixed(1)}deg`)
    event.currentTarget.style.setProperty('--tilt-y', `${(x * 28).toFixed(1)}deg`)
    event.currentTarget.style.setProperty('--tilt-shine', `${50 + x * 44}%`)
  }
  const reset = (event: PointerEvent<HTMLDivElement>) => {
    for (const prop of ['--tilt-x', '--tilt-y', '--tilt-shine']) event.currentTarget.style.removeProperty(prop)
  }

  return <div className="yr-genre-object" data-record-style={style} onPointerMove={tilt} onPointerLeave={reset} aria-hidden="true">
    <div className="yr-record-orbit" />
    <div className="yr-genre-stack">
      <div className="yr-genre-face">
        <div className="yr-genre-label">
          {track?.cover ? <Artwork name={track.title} path={track.cover} size={155} /> : <AudioLines size={41} strokeWidth={1} />}
        </div>
      </div>
    </div>
  </div>
}
