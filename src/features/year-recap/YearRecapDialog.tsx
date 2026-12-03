import { useEffect, useRef } from 'react'
import { api } from '../../api/client'
import { useAsync } from '../../hooks/useAsync'
import { resolveLang } from '../../i18n'
import { useSettings } from '../../state/settings'
import YearRecapExperience, { type RecapStoryData, type RecapTrack } from './YearRecapExperience'
import type { RecapLanguage } from './genreScenes'
import type { ListeningPeriodTopTrack, Track } from '../../types/models'

interface Props {
  mode: 'invite' | 'story'
  recapYear: number
  onDismiss: () => void
  onAccept: () => void
}

function recapTrack(track: Track, plays = 0): RecapTrack {
  return { title: track.title, artist: track.artistName, cover: track.coverPath, genre: track.genre, plays }
}

const rankedTrack = ({ track, playCount }: ListeningPeriodTopTrack) => recapTrack(track, playCount)

function Story({ year, lang, until, onDismiss, onAccept }: {
  year: number
  lang: RecapLanguage
  until: Date
  onDismiss: () => void
  onAccept: () => void
}) {
  const report = useAsync(
    () => api.getYearRecap(Array.from({ length: 13 }, (_, index) => new Date(year, index, 1).getTime() / 1000)),
    [year],
  )
  const stats = report.data
  const tracks = stats ? [stats.replayTrack, ...stats.topTracks] : []
  const data: RecapStoryData | null = stats ? {
    seconds: stats.totalListenedSec,
    plays: stats.plays,
    uniqueTracks: stats.uniqueTracks,
    uniqueArtists: stats.uniqueArtists,
    months: stats.months.map(month => ({ seconds: month.listenedSec, plays: month.plays })),
    tracks: stats.topTracks.map(rankedTrack),
    artists: stats.topArtists.map(({ artist, playCount }) => ({
      name: artist.name, cover: artist.imagePath ?? null, plays: playCount,
    })),
    genres: stats.topGenres ?? [],
    replayTrack: stats.replayTrack ? rankedTrack(stats.replayTrack) : null,
    coverPlays: stats.coverPlays,
    leadingArtistGenre: stats.leadingArtistGenre,
    firstPlay: stats.firstPlay && { ...stats.firstPlay, track: recapTrack(stats.firstPlay.track) },
    returnPlay: stats.returnPlay && { ...stats.returnPlay, track: recapTrack(stats.returnPlay.track) },
    topCoverTrack: stats.topCoverTrack && recapTrack(stats.topCoverTrack),
    trackActivity: stats.topTrackMonths?.flatMap(series => {
      const ranked = tracks.find(entry => entry?.track.id === series.trackId)
      return ranked ? [{ title: ranked.track.title, plays: series.plays }] : []
    }),
  } : null
  return <YearRecapExperience mode="story" year={year} lang={lang} data={data} until={until}
    loading={report.loading} error={Boolean(report.error)} onRetry={report.reload} onDismiss={onDismiss} onAccept={onAccept} />
}

export default function YearRecapDialog({ mode, recapYear, onDismiss, onAccept }: Props) {
  const { settings } = useSettings()
  const lang = resolveLang(settings.lang)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const element = dialog.current
    if (!element) return
    element.showModal()
    return () => element.close()
  }, [])
  useEffect(() => { dialog.current?.querySelector<HTMLButtonElement>('.yr-close')?.focus() }, [mode])
  const until = new Date(recapYear + 1, 0, 14)

  return <dialog ref={dialog} className="yr-dialog" aria-label={lang === 'ru' ? 'Итоги года' : 'Year in review'}
    onCancel={event => { event.preventDefault(); onDismiss() }}
    onClick={event => { if (event.target === event.currentTarget) onDismiss() }}
    onKeyDown={event => { if (event.key !== 'Escape') event.stopPropagation() }}>
    {mode === 'story'
      ? <Story key={recapYear} year={recapYear} lang={lang} until={until} onDismiss={onDismiss} onAccept={onAccept} />
      : <YearRecapExperience mode="invite" year={recapYear} lang={lang} until={until} onDismiss={onDismiss} onAccept={onAccept} />}
  </dialog>
}
