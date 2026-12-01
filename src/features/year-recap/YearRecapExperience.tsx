import { useState, type CSSProperties, type KeyboardEvent } from 'react'
import { ArrowDownRight, ArrowLeft, ArrowRight, AudioLines, Headphones, Pause, Play, Repeat2, Snowflake, X } from 'lucide-react'
import Cover from '../../components/common/Cover'
import Snowfall from '../../components/layout/Snowfall'
import { findGenreScene, normalizeSceneGenre, openScene, strongestGenre, type RecapGenre, type RecapLanguage } from './genreScenes'
import './yearRecap.css'

export interface RecapTrack {
  title: string
  artist: string | null
  cover: string | null
  genre?: string | null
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
  genres: RecapGenre[]
  replayTrack?: RecapTrack | null
  coverPlays?: number
  leadingArtistGenre?: RecapGenre | null
}

type Props = {
  year: number
  lang: RecapLanguage
  mode: 'invite' | 'story'
  data?: RecapStoryData | null
  until: Date
  loading?: boolean
  error?: boolean
  onRetry?: () => void
  onDismiss: () => void
  onAccept: () => void
}

const chapters = [
  ['Жанр года', 'Genre of the year'],
  ['На повторе', 'On repeat'],
  ['Исполнитель года', 'Artist of the year'],
  ['Как звучал год', 'How the year sounded'],
  ['Сохранить в памяти', 'A year to remember'],
] as const

const wave = [18, 30, 52, 33, 75, 43, 62, 90, 67, 45, 70, 31, 57, 35, 29, 49, 17, 26, 13]

function Artwork({ name, path, size }: { name: string; path: string | null; size: number }) {
  return <Cover path={path} label={name} size={size} loading="eager" thumbnailOnly />
}

function CoverCorner({ tracks, lang }: { tracks: RecapTrack[]; lang: RecapLanguage }) {
  const [paused, setPaused] = useState(false)
  const seen = new Set<string>()
  const covers = tracks.filter(track => {
    if (!track.cover || seen.has(track.cover)) return false
    seen.add(track.cover)
    return true
  }).slice(0, 7)
  if (!covers.length) return null
  const loop = covers.length >= 4
  const text = paused
    ? (lang === 'ru' ? 'Продолжить движение обложек' : 'Resume cover motion')
    : (lang === 'ru' ? 'Остановить движение обложек' : 'Pause cover motion')
  return <div className="yr-cover-corner" data-paused={paused} data-loop={loop}>
    <div className="yr-cover-rows" aria-hidden="true">
      {[0, 1, 2].map(row => {
        const start = row * 2 % covers.length
        const items = [...covers.slice(start), ...covers.slice(0, start)]
        return <div className="yr-cover-row" key={row}>
          <div className="yr-cover-belt">{(loop ? [0, 1, 2] : [0]).map(copy => <div key={copy}>
            {items.map(track => <Artwork key={track.cover} name={track.title} path={track.cover} size={65} />)}
          </div>)}</div>
        </div>
      })}
    </div>
    {loop && <button className="yr-icon yr-motion" type="button" aria-label={text} title={text} onClick={() => setPaused(!paused)}>
      {paused ? <Play size={14} /> : <Pause size={14} />}
    </button>}
  </div>
}

function GenreArt({ type, tracks }: { type: string; tracks: RecapTrack[] }) {
  return <div className={`yr-genre-art yr-art-${type}`} aria-hidden="true">
    <div className="yr-art-wave">{wave.map((height, index) => <i key={index} style={{ '--wave': `${height}%` } as CSSProperties} />)}</div>
    {tracks.slice(0, 3).map((track, index) => <figure key={track.title + index}>
      <Artwork name={track.title} path={track.cover} size={295} />
      <figcaption>{track.title}</figcaption>
    </figure>)}
  </div>
}

