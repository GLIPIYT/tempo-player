import { useState, type CSSProperties, type KeyboardEvent } from 'react'
import { ArrowLeft, ArrowRight, AudioLines, Headphones, Repeat2, Snowflake, X } from 'lucide-react'
import Snowfall from '../../components/layout/Snowfall'
import { findGenreScene, normalizeSceneGenre, openScene, strongestGenre, type RecapGenre, type RecapLanguage } from './genreScenes'
import { GenreMix, MonthTimeline } from './RecapCharts'
import { Artwork, CoverCorner, GenreRecord } from './RecapArtwork'
import { CoverPlays, FirstPlay, ReturnPlay, type RecapMoment } from './RecapMoments'
import './yearRecap.css'
import './recapScenes.css'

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
  firstPlay?: RecapMoment | null
  returnPlay?: RecapMoment | null
  topCoverTrack?: RecapTrack | null
  trackActivity?: { title: string; plays: number[] }[]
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

const chapterNames = {
  genre: ['Жанр года', 'Genre of the year'],
  replay: ['На повторе', 'On repeat'],
  artist: ['Исполнитель года', 'Artist of the year'],
  timeline: ['Как звучал год', 'How the year sounded'],
  first: ['Первый трек года', 'First track of the year'],
  return: ['Возвращение года', 'Comeback of the year'],
  covers: ['Каверы', 'Covers'],
  finale: ['Твой год в музыке', 'Your year in music'],
} as const
type Chapter = keyof typeof chapterNames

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
  const ru = lang === 'ru'
  const langIndex = ru ? 0 : 1
  const locale = ru ? 'ru-RU' : 'en'
  const story = mode === 'story'
  const ready = story && data && data.plays > 0
  const chapters: Chapter[] = ['genre', 'replay', 'artist', 'timeline']
  if (data?.firstPlay) chapters.push('first')
  if (data?.returnPlay) chapters.push('return')
  if (data?.coverPlays) chapters.push('covers')
  chapters.push('finale')
  const current = chapters[chapter]
  const genre = ready ? strongestGenre(data.genres) : null
  const scene = genre ? findGenreScene(genre.genre) : openScene
  const [paper, ink, accent] = scene.palette
  const sceneTracks = data?.tracks.filter(track => track.genre &&
    (normalizeSceneGenre(track.genre) === normalizeSceneGenre(genre?.genre ?? '') ||
      (scene !== openScene && findGenreScene(track.genre) === scene))) ?? []
  const replay = data?.replayTrack ?? data?.tracks[0]
  const replayAlternatives = (data?.tracks ?? [])
    .filter(track => track.title !== replay?.title || track.artist !== replay?.artist)
    .sort((a, b) => b.plays - a.plays)
    .slice(0, 3)
  const leadingArtist = data?.artists[0]
  const count = (value: number) => value.toLocaleString(locale)
  const time = (seconds: number) => {
    if (seconds >= 3600) return `${(seconds / 3600).toLocaleString(locale, { maximumFractionDigits: 1 })} ${ru ? 'ч' : 'h'}`
    if (seconds >= 60) return `${count(Math.floor(seconds / 60))} ${ru ? 'мин' : 'min'}`
    return `${count(Math.floor(seconds))} ${ru ? 'с' : 's'}`
  }
  const label = ru ? 'Итоги года' : 'Year in review'
  const chapterLabel = current === 'genre' && !genre ? chapterNames.finale[langIndex] : chapterNames[current][langIndex]
  const genreName = genre?.genre ?? ''
  const goTo = (index: number) => setChapter(Math.max(0, Math.min(chapters.length - 1, index)))
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!ready || event.altKey || event.ctrlKey || event.metaKey || (event.target as HTMLElement).closest('.yr-chart, select')) return
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    event.stopPropagation()
    goTo(chapter + (event.key === 'ArrowRight' ? 1 : -1))
  }

  return (
    <section className={`yr-panel ${!story ? 'yr-invite-panel' : `yr-page-${current}`}`} data-scene={scene.id}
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
          {current === 'genre' && <div className={`yr-genre yr-genre-${scene.art}`}>
            <div className="yr-genre-copy">
              <span className="yr-label"><AudioLines size={18} />{chapterLabel}</span>
              <h1 className="yr-headline" aria-live="polite">{genre ? genreName : ru ? 'Год на повторе' : 'A year on repeat'}</h1>
              <p>{scene.line[langIndex]}</p>
              <div className="yr-genre-total">
                <strong>{time(genre?.listenedSec ?? data.seconds)}</strong>
                <span>{genre ? (ru ? 'с музыкой этого жанра' : 'listening to this genre') : (ru ? 'с музыкой за год' : 'listening this year')}</span>
              </div>
            </div>
            <GenreRecord style={scene.art} track={sceneTracks.find(track => track.cover)} />
            {genre && <GenreMix genres={data.genres} primary={genre} lang={lang} />}
            <CoverCorner tracks={data.tracks} lang={lang} />
          </div>}

          {current === 'replay' && <div className="yr-replay">
            {replay ? <>
              <div className="yr-replay-stage">
                {replay.cover && <div className="yr-replay-wash" aria-hidden="true"><Artwork name={replay.title} path={replay.cover} size={194} /></div>}
                <div className="yr-replay-sleeve"><div className="yr-replay-disc" aria-hidden="true" />
                  <Artwork name={replay.title} path={replay.cover} size={328} />
                </div>
                <div className="yr-replay-copy">
                  <span className="yr-label"><Repeat2 size={17} />{chapterLabel}</span>
                  <h1 className="yr-headline" aria-live="polite" title={replay.title}>{replay.title}</h1>
                  {replay.artist && <p className="yr-performer">{replay.artist}</p>}
                  <div className="yr-replay-count"><b>{count(replay.plays)}<i>×</i></b><span>{ru ? 'прослушиваний за год' : 'plays this year'}</span></div>
                </div>
                <CoverCorner tracks={[replay, ...replayAlternatives]} lang={lang} corner="top-left" />
              </div>
              {replayAlternatives.length > 0 && <div className="yr-replay-other">
                <span>{ru ? 'Ещё на повторе' : 'Also on repeat'}</span>
                <ul className="yr-track-others">
                  {replayAlternatives.map((track, index) => <li key={index}
                    style={{ '--track-share': `${Math.min(1, track.plays / Math.max(1, replay.plays)) * 100}%`, '--track-order': index } as CSSProperties}>
                    <Artwork name={track.title} path={track.cover} size={34} />
                    <span><strong title={track.title}>{track.title}</strong><i aria-hidden="true" /></span>
                    <b>{count(track.plays)}×</b>
                  </li>)}
                </ul>
              </div>}
            </> : <div className="yr-status"><h1>{chapterLabel}</h1><p>{ru ? 'Данные о треках недоступны.' : 'Track details are unavailable.'}</p></div>}
          </div>}

          {current === 'artist' && <div className="yr-artist">
            {leadingArtist ? <>
              {leadingArtist.cover && <div className="yr-artist-portrait" aria-hidden="true">
                <Artwork name={leadingArtist.name} path={leadingArtist.cover} size={488} />
              </div>}
              <div className="yr-artist-copy">
                <span className="yr-label"><Headphones size={17} />{chapterLabel}</span>
                <h1 className="yr-headline" aria-live="polite">{leadingArtist.name}</h1>
              </div>
              <div className="yr-artist-tally"><b>{count(leadingArtist.plays)}</b>{ru ? 'прослушиваний' : 'plays'}</div>
              {data.leadingArtistGenre && <div className="yr-artist-genre">
                <AudioLines size={17} />
                <span>{ru ? 'Главный жанр с этим артистом' : 'Your main genre with this artist'} <strong>{data.leadingArtistGenre.genre}</strong></span>
              </div>}
              {data.artists.length > 1 && <ul className="yr-artist-credits" aria-label={ru ? 'Другие любимые исполнители' : 'Other top artists'}>
                {data.artists.slice(1, 4).map((artist, index) => <li key={index}>
                  <Artwork name={artist.name} path={artist.cover} size={37} />
                  <span><strong>{artist.name}</strong><small>{count(artist.plays)}×</small></span>
                </li>)}
              </ul>}
            </> : <div className="yr-status"><h1>{chapterLabel}</h1><p>{ru ? 'Данные об исполнителях недоступны.' : 'Artist details are unavailable.'}</p></div>}
          </div>}

          {current === 'timeline' && <MonthTimeline months={data.months} trackActivity={data.trackActivity} year={year} lang={lang} formatTime={time} />}
          {current === 'first' && data.firstPlay && <FirstPlay moment={data.firstPlay} tracks={data.tracks} lang={lang} />}
          {current === 'return' && data.returnPlay && <ReturnPlay moment={data.returnPlay} lang={lang} />}
          {current === 'covers' && data.coverPlays && <CoverPlays plays={data.coverPlays} track={data.topCoverTrack ?? null} tracks={data.tracks} lang={lang} />}

          {current === 'finale' && <div className="yr-finale">
            <div className="yr-finale-ripples" aria-hidden="true" />
            <div className="yr-final-head">
              <h1 className="yr-headline" aria-live="polite">{ru ? `Твой ${year}` : `Your ${year}`}</h1>
              {genre && <p>{genre.genre}{leadingArtist && <> · {leadingArtist.name}</>}</p>}
            </div>
            <div className="yr-finale-time"><strong>{time(data.seconds)}</strong><span>{ru ? 'с музыкой за год' : 'listening this year'}</span></div>
            <dl className="yr-metrics">
              <div><dt>{ru ? 'Прослушивания' : 'Plays'}</dt><dd>{count(data.plays)}</dd></div>
              <div><dt>{ru ? 'Разных треков' : 'Different tracks'}</dt><dd>{count(data.uniqueTracks)}</dd></div>
              <div><dt>{ru ? 'Исполнители' : 'Artists'}</dt><dd>{count(data.uniqueArtists)}</dd></div>
            </dl>
            <CoverCorner tracks={data.tracks} lang={lang} corner="bottom-left" large />
          </div>}
        </div>
        <footer className="yr-footer">
          <button type="button" className="yr-icon" aria-label={ru ? 'Назад' : 'Back'} disabled={chapter === 0} onClick={() => goTo(chapter - 1)}><ArrowLeft size={17} /></button>
          <nav className="yr-chapters" aria-label={ru ? 'Экраны итогов' : 'Recap chapters'}>
            {chapters.map((step, index) => <button key={step} type="button" aria-current={index === chapter ? 'step' : undefined}
              aria-label={chapterNames[step][langIndex]} title={chapterNames[step][langIndex]} onClick={() => goTo(index)} />)}
          </nav>
          {chapter === chapters.length - 1
            ? <button type="button" className="yr-primary" onClick={onDismiss}>{ru ? 'Готово' : 'Done'}</button>
            : <button type="button" className="yr-primary" onClick={() => goTo(chapter + 1)}>{ru ? 'Дальше' : 'Next'}<ArrowRight size={16} /></button>}
        </footer>
      </>}
    </section>
  )
}
