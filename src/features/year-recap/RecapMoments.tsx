import { AudioLines, CalendarDays, Repeat2 } from 'lucide-react'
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
      <p>{ru ? 'С этого трека началась история твоего года в Tempo.' : 'This is the track that started your year in Tempo.'}</p>
    </div>
    <MomentTrack track={moment.track} />
    <CoverCorner tracks={[moment.track, ...tracks]} lang={lang} corner="top-right" />
  </div>
}

export function ReturnPlay({ moment, lang }: { moment: RecapMoment; lang: RecapLanguage }) {
  const ru = lang === 'ru'
  if (moment.previousAt === null) return null
  const locale = ru ? 'ru-RU' : 'en'
  const from = new Date(moment.previousAt * 1000)
  const to = new Date(moment.playedAt * 1000)
  const day = (date: Date) => date.toLocaleDateString(locale, { day: 'numeric', month: 'short' })
  return <div className="yr-return-play">
    <div className="yr-return-copy">
      <span className="yr-label"><Repeat2 size={17} />{ru ? 'Возвращение года' : 'Comeback of the year'}</span>
      <h1 className="yr-headline">{ru ? 'Снова в очереди' : 'Back in the queue'}</h1>
      <div className="yr-return-path">
        <time dateTime={from.toISOString()}>{day(from)}</time><i aria-hidden="true" /><time dateTime={to.toISOString()}>{day(to)}</time>
      </div>
      <p><b>{Math.floor((moment.playedAt - moment.previousAt) / 86_400).toLocaleString(locale)}</b> {ru ? 'дн. между двумя прослушиваниями' : 'days between plays'}</p>
    </div>
    <MomentTrack track={moment.track} />
  </div>
}

export function CoverPlays({ plays, track, tracks, lang }: { plays: number; track: Track | null; tracks: Track[]; lang: RecapLanguage }) {
  const ru = lang === 'ru'
  return <div className="yr-cover-plays">
    <div className="yr-cover-plays-copy">
      <span className="yr-label"><AudioLines size={17} />{ru ? 'Знакомая мелодия' : 'A familiar tune'}</span>
      <h1 className="yr-headline">{ru ? 'Каверы' : 'Covers'}</h1>
      <strong>{plays.toLocaleString(ru ? 'ru-RU' : 'en')}</strong>
      <p>{ru ? 'прослушиваний треков с пометкой о кавере' : 'plays of tracks marked as covers'}</p>
    </div>
    {track && <div className="yr-cover-feature">
      <span className="yr-label">{ru ? 'Самый частый кавер' : 'Most-played cover'}</span>
      <MomentTrack track={track} />
    </div>}
    {track && <CoverCorner tracks={[track, ...tracks.filter(entry => /[[(](?:cover|кавер)[\s\])]/i.test(entry.title))]} lang={lang} corner="bottom-left" />}
  </div>
}