function Invitation({ year, until, ru, locale, onAccept, onDismiss }: {
  year: number
  until: Date
  ru: boolean
  locale: string
  onAccept: () => void
  onDismiss: () => void
}) {
  return <div className="yr-invitation">
    <Snowfall opacity={66} />
    <div className="yr-invitation-copy">
      <h1>{ru ? 'Год на повторе' : 'A year on repeat'}</h1>
      <p>{ru ? 'Какой жанр задал тон и какая песня возвращала тебя к кнопке повтора?' : 'Which genre set the tone, and what song kept you coming back?'}</p>
      <div className="yr-invite-actions">
        <button type="button" className="yr-primary" onClick={onAccept}>{ru ? 'Посмотреть итоги' : 'See my year'}<ArrowRight size={17} /></button>
        <button type="button" className="yr-quiet" onClick={onDismiss}>{ru ? 'Позже' : 'Later'}</button>
      </div>
      <p className="yr-invitation-date">{ru ? 'В профиле до' : 'In your profile until'} {until.toLocaleDateString(locale, { day: 'numeric', month: 'long' })}</p>
    </div>
    <div className="yr-invite-art" aria-hidden="true">
      <div className="yr-invite-disc" />
      <div className="yr-invite-print"><div><AudioLines size={26} /><span>Tempo</span></div><b>{year}</b><Snowflake size={46} strokeWidth={1} /></div>
    </div>
  </div>
}

