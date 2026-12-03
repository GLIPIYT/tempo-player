import { useEffect, useRef, useState } from 'react'
import { api } from '../../api/client'
import { useAsync } from '../../hooks/useAsync'
import { resolveLang } from '../../i18n'
import { useSettings } from '../../state/settings'
import { useNav } from '../../state/nav'
import { searchStore } from '../../utils/searchStore'
import YearRecapExperience, { type RecapStoryData, type RecapTrack } from './YearRecapExperience'
import { RecapLoading } from './RecapOpening'
import type { ListeningPeriodTopTrack, Track, YearRecapMoment } from '../../types/models'

interface Props {
  recapYear: number
  onDismiss: () => void
}

function recapTrack(track: Track, plays = 0): RecapTrack {
  return { title: track.title, artist: track.artistName, cover: track.coverPath, genre: track.genre, plays }
}

const rankedTrack = ({ track, playCount, listenedSec }: ListeningPeriodTopTrack) => ({ ...recapTrack(track, playCount), listenedSec })
const recapMoment = (moment: YearRecapMoment) => ({ ...moment, track: recapTrack(moment.track) })

export default function YearRecapDialog({ recapYear, onDismiss }: Props) {
  const { settings } = useSettings()
  const { navigate } = useNav()
  const lang = resolveLang(settings.lang)
  const dialog = useRef<HTMLDialogElement>(null)
  const [opening, setOpening] = useState(true)
  const report = useAsync(
    () => api.getYearRecap(Array.from({ length: 13 }, (_, index) => new Date(recapYear, index, 1).getTime() / 1000)),
    [recapYear],
  )
  const loading = opening || report.loading
  useEffect(() => {
    const element = dialog.current
    if (!element) return
    element.showModal()
    const timer = window.setTimeout(() => setOpening(false), 720)
    return () => { window.clearTimeout(timer); element.close() }
  }, [])
  useEffect(() => {
    if (!loading) dialog.current?.querySelector<HTMLButtonElement>('.yr-welcome-start, .yr-close')?.focus({ preventScroll: true })
  }, [loading])

  const stats = report.data
  const data: RecapStoryData | null = stats ? {
    seconds: stats.totalListenedSec,
    plays: stats.plays,
    uniqueTracks: stats.uniqueTracks,
    uniqueArtists: stats.uniqueArtists,
    months: stats.months.map(month => ({ seconds: month.listenedSec })),
    tracks: stats.topTracks.map(rankedTrack),
    artists: stats.topArtists.map(({ artist, playCount }) => ({
      name: artist.name, cover: artist.imagePath ?? null, plays: playCount,
    })),
    genres: stats.topGenres ?? [],
    replayTrack: stats.replayTrack ? rankedTrack(stats.replayTrack) : null,
    coverPlays: stats.coverPlays,
    leadingArtistGenre: stats.leadingArtistGenre,
    firstPlay: stats.firstPlay && recapMoment(stats.firstPlay),
    returns: stats.returnPlays?.map(recapMoment) ?? (stats.returnPlay ? [recapMoment(stats.returnPlay)] : []),
    coverTracks: stats.coverTracks?.map(rankedTrack) ?? (stats.topCoverTrack ? [recapTrack(stats.topCoverTrack)] : []),
    artistTracks: stats.topArtistTracks?.map(rankedTrack),
  } : null
  const searchSoundCloud = (query: string) => {
    searchStore.set(query)
    navigate({ name: 'search', source: 'soundcloud' })
    onDismiss()
  }

  return <dialog ref={dialog} className={`yr-dialog${loading ? ' yr-loading-overlay' : ''}`} aria-label={lang === 'ru' ? 'Итоги года' : 'Year in review'}
    onCancel={event => { event.preventDefault(); onDismiss() }}
    onClick={event => { if (event.target === event.currentTarget) onDismiss() }}
    onKeyDown={event => { if (event.key !== 'Escape') event.stopPropagation() }}>
    {loading
      ? <RecapLoading ru={lang === 'ru'} />
      : <YearRecapExperience year={recapYear} lang={lang} data={data} error={Boolean(report.error)}
        onRetry={report.reload} onDismiss={onDismiss} onSearch={searchSoundCloud} />}
  </dialog>
}
