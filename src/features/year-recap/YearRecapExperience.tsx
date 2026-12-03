import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { ArrowLeft, ArrowRight, AudioLines, Headphones, Repeat2, Snowflake, X } from 'lucide-react'
import type { UnifiedTrack } from '../../types/models'
import { findGenreScene, normalizeSceneGenre, openScene, strongestGenre, type RecapGenre, type RecapLanguage } from './genreScenes'
import { GenreMix, MonthTimeline } from './RecapCharts'
import { Artwork, CoverCorner, GenreRecord } from './RecapArtwork'
import { FirstPlay, MoreReturns, ReturnPlay, type RecapMoment } from './RecapMoments'
import RecapCovers from './RecapCovers'
import { ArtistTracks, RecapArtists } from './RecapArtists'
import { RecapWelcome } from './RecapOpening'
import { planRecapSoundtrack, type RecapChapter } from './recapSoundtrack'
import './yearRecap.css'
import './recapScenes.css'

export interface RecapTrack {
  title: string
  artist: string | null
  cover: string | null
  genre?: string | null
  plays: number
  listenedSec?: number
  audio?: UnifiedTrack
  original?: UnifiedTrack
}

export interface RecapStoryData {
  seconds: number
  plays: number
  uniqueTracks: number
  uniqueArtists: number
  months: { seconds: number }[]
  tracks: RecapTrack[]
  artists: { name: string; cover: string | null; plays: number }[]
  genres: RecapGenre[]
  replayTrack?: RecapTrack | null
  coverPlays?: number
  leadingArtistGenre?: RecapGenre | null
  firstPlay?: RecapMoment | null
  returns?: RecapMoment[]
  coverTracks?: RecapTrack[]
  artistTracks?: RecapTrack[]
  genreTrack?: RecapTrack | null
  genreTracks?: RecapTrack[]
  monthTracks?: (RecapTrack | null)[]
}

type Props = {
  year: number
  lang: RecapLanguage
  data?: RecapStoryData | null
  error?: boolean
  closing?: boolean
  onRetry?: () => void
  onDismiss: () => void
  musicEnabled: boolean
  onMusicChange: (enabled: boolean) => void
  onPlayTrack?: (track: UnifiedTrack | undefined) => void
  onStopTrack?: () => void
  onPlayOriginal?: (track: UnifiedTrack) => void
}

const chapterNames = {
  genre: ['Жанр года', 'Genre of the year'],
  replay: ['На повторе', 'On repeat'],
  artist: ['Исполнитель года', 'Artist of the year'],
  'artist-tracks': ['Любимые треки артиста', 'Your favorite tracks by this artist'],
  timeline: ['Как звучал год', 'How the year sounded'],
  first: ['Первый трек года', 'First track of the year'],
  return: ['Возвращение года', 'Comeback of the year'],
  'more-returns': ['Другие возвращения', 'More comebacks'],
  covers: ['Каверы', 'Covers'],
  finale: ['Твой год в музыке', 'Your year in music'],
} as const
const CHAPTER_EXIT_MS = 310

