import { useState } from 'react'
import { AudioLines, CalendarDays, Music2, Repeat2, Search } from 'lucide-react'
import { Artwork, CoverCorner } from './RecapArtwork'
import type { RecapLanguage } from './genreScenes'

type Track = { title: string; artist: string | null; cover: string | null }
export type RecapMoment = { track: Track; playedAt: number; previousAt: number | null }

function MomentTrack({ track }: { track: Track }) {
  return <div className="yr-moment-track">
    <Artwork path={track.cover} name={track.title} size={225} />
    <span><strong>{track.title}</strong>{track.artist && <small>{track.artist}</small>}</span>
  </div>
}

export function FirstPlay({ moment, lang, tracks }: { moment: RecapMoment; lang: RecapLanguage; tracks: Track[] }) {
  const ru = lang === 'ru'
  const date = new Date(moment.playedAt * 1000)
  const locale = ru ? 'ru-RU' : 'en'
  const month = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long' })
    .formatToParts(date).find(part => part.type === 'month')?.value
  return <div className="yr-first-play">
    <div className="yr-first-copy">
      <span className="yr-label"><CalendarDays size={17} />{ru ? 'Первый трек года' : 'First track of the year'}</span>
      <h1 className="yr-headline"><time dateTime={date.toISOString()}>
        <strong>{date.getDate()}</strong><span>{month}</span>
      </time></h1>
      <div className="yr-first-path">
        <span>{ru ? 'Начало года' : 'Start of the year'}</span>
        <i aria-hidden="true" />
        <time dateTime={date.toISOString()}><Music2 size={15} />{date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}</time>
      </div>
    </div>
    <MomentTrack track={moment.track} />
    <CoverCorner tracks={[moment.track, ...tracks]} lang={lang} corner="top-right" />
  </div>
}

function ReturnDates({ moment, lang }: { moment: RecapMoment; lang: RecapLanguage }) {
  const ru = lang === 'ru'
  if (moment.previousAt === null) return null
  const locale = ru ? 'ru-RU' : 'en'
  const from = new Date(moment.previousAt * 1000)
  const to = new Date(moment.playedAt * 1000)
  const day = (date: Date) => date.toLocaleDateString(locale, { day: 'numeric', month: 'short' })
  return <>
    <div className="yr-return-path">
      <time dateTime={from.toISOString()}>{day(from)}</time><i aria-hidden="true" /><time dateTime={to.toISOString()}>{day(to)}</time>
    </div>
    <p><b>{Math.floor((moment.playedAt - moment.previousAt) / 86_400).toLocaleString(locale)}</b> {ru ? 'дн. между двумя прослушиваниями' : 'days between plays'}</p>
  </>
}

export function ReturnPlay({ moment, returns, lang }: { moment: RecapMoment; returns: RecapMoment[]; lang: RecapLanguage }) {
  const ru = lang === 'ru'
  return <div className="yr-return-play">
    <div className="yr-return-copy">
      <span className="yr-label"><Repeat2 size={17} />{ru ? 'Возвращение года' : 'Comeback of the year'}</span>
      <h1 className="yr-headline">{ru ? 'Снова в очереди' : 'Back in the queue'}</h1>
      <ReturnDates moment={moment} lang={lang} />
    </div>
    <MomentTrack track={moment.track} />
    <CoverCorner tracks={returns.map(entry => entry.track)} lang={lang} corner="bottom-left" large />
  </div>
}

export function MoreReturns({ moments, lang }: { moments: RecapMoment[]; lang: RecapLanguage }) {
  const [selected, setSelected] = useState(0)
  const ru = lang === 'ru'
  const moment = moments[selected]
  return <div className="yr-more-returns">
    <h1 className="yr-headline">{ru ? 'Ещё вернулись в очередь' : 'More comebacks'}</h1>
    <ul className="yr-track-picker" aria-label={ru ? 'Треки, которые вернулись' : 'Tracks you returned to'}>
      {moments.map((entry, index) => <li key={index}>
        <button type="button" aria-pressed={selected === index} onClick={() => setSelected(index)}>
          <Artwork name={entry.track.title} path={entry.track.cover} size={38} />
          <span><strong title={entry.track.title}>{entry.track.title}</strong><small>{entry.track.artist}</small></span>
        </button>
      </li>)}
    </ul>
    <div className="yr-return-detail" key={selected} aria-live="polite">
      <Artwork name={moment.track.title} path={moment.track.cover} size={157} />
      <div className="yr-return-copy">
        <strong>{moment.track.title}</strong>
        <ReturnDates moment={moment} lang={lang} />
      </div>
    </div>
    <CoverCorner tracks={moments.map(entry => entry.track)} lang={lang} corner="bottom-right" />
  </div>
}

type CoverTrack = Track & { plays: number }

function originalSearchTitle(title: string): string {
  const namedOriginal = title.match(/[([{]\s*(?:cover\s+of|кавер\s+на)\s+([^)\]}]+)[)\]}]/iu)
  return namedOriginal?.[1].trim() || title
    .replace(/[([{]\s*(?:cover(?:\s+by\s+[^)\]}]+)?|кавер)\s*[)\]}]/giu, ' ')
    .replace(/\s+/g, ' ').trim()
}

export function CoverPlays({ plays, tracks, lang, onSearch }: {
  plays: number
  tracks: CoverTrack[]
  lang: RecapLanguage
  onSearch: (query: string) => void
}) {
  const [selected, setSelected] = useState(0)
  const ru = lang === 'ru'
  const track = tracks[selected]
  const originalTitle = track && originalSearchTitle(track.title)
  return <div className="yr-cover-plays">
    <div className="yr-cover-plays-copy">
      <h1 className="yr-headline"><AudioLines size={24} />{ru ? 'Каверы' : 'Covers'}</h1>
      <p><strong>{plays.toLocaleString(ru ? 'ru-RU' : 'en')}</strong> {ru ? 'прослушиваний треков с пометкой о кавере' : 'plays of tracks marked as covers'}</p>
    </div>
    {track && <div className="yr-cover-feature" key={selected}>
      <Artwork name={track.title} path={track.cover} size={181} />
      <strong>{track.title}</strong>
      {track.artist && <span>{track.artist}</span>}
      {originalTitle && <button className="yr-primary" type="button" onClick={() => onSearch(originalTitle)}>
        <Search size={16} />{ru ? 'Искать оригинал в SoundCloud' : 'Find the original on SoundCloud'}
      </button>}
    </div>}
    {tracks.length > 1 && <ul className="yr-track-picker" aria-label={ru ? 'Прослушанные каверы' : 'Covers you played'}>
      {tracks.map((entry, index) => <li key={index}>
        <button type="button" aria-pressed={selected === index} onClick={() => setSelected(index)}>
          <Artwork name={entry.title} path={entry.cover} size={38} />
          <span><strong title={entry.title}>{entry.title}</strong><small>{entry.artist}</small></span>
          <b>{entry.plays}×</b>
        </button>
      </li>)}
    </ul>}
    <CoverCorner tracks={tracks} lang={lang} corner="bottom-right" large />
  </div>
}
