import { useState, type CSSProperties, type KeyboardEvent } from 'react'
import {
  ArrowDown, ArrowLeft, ArrowRight, BarChart3, Clock3, Headphones, Music2,
  Pause, Play, RotateCcw, Snowflake, X,
} from 'lucide-react'
import Cover from '../../components/common/Cover'
import Snowfall from '../../components/layout/Snowfall'
import './yearRecap.css'

export type RecapDesign = 'aurora' | 'letter' | 'snow'
export type RecapLanguage = 'ru' | 'en'

export interface RecapTrack {
  title: string
  artist: string | null
  cover: string | null
  plays: number
}

export interface RecapStoryData {
  seconds: number
  plays: number
  uniqueTracks: number
  uniqueArtists: number
  months: { seconds: number; plays: number }[]
  tracks: RecapTrack[]
  artists: { name: string; cover: string | null; plays: number }[]
}

type Props = {
  year: number
  lang: RecapLanguage
  design?: RecapDesign
  mode: 'invite' | 'story'
  data?: RecapStoryData | null
  until: Date
  loading?: boolean
  error?: boolean
  onRetry?: () => void
  onDismiss: () => void
  onAccept: () => void
}

const chapterNames = [
  ['Твой год в музыке', 'Your year in music'],
  ['Любимые треки', 'Top tracks'],
  ['Исполнитель года', 'Artist of the year'],
  ['Месяц за месяцем', 'Month by month'],
  ['Год в цифрах', 'The year in numbers'],
] as const

const lightColors = ['#ffc586', '#ff9ac1', '#bee6a9', '#dabdff', '#ffd39a', '#a8d7fd']

function Artwork({ name, path, size }: { name: string; path: string | null; size: number }) {
  return <Cover path={path} label={name} size={size} loading="eager" thumbnailOnly />
}

function Garland() {
  return <div className="yr-garland" aria-hidden="true">
    {Array.from({ length: 12 }, (_, index) => <i key={index} style={{
      '--bulb': lightColors[index % lightColors.length],
      '--drop': `${Math.round(Math.sin(index / 11 * Math.PI) * 18)}px`,
    } as CSSProperties} />)}
  </div>
}

function RecordArt({ year }: { year: number }) {
  return <div className="yr-record-art" aria-hidden="true">
    <div className="yr-record"><i><Snowflake size={29} /></i></div>
    <div className="yr-sleeve">
      <div className="yr-sleeve-wave">
        {[11, 23, 36, 54, 31, 65, 87, 53, 78, 42, 63, 23, 41, 16, 29, 10].map((height, index) =>
          <i key={index} style={{ '--wave': `${height}%` } as CSSProperties} />)}
      </div>
      <span>{year}</span>
    </div>
  </div>
}

function LetterArt({ year }: { year: number }) {
  return <div className="yr-letter-art" aria-hidden="true">
    <div className="yr-postcard"><span>{year}</span><div className="yr-postmark"><Snowflake size={29} /></div><i /><i /><i /></div>
    <div className="yr-envelope"><span><Snowflake size={18} /></span></div>
  </div>
}

function CalendarArt({ year, locale }: { year: number; locale: string }) {
  const monthFormat = new Intl.DateTimeFormat(locale, { month: 'short' })
  return <div className="yr-calendar-art" aria-hidden="true">
    <div><Snowflake size={25} /><strong>{year}</strong></div>
    <div>{Array.from({ length: 12 }, (_, index) =>
      <span key={index}>{monthFormat.format(new Date(year, index, 1)).replace(/\.$/, '')}</span>)}</div>
  </div>
}

function CoverReel({ tracks, lang }: { tracks: RecapTrack[]; lang: RecapLanguage }) {
  const [paused, setPaused] = useState(false)
  const covers = tracks.filter(track => track.cover).slice(0, 7)
  if (!covers.length) return null
  const loop = covers.length > 3
  const action = paused ? (lang === 'ru' ? 'Продолжить движение' : 'Resume motion') : (lang === 'ru' ? 'Остановить движение' : 'Pause motion')

  return <div className={`yr-reel ${loop ? 'yr-reel-loop' : ''}`} data-paused={paused}>
    <div className="yr-reel-lane" aria-hidden="true">
      <div>{covers.map((track, index) => <Artwork key={index} name={track.title} path={track.cover} size={108} />)}</div>
      {loop && [1, 2].map(copy => <div key={copy}>{covers.map((track, index) =>
        <Artwork key={index} name={track.title} path={track.cover} size={108} />)}</div>)}
    </div>
    {loop && <button className="yr-icon yr-reel-control" type="button" aria-label={action} title={action} onClick={() => setPaused(!paused)}>
      {paused ? <Play size={14} /> : <Pause size={14} />}
    </button>}
  </div>
}

