import { useState } from 'react'
import type { UnifiedTrack } from '../../types/models'
import { Artwork, CoverCorner } from './RecapArtwork'
import type { RecapLanguage } from './genreScenes'
import type { RecapTrack } from './YearRecapExperience'
import './recapCovers.css'

export default function RecapCovers({ plays, tracks, lang, initialTrack, onPlay, onOriginal }: {
  plays: number
  tracks: RecapTrack[]
  lang: RecapLanguage
  initialTrack?: UnifiedTrack
  onPlay: (track: UnifiedTrack | undefined) => void
  onOriginal: (track: UnifiedTrack) => void
}) {
  const [selected, setSelected] = useState(() => Math.max(0, tracks.findIndex(track => track.audio === initialTrack)))
  const [previewed, setPreviewed] = useState<number | null>(null)
  const track = tracks[selected]
  const original = track?.original
  const ru = lang === 'ru'
  const number = (value: number) => value.toLocaleString(ru ? 'ru-RU' : 'en')
  const choose = (index: number) => {
    setSelected(index)
    onPlay(tracks[index].audio)
  }

  return <section className="yr-covers-scene">
    <header className="yr-covers-heading">
      <h1 className="yr-headline">{ru ? 'Каверы года' : 'Covers of the year'}</h1>
      <p>{number(plays)} {ru ? 'прослушиваний каверов' : 'cover plays'}</p>
    </header>
    {track && <>
      <ul className="yr-cover-gallery" data-count={tracks.length === 1 ? 'solo' : tracks.length > 3 ? 'many' : 'few'}>
        {tracks.map((entry, index) => (
          <li key={index}>
            <button type="button" className="yr-cover-card"
              data-dimmed={previewed !== null && previewed !== index}
              aria-pressed={selected === index}
              aria-label={entry.artist ? `${entry.title} · ${entry.artist}` : entry.title}
              onPointerEnter={event => { if (event.pointerType === 'mouse') setPreviewed(index) }}
              onPointerLeave={() => setPreviewed(null)}
              onFocus={() => setPreviewed(index)} onBlur={() => setPreviewed(null)}
              onClick={() => choose(index)}>
              <Artwork name={entry.title} path={entry.cover} size={226} />
              <span className="yr-cover-caption" aria-hidden="true">
                <strong>{entry.title}</strong>
                {entry.artist && <small>{entry.artist}</small>}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <div className="yr-cover-selection">
        <div className="yr-cover-meta" key={selected} aria-live="polite">
          <strong>{track.title}</strong>
          <span>{track.artist}{track.artist && ' · '}{number(track.plays)}×</span>
        </div>
        <div className="yr-cover-original">
          {original && (ru ? <span>Хочешь послушать предполагаемый{' '}
            <button type="button" title={original.title} onClick={() => onOriginal(original)}>оригинал</button>?
          </span> : <span>Want to hear the likely{' '}
            <button type="button" title={original.title} onClick={() => onOriginal(original)}>original</button>?
          </span>)}
        </div>
      </div>
    </>}
    <CoverCorner tracks={tracks} corner="bottom-right" large />
  </section>
}