export default function YearRecapExperience({
  year, lang, data, error, closing = false, onRetry, onDismiss, musicEnabled, onMusicChange, onPlayTrack, onStopTrack, onPlayOriginal,
}: Props) {
  const [started, setStarted] = useState(false)
  const [chapter, setChapter] = useState(0)
  const [leaving, setLeaving] = useState(false)
  const [direction, setDirection] = useState<'forward' | 'back'>('forward')
  const chapterTimer = useRef<number | undefined>(undefined)
  const panel = useRef<HTMLElement>(null)
  const forward = useRef<HTMLButtonElement>(null)
  useEffect(() => () => window.clearTimeout(chapterTimer.current), [])
  useEffect(() => { if (started) forward.current?.focus({ preventScroll: true }) }, [started])
  useEffect(() => { if (panel.current) panel.current.inert = closing }, [closing])
  const ru = lang === 'ru'
  const langIndex = ru ? 0 : 1
  const locale = ru ? 'ru-RU' : 'en'
  const ready = data && data.plays > 0
  const welcome = ready && !started
  const returns = data?.returns ?? []
  const chapters: RecapChapter[] = ['genre', 'replay', 'artist']
  if (data?.artists[0] && data.artistTracks?.length) chapters.push('artist-tracks')
  chapters.push('timeline')
  if (data?.firstPlay) chapters.push('first')
  if (returns.length) chapters.push('return')
  if (returns.length > 1) chapters.push('more-returns')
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
  const soundtrack = useMemo(() => data && planRecapSoundtrack(data), [data])
  const chapterAudio = soundtrack?.[current]
  useEffect(() => {
    if (started && ready && musicEnabled && !closing) onPlayTrack?.(chapterAudio)
  }, [started, ready, musicEnabled, closing, current, chapterAudio, onPlayTrack])
  const playSelection = (track: RecapTrack) => onPlayTrack?.(track.audio)
  const count = (value: number) => value.toLocaleString(locale)
  const time = (seconds: number) => {
    if (seconds >= 3600) return `${(seconds / 3600).toLocaleString(locale, { maximumFractionDigits: 1 })} ${ru ? 'ч' : 'h'}`
    if (seconds >= 60) return `${count(Math.floor(seconds / 60))} ${ru ? 'мин' : 'min'}`
    return `${count(Math.floor(seconds))} ${ru ? 'с' : 's'}`
  }
  const label = ru ? 'Итоги года' : 'Year in review'
  const chapterLabel = current === 'genre' && !genre ? chapterNames.finale[langIndex] : chapterNames[current][langIndex]
  const genreName = genre?.genre ?? ''
  const goTo = (index: number) => {
    const next = Math.max(0, Math.min(chapters.length - 1, index))
    if (closing || next === chapter || chapterTimer.current !== undefined) return
    onStopTrack?.()
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setChapter(next)
      return
    }
    setDirection(next > chapter ? 'forward' : 'back')
    setLeaving(true)
    chapterTimer.current = window.setTimeout(() => {
      setChapter(next)
      setLeaving(false)
      chapterTimer.current = undefined
    }, CHAPTER_EXIT_MS)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (closing || !ready || !started || event.altKey || event.ctrlKey || event.metaKey || (event.target as HTMLElement).closest('.yr-chart')) return
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    event.stopPropagation()
    goTo(chapter + (event.key === 'ArrowRight' ? 1 : -1))
  }

  return (
    <section ref={panel} className={`yr-panel ${welcome || !ready ? 'yr-invite-panel' : `yr-page-${current}`}`} data-scene={scene.id}
      style={{ '--yr-scene-paper': paper, '--yr-scene-ink': ink, '--yr-scene-accent': accent } as CSSProperties}
      aria-label={welcome || !ready ? label : chapterLabel} onKeyDown={onKeyDown}>
      {welcome && <RecapWelcome year={year} ru={ru} tracks={data.tracks} onStart={() => setStarted(true)}
        musicEnabled={musicEnabled} onMusicChange={onMusicChange} />}
      {!welcome && <header className="yr-header">
        <span className="yr-mark"><Snowflake size={16} />{label} {year}</span>
        {ready && <span className="yr-issue-page">{String(chapter + 1).padStart(2, '0')} / {String(chapters.length).padStart(2, '0')}</span>}
        <button type="button" className="yr-icon yr-close" aria-label={ru ? 'Закрыть' : 'Close'} title={ru ? 'Закрыть' : 'Close'} onClick={onDismiss}><X size={19} /></button>
      </header>}

      {!ready ? <div className="yr-status" role={error ? 'alert' : 'status'}>
        <Headphones size={33} />
        <h1>{error ? (ru ? 'Итоги не загрузились' : 'Couldn’t load your recap') : (ru ? 'Пока нет прослушиваний' : 'No listening history yet')}</h1>
        {!error && <p>{ru ? `Tempo пока не записал прослушивания за ${year} год.` : `Tempo hasn’t recorded any listening for ${year} yet.`}</p>}
        {error && <button type="button" className="yr-primary" onClick={onRetry}>{ru ? 'Повторить' : 'Try again'}</button>}
      </div> : started && <>
        <div className="yr-story-frame" data-leaving={leaving} data-direction={direction}
          style={{ '--yr-chapter-exit': `${CHAPTER_EXIT_MS}ms` } as CSSProperties}>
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
              <CoverCorner tracks={data.tracks} />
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
                  <CoverCorner tracks={[replay, ...replayAlternatives]} corner="top-left" />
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

            {current === 'artist' && (leadingArtist
              ? <RecapArtists artist={leadingArtist} others={data.artists.slice(1, 4)} genre={data.leadingArtistGenre} lang={lang} count={count} />
              : <div className="yr-status"><h1>{chapterLabel}</h1><p>{ru ? 'Данные об исполнителях недоступны.' : 'Artist details are unavailable.'}</p></div>)}
            {current === 'artist-tracks' && leadingArtist && data.artistTracks &&
              <ArtistTracks artist={leadingArtist} tracks={data.artistTracks} lang={lang} formatTime={time} />}
            {current === 'timeline' && <MonthTimeline months={data.months} tracks={data.tracks} year={year} lang={lang} formatTime={time}
              onChoose={month => {
                const track = data.monthTracks?.[month]
                if (track) playSelection(track)
              }} />}
            {current === 'first' && data.firstPlay && <FirstPlay moment={data.firstPlay} tracks={data.tracks} lang={lang} />}
            {current === 'return' && <ReturnPlay moment={returns[0]} returns={returns} lang={lang} />}
            {current === 'more-returns' && <MoreReturns moments={returns.slice(1)} lang={lang} onChoose={playSelection}
              initialTrack={musicEnabled ? chapterAudio : undefined} />}
            {current === 'covers' && data.coverPlays && <RecapCovers plays={data.coverPlays} tracks={data.coverTracks ?? []} lang={lang}
              initialTrack={musicEnabled ? chapterAudio : undefined}
              onPlay={track => onPlayTrack?.(track)} onOriginal={track => onPlayOriginal?.(track)} />}

            {current === 'finale' && <div className="yr-finale">
              <div className="yr-finale-ripples" aria-hidden="true" />
              <div className="yr-final-head">
                <h1 className="yr-headline" aria-live="polite">{ru ? `Твой ${year}` : `Your ${year}`}</h1>
                <p>{ru ? 'Пусть в новом году будет больше песен, к которым захочется вернуться.' : 'Here’s to more songs you’ll want to come back to next year.'}</p>
              </div>
              <div className="yr-finale-summary">
                <div className="yr-finale-time"><strong>{time(data.seconds)}</strong><span>{ru ? 'с музыкой за год' : 'listening this year'}</span></div>
                {leadingArtist && <div className="yr-finale-artist">
                  <Artwork name={leadingArtist.name} path={leadingArtist.cover} size={72} />
                  <span><small>{ru ? 'Исполнитель года' : 'Artist of the year'}</small><strong>{leadingArtist.name}</strong></span>
                </div>}
              </div>
              <dl className="yr-metrics">
                <div><dt>{ru ? 'Прослушивания' : 'Plays'}</dt><dd>{count(data.plays)}</dd></div>
                <div><dt>{ru ? 'Разных треков' : 'Different tracks'}</dt><dd>{count(data.uniqueTracks)}</dd></div>
                <div><dt>{ru ? 'Исполнители' : 'Artists'}</dt><dd>{count(data.uniqueArtists)}</dd></div>
              </dl>
              <CoverCorner tracks={data.tracks} corner="bottom-left" large />
            </div>}
          </div>
        </div>
        <footer className="yr-footer">
          <button type="button" className="yr-icon" aria-label={ru ? 'Назад' : 'Back'} disabled={chapter === 0} onClick={() => goTo(chapter - 1)}><ArrowLeft size={17} /></button>
          <nav className="yr-chapters" aria-label={ru ? 'Экраны итогов' : 'Recap chapters'}>
            {chapters.map((step, index) => <button key={step} type="button" aria-current={index === chapter ? 'step' : undefined}
              aria-label={chapterNames[step][langIndex]} title={chapterNames[step][langIndex]} onClick={() => goTo(index)} />)}
          </nav>
          {chapter === chapters.length - 1
            ? <button type="button" className="yr-primary" onClick={onDismiss}>{ru ? 'Готово' : 'Done'}</button>
            : <button type="button" className="yr-primary" ref={forward} onClick={() => goTo(chapter + 1)}>{ru ? 'Дальше' : 'Next'}<ArrowRight size={16} /></button>}
        </footer>
      </>}
    </section>
  )
}