export default function YearRecapExperience({
  year, lang, mode, data, until, loading, error, onRetry, onDismiss, onAccept,
}: Props) {
  const [chapter, setChapter] = useState(0)
  const [month, setMonth] = useState<number | null>(null)
  const ru = lang === 'ru'
  const langIndex = ru ? 0 : 1
  const locale = ru ? 'ru-RU' : 'en'
  const story = mode === 'story'
  const ready = story && data && data.plays > 0
  const genre = ready ? strongestGenre(data.genres) : null
  const scene = genre ? findGenreScene(genre.genre) : openScene
  const [paper, ink, accent] = scene.palette
  const sceneTracks = data?.tracks.filter(track => track.genre &&
    (normalizeSceneGenre(track.genre) === normalizeSceneGenre(genre?.genre ?? '') ||
      (scene !== openScene && findGenreScene(track.genre) === scene))) ?? []
  const artwork = sceneTracks.length ? sceneTracks : data?.tracks ?? []
  const replay = data?.replayTrack ?? data?.tracks[0]
  const replayAlternatives = (data?.tracks ?? []).filter(track => track.title !== replay?.title || track.artist !== replay?.artist)
  const leadingArtist = data?.artists[0]
  const peak = ready ? data.months.reduce((best, item, index) => item.seconds > data.months[best].seconds ? index : best, 0) : 0
  const chosen = month ?? peak
  const count = (value: number) => value.toLocaleString(locale)
  const time = (seconds: number) => {
    if (seconds >= 3600) return `${(seconds / 3600).toLocaleString(locale, { maximumFractionDigits: 1 })} ${ru ? 'ч' : 'h'}`
    if (seconds >= 60) return `${count(Math.floor(seconds / 60))} ${ru ? 'мин' : 'min'}`
    return `${count(Math.floor(seconds))} ${ru ? 'с' : 's'}`
  }
  const monthName = (index: number, style: 'long' | 'short') =>
    new Intl.DateTimeFormat(locale, { month: style }).format(new Date(year, index, 1))
  const label = ru ? 'Итоги года' : 'Year in review'
  const chapterLabel = chapter === 0 && !genre ? (ru ? 'Твой год в музыке' : 'Your year in music') : chapters[chapter][langIndex]
  const genreName = genre?.genre ?? ''
  const goTo = (index: number) => setChapter(Math.max(0, Math.min(chapters.length - 1, index)))
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!ready || event.altKey || event.ctrlKey || event.metaKey || (event.target as HTMLElement).closest('.yr-chart')) return
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    event.stopPropagation()
    goTo(chapter + (event.key === 'ArrowRight' ? 1 : -1))
  }

  return (
    <section className={`yr-panel ${!story ? 'yr-invite-panel' : `yr-page-${chapter}`}`} data-scene={scene.id}
      style={{ '--yr-scene-paper': paper, '--yr-scene-ink': ink, '--yr-scene-accent': accent } as CSSProperties}
      aria-label={story ? chapterLabel : label} onKeyDown={onKeyDown}>
      <header className="yr-header">
        <span className="yr-mark"><Snowflake size={16} />{story ? `${label} ${year}` : `Tempo · ${year}`}</span>
        {ready && <span className="yr-issue-page">{String(chapter + 1).padStart(2, '0')} / {String(chapters.length).padStart(2, '0')}</span>}
        <button type="button" className="yr-icon yr-close" aria-label={ru ? 'Закрыть' : 'Close'} title={ru ? 'Закрыть' : 'Close'} onClick={onDismiss}><X size={19} /></button>
      </header>

      {!story ? <Invitation year={year} until={until} ru={ru} locale={locale} onAccept={onAccept} onDismiss={onDismiss} />
      : !ready ? <div className="yr-status" role={error ? 'alert' : 'status'}>
        <Headphones size={33} />
        <h1>{error ? (ru ? 'Итоги не загрузились' : 'Couldn’t load your recap') : loading || !data
          ? (ru ? 'Собираем итоги' : 'Putting your recap together')
          : (ru ? 'Пока нет прослушиваний' : 'No listening history yet')}</h1>
        {!loading && !error && data && <p>{ru ? `Tempo пока не записал прослушивания за ${year} год.` : `Tempo hasn’t recorded any listening for ${year} yet.`}</p>}
        {error && <button type="button" className="yr-primary" onClick={onRetry}>{ru ? 'Повторить' : 'Try again'}</button>}
      </div> : <>
        <div className="yr-story" key={chapter}>
          {chapter === 0 && <div className={`yr-genre yr-genre-${scene.art}`}>
            <div className="yr-genre-copy">
              <span className="yr-label"><AudioLines size={18} />{chapterLabel}</span>
              <h1 className="yr-headline" aria-live="polite">{genre ? genreName : ru ? 'Год на повторе' : 'A year on repeat'}</h1>
              <p>{scene.line[langIndex]}</p>
              {genre ? <div className="yr-genre-meta">
                <span><b>{time(genre.listenedSec)}</b>{ru ? 'в этом жанре' : 'in this genre'}</span>
                <span><b>{count(genre.uniqueTracks)}</b>{ru ? 'разных треков' : 'different tracks'}</span>
                {genre.sharePct >= 1 && <span><b>{count(Math.round(genre.sharePct))}%</b>{ru ? 'от времени с музыкой' : 'of your listening time'}</span>}
              </div> : <div className="yr-genre-meta"><span><b>{time(data.seconds)}</b>{ru ? 'с музыкой за год' : 'listening this year'}</span></div>}
            </div>
            <GenreArt type={scene.art} tracks={artwork.filter(track => track.cover)} />
            <CoverCorner tracks={data.tracks} lang={lang} />
          </div>}

          {chapter === 1 && <div className="yr-replay">
            {replay ? <>
              <div className="yr-replay-sleeve">
                <div className="yr-replay-disc" aria-hidden="true" />
                <Artwork name={replay.title} path={replay.cover} size={328} />
              </div>
              <div className="yr-replay-copy">
                <span className="yr-label"><Repeat2 size={17} />{chapterLabel}</span>
                <h1 className="yr-headline" aria-live="polite">{replay.title}</h1>
                <p className="yr-performer">{replay.artist}</p>
                <div className="yr-replay-count"><b>{count(replay.plays)}×</b><span>{ru ? 'столько раз трек звучал за год' : 'times this track played this year'}</span></div>
                {replayAlternatives.length > 0 && <ul className="yr-track-others" aria-label={ru ? 'Другие любимые треки' : 'Other top tracks'}>
                  {replayAlternatives.slice(0, 3).map((track, index) => <li key={index}>
                    <Artwork name={track.title} path={track.cover} size={29} />
                    <span>{track.title}</span><b>{count(track.plays)}×</b>
                  </li>)}
                </ul>}
              </div>
            </> : <div className="yr-status"><h1>{chapterLabel}</h1><p>{ru ? 'Данные о треках недоступны.' : 'Track details are unavailable.'}</p></div>}
          </div>}

          {chapter === 2 && <div className="yr-artist">
            {leadingArtist ? <>
              <div className="yr-artist-copy">
                <span className="yr-label"><Headphones size={17} />{chapterLabel}</span>
                <h1 className="yr-headline" aria-live="polite">{leadingArtist.name}</h1>
                <p>{ru ? 'С музыкой этого исполнителя ты провёл больше всего времени.' : 'You spent more listening time with this artist than any other.'}</p>
                <div className="yr-artist-tally"><b>{count(leadingArtist.plays)}</b>{ru ? 'прослушиваний' : 'plays'}</div>
                {data.leadingArtistGenre && <div className="yr-artist-genre">
                  <AudioLines size={17} />
                  <span>{ru ? 'Больше всего с этим артистом звучал' : 'Your main genre with this artist'} <strong>{data.leadingArtistGenre.genre}</strong></span>
                </div>}
              </div>
              <div className="yr-artist-profile">
                <Artwork name={leadingArtist.name} path={leadingArtist.cover} size={369} />
                {data.artists.length > 1 && <ul aria-label={ru ? 'Другие любимые исполнители' : 'Other top artists'}>
                  {data.artists.slice(1, 4).map((artist, index) => <li key={index}><span>{artist.name}</span><b>{count(artist.plays)}×</b></li>)}
                </ul>}
              </div>
            </> : <div className="yr-status"><h1>{chapterLabel}</h1><p>{ru ? 'Данные об исполнителях недоступны.' : 'Artist details are unavailable.'}</p></div>}
          </div>}

          {chapter === 3 && <div className="yr-activity">
            <div className="yr-calendar-head">
              <div><span className="yr-label">{chapterLabel}</span><h1 className="yr-headline" aria-live="polite">{monthName(chosen, 'long')}</h1></div>
              <div className="yr-month-readout">
                <b>{time(data.months[chosen].seconds)}</b>
                <span>{count(data.months[chosen].plays)} · {ru ? 'прослушивания' : 'plays'}</span>
              </div>
            </div>
            <div className="yr-chart" role="group" aria-label={ru ? 'Время прослушивания по месяцам' : 'Listening time by month'} style={{ '--chart-max': Math.max(1, data.months[peak].seconds) } as CSSProperties}>
              {data.months.map((point, index) => <button key={index} type="button" aria-pressed={chosen === index}
                aria-label={`${monthName(index, 'long')}, ${time(point.seconds)}`} onClick={() => setMonth(index)}
                onPointerEnter={event => { if (event.pointerType === 'mouse') setMonth(index) }}
                style={{ '--chart-value': point.seconds } as CSSProperties}>
                <span aria-hidden="true" className="yr-chart-track"><i /></span>
                <span aria-hidden="true">{monthName(index, 'short').replace(/\.$/, '')}</span>
              </button>)}
            </div>
            <p>{ru ? 'Больше всего музыки было в этом месяце' : 'The most music played this month'} <ArrowDownRight size={15} /> <strong>{monthName(peak, 'long')}</strong></p>
          </div>}

          {chapter === 4 && <div className="yr-finale">
            <div className="yr-final-head">
              <span className="yr-label">{chapterLabel}</span>
              <h1 className="yr-headline" aria-live="polite">{ru ? `Твой ${year}` : `Your ${year}`}</h1>
              <p>{genre?.genre || replay?.title || (ru ? 'Год на повторе' : 'A year on repeat')}</p>
            </div>
            <dl className="yr-metrics">
              <div><dt>{ru ? 'Время с музыкой' : 'Time with music'}</dt><dd>{time(data.seconds)}</dd></div>
              <div><dt>{ru ? 'Прослушивания' : 'Plays'}</dt><dd>{count(data.plays)}</dd></div>
              <div><dt>{ru ? 'Разных треков' : 'Different tracks'}</dt><dd>{count(data.uniqueTracks)}</dd></div>
              <div><dt>{ru ? 'Исполнители' : 'Artists'}</dt><dd>{count(data.uniqueArtists)}</dd></div>
              {!!data.coverPlays && <div className="yr-cover-count"><dt title={ru ? 'У этих треков есть пометка о кавере в названии' : 'These tracks are marked as covers in their titles'}>{ru ? 'Прослушивания каверов' : 'Cover plays'}</dt><dd>{count(data.coverPlays)}</dd></div>}
            </dl>
            <CoverCorner tracks={data.tracks} lang={lang} />
          </div>}
        </div>
        <footer className="yr-footer">
          <button type="button" className="yr-icon" aria-label={ru ? 'Назад' : 'Back'} disabled={chapter === 0} onClick={() => goTo(chapter - 1)}><ArrowLeft size={17} /></button>
          <nav className="yr-chapters" aria-label={ru ? 'Экраны итогов' : 'Recap chapters'}>
            {chapters.map((names, index) => <button key={index} type="button" aria-current={index === chapter ? 'step' : undefined}
              aria-label={names[langIndex]} title={names[langIndex]} onClick={() => goTo(index)} />)}
          </nav>
          {chapter === chapters.length - 1
            ? <button type="button" className="yr-primary" onClick={onDismiss}>{ru ? 'Готово' : 'Done'}</button>
            : <button type="button" className="yr-primary" onClick={() => goTo(chapter + 1)}>{ru ? 'Дальше' : 'Next'}<ArrowRight size={16} /></button>}
        </footer>
      </>}
    </section>
  )
}