export default function YearRecapExperience({
  year, lang, design = 'aurora', mode, data, until, loading, error, onRetry, onDismiss, onAccept,
}: Props) {
  const [chapter, setChapter] = useState(0)
  const [month, setMonth] = useState<number | null>(null)
  const ru = lang === 'ru'
  const locale = ru ? 'ru-RU' : 'en'
  const story = mode === 'story'
  const ready = story && data && data.plays > 0
  const active = ready ? data.months.reduce((best, item, index) => item.seconds > data.months[best].seconds ? index : best, 0) : 0
  const chosen = month ?? active
  const count = (value: number) => value.toLocaleString(locale)
  const time = (seconds: number) => {
    if (seconds >= 3600) return `${(seconds / 3600).toLocaleString(locale, { maximumFractionDigits: 1 })} ${ru ? 'ч' : 'h'}`
    if (seconds >= 60) return `${count(Math.floor(seconds / 60))} ${ru ? 'мин' : 'min'}`
    return `${count(Math.floor(seconds))} ${ru ? 'с' : 's'}`
  }
  const monthName = (index: number, style: 'long' | 'short') =>
    new Intl.DateTimeFormat(locale, { month: style }).format(new Date(year, index, 1))
  const label = ru ? 'Итоги года' : 'Year in review'
  const heading = !story ? `${label} · ${year}` : ready ? chapterNames[chapter][ru ? 0 : 1] : label

  const goTo = (index: number) => setChapter(Math.max(0, Math.min(chapterNames.length - 1, index)))
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!ready || event.altKey || event.ctrlKey || event.metaKey || (event.target as HTMLElement).closest('.yr-chart')) return
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    event.stopPropagation()
    goTo(chapter + (event.key === 'ArrowRight' ? 1 : -1))
  }

  return (
    <section className={`yr-panel yr-${design}`} aria-label={heading} onKeyDown={onKeyDown}>
      <header className="yr-header">
        <span className="yr-mark"><Snowflake size={16} />{story ? `${label} ${year}` : 'Tempo'}</span>
        <button type="button" className="yr-icon yr-close" aria-label={ru ? 'Закрыть' : 'Close'} title={ru ? 'Закрыть' : 'Close'} onClick={onDismiss}><X size={19} /></button>
      </header>

      {!story ? <div className="yr-invitation">
        {design === 'letter' ? <Garland /> : <Snowfall opacity={design === 'snow' ? 68 : 82} />}
        <div className="yr-invite-copy">
          <div className="yr-invite-year">{year}</div>
          <h1>{ru ? 'Твой год в музыке' : 'Your year in music'}</h1>
          <p>{ru ? 'Любимые треки и исполнители, часы с музыкой и самый активный месяц.' : 'Your top tracks and artists, listening time, and most active month.'}</p>
          <div className="yr-invite-actions">
            <button type="button" className="yr-primary" onClick={onAccept}>{ru ? 'Посмотреть итоги' : 'See my year'}<ArrowRight size={17} /></button>
            <button type="button" className="yr-quiet" onClick={onDismiss}>{ru ? 'Позже' : 'Later'}</button>
          </div>
          <small>{ru ? 'В профиле до' : 'In your profile until'} {until.toLocaleDateString(locale, { day: 'numeric', month: 'long' })}</small>
        </div>
        {design === 'aurora' && <RecordArt year={year} />}
        {design === 'letter' && <LetterArt year={year} />}
        {design === 'snow' && <CalendarArt year={year} locale={locale} />}
      </div> : !ready ? <div className="yr-status" role={error ? 'alert' : 'status'}>
        <Headphones size={33} />
        <h1>{error ? (ru ? 'Итоги не загрузились' : 'Couldn’t load your recap') : loading || !data
          ? (ru ? 'Собираем итоги' : 'Putting your recap together')
          : (ru ? 'Пока нет прослушиваний' : 'No listening history yet')}</h1>
        {!loading && !error && data && <p>{ru ? `Tempo пока не записал прослушивания за ${year} год.` : `Tempo hasn’t recorded any listening for ${year} yet.`}</p>}
        {error && <button type="button" className="yr-primary" onClick={onRetry}>{ru ? 'Повторить' : 'Try again'}<RotateCcw size={15} /></button>}
      </div> : <>
        <div className="yr-story" key={chapter}>
          <h1 className="yr-story-title" aria-live="polite">{heading}</h1>

          {chapter === 0 && <div className="yr-duration">
            <div className="yr-big-time">{time(data.seconds)}</div>
            <p>{ru ? 'Всего времени с музыкой' : 'Total time listening'}</p>
            <CoverReel tracks={data.tracks} lang={lang} />
            <div className="yr-inline-metric"><Music2 size={16} />{ru ? 'Разных треков' : 'Different tracks'}<strong>{count(data.uniqueTracks)}</strong></div>
          </div>}

          {chapter === 1 && <div className="yr-top-tracks">
            {data.tracks.length ? <>
              <div className="yr-track-hero">
                <Artwork name={data.tracks[0].title} path={data.tracks[0].cover} size={244} />
                <div><strong>{data.tracks[0].title}</strong><span>{data.tracks[0].artist}</span></div>
              </div>
              <ol className="yr-ranking">
                {data.tracks.slice(0, 5).map((track, index) => <li key={index}>
                  <span className="yr-rank">{index + 1}</span>
                  <Artwork name={track.title} path={track.cover} size={39} />
                  <div><strong>{track.title}</strong><span>{track.artist}</span></div>
                  <span className="yr-plays" title={ru ? 'Прослушивания' : 'Plays'}><Headphones size={13} aria-hidden="true" />{count(track.plays)}</span>
                </li>)}
              </ol>
            </> : <p>{ru ? 'Данные о треках недоступны.' : 'Track details are unavailable.'}</p>}
          </div>}

          {chapter === 2 && <div className="yr-artist">
            {data.artists.length ? <>
              <div className="yr-artist-picture"><Artwork name={data.artists[0].name} path={data.artists[0].cover} size={224} /></div>
              <div className="yr-artist-copy"><strong>{data.artists[0].name}</strong>
                <span><Headphones size={16} />{ru ? 'Прослушивания' : 'Plays'} <b>{count(data.artists[0].plays)}</b></span>
                {data.artists.length > 1 && <ul>
                  {data.artists.slice(1, 4).map((artist, index) => <li key={index}>
                    <span>{index + 2}</span>{artist.name}<b>{count(artist.plays)}</b>
                  </li>)}
                </ul>}
              </div>
            </> : <p>{ru ? 'Данные об исполнителях недоступны.' : 'Artist details are unavailable.'}</p>}
          </div>}

          {chapter === 3 && <div className="yr-activity">
            <div className="yr-month-readout">
              <div><span>{chosen === active && data.months[active].seconds > 0 ? (ru ? 'Самый активный месяц' : 'Most active month') : (ru ? 'Выбранный месяц' : 'Selected month')}</span><strong>{monthName(chosen, 'long')}</strong></div>
              <div className="yr-month-total"><b>{time(data.months[chosen].seconds)}</b><span>
                {ru ? 'Прослушивания' : 'Plays'} · {count(data.months[chosen].plays)}
              </span></div>
            </div>
            <div className="yr-chart" role="group" aria-label={ru ? 'Время прослушивания по месяцам' : 'Listening time by month'} style={{ '--chart-max': Math.max(1, data.months[active].seconds) } as CSSProperties}>
              {data.months.map((point, index) => <button key={index} type="button" aria-pressed={chosen === index}
                aria-label={`${monthName(index, 'long')}, ${time(point.seconds)}`} onClick={() => setMonth(index)}
                onPointerEnter={event => { if (event.pointerType === 'mouse') setMonth(index) }}
                style={{ '--chart-value': point.seconds } as CSSProperties}>
                <span aria-hidden="true" className="yr-chart-track"><i /></span>
                <span aria-hidden="true">{monthName(index, 'short').replace(/\.$/, '')}</span>
                {design === 'snow' && <strong aria-hidden="true">{time(point.seconds)}</strong>}
              </button>)}
            </div>
          </div>}

          {chapter === 4 && <div className="yr-final">
            <div className="yr-final-year">{year}<Snowflake size={37} /></div>
            <div className="yr-final-metrics">
              <div><Clock3 size={17} /><strong>{time(data.seconds)}</strong><span>{ru ? 'Время прослушивания' : 'Listening time'}</span></div>
              <div><Headphones size={17} /><strong>{count(data.plays)}</strong><span>{ru ? 'Прослушивания' : 'Plays'}</span></div>
              <div><Music2 size={17} /><strong>{count(data.uniqueTracks)}</strong><span>{ru ? 'Разных треков' : 'Different tracks'}</span></div>
              <div><BarChart3 size={17} /><strong>{count(data.uniqueArtists)}</strong><span>{ru ? 'Исполнители' : 'Artists'}</span></div>
            </div>
            {data.tracks[0] && <p><ArrowDown size={16} />{ru ? 'Больше всего слушали' : 'Most time listening to'} <strong>{data.tracks[0].title}</strong></p>}
          </div>}
        </div>
        <footer className="yr-footer">
          <button type="button" className="yr-icon" aria-label={ru ? 'Назад' : 'Back'} disabled={chapter === 0} onClick={() => goTo(chapter - 1)}><ArrowLeft size={17} /></button>
          <nav className="yr-chapters" aria-label={ru ? 'Экраны итогов' : 'Recap chapters'}>
            {chapterNames.map((names, index) => <button key={index} type="button" aria-current={index === chapter ? 'step' : undefined}
              aria-label={names[ru ? 0 : 1]} title={names[ru ? 0 : 1]} onClick={() => goTo(index)} />)}
          </nav>
          {chapter === chapterNames.length - 1
            ? <button type="button" className="yr-primary" onClick={onDismiss}>{ru ? 'Готово' : 'Done'}</button>
            : <button type="button" className="yr-primary" onClick={() => goTo(chapter + 1)}>{ru ? 'Дальше' : 'Next'}<ArrowRight size={16} /></button>}
        </footer>
      </>}
    </section>
  )
}
