import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../../api/client'
import { useAsync } from '../../hooks/useAsync'
import { resolveLang } from '../../i18n'
import { useSettings } from '../../state/settings'
import { localTrackToUnified } from '../../providers/localProvider'
import YearRecapExperience, { type RecapStoryData, type RecapTrack } from './YearRecapExperience'
import { RecapLoading } from './RecapOpening'
import { collectRecapOriginals } from './recapOriginals'
import { createRecapMusic } from './recapMusic'
import type { ListeningPeriodTopTrack, Track, YearRecapMoment } from '../../types/models'

interface Props {
  recapYear: number
  onDismiss: () => void
}
const RECAP_CLOSE_MS = 540

function recapTrack(track: Track, plays = 0): RecapTrack {
  return { title: track.title, artist: track.artistName, cover: track.coverPath, genre: track.genre, plays,
    audio: localTrackToUnified(track) }
}

const rankedTrack = ({ track, playCount, listenedSec }: ListeningPeriodTopTrack) => ({ ...recapTrack(track, playCount), listenedSec })
const recapMoment = (moment: YearRecapMoment) => ({ ...moment, track: recapTrack(moment.track) })

async function loadRecap(recapYear: number) {
  const stats = await api.getYearRecap(Array.from({ length: 13 }, (_, index) => new Date(recapYear, index, 1).getTime() / 1000))
  const covers = stats.coverTracks?.map(entry => entry.track) ?? (stats.topCoverTrack ? [stats.topCoverTrack] : [])
  const originals = await collectRecapOriginals(covers)
  return { stats, originals }
}

export default function YearRecapDialog({ recapYear, onDismiss }: Props) {
  const { settings } = useSettings()
  const lang = resolveLang(settings.lang)
  const dialog = useRef<HTMLDialogElement>(null)
  const closeTimer = useRef<number | undefined>(undefined)
  const [opening, setOpening] = useState(true)
  const [closing, setClosing] = useState(false)
  const [musicEnabled, setMusicEnabled] = useState(true)
  const [music] = useState(createRecapMusic)
  const reportJob = useRef<ReturnType<typeof loadRecap> | null>(null)
  const report = useAsync(
    () => reportJob.current ??= loadRecap(recapYear),
    [recapYear],
  )
  const loading = opening || report.loading
  useEffect(() => {
    const element = dialog.current
    if (!element) return
    element.showModal()
    music.setEnabled(true)
    const timer = window.setTimeout(() => setOpening(false), 720)
    return () => {
      window.clearTimeout(timer)
      window.clearTimeout(closeTimer.current)
      music.setEnabled(false)
      element.close()
    }
  }, [music])
  useEffect(() => {
    if (!loading) dialog.current?.querySelector<HTMLButtonElement>('.yr-welcome-start, .yr-close')?.focus({ preventScroll: true })
  }, [loading])

  const data = useMemo<RecapStoryData | null>(() => {
    if (!report.data) return null
    const { stats, originals } = report.data
    return {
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
      coverTracks: stats.coverTracks?.map(entry => ({ ...rankedTrack(entry), original: originals.get(entry.track.id) }))
        ?? (stats.topCoverTrack ? [{ ...recapTrack(stats.topCoverTrack), original: originals.get(stats.topCoverTrack.id) }] : []),
      artistTracks: stats.topArtistTracks?.map(rankedTrack),
      genreTrack: stats.genreTrack && rankedTrack(stats.genreTrack),
      genreTracks: stats.genreTracks?.map(rankedTrack),
      monthTracks: stats.monthTracks?.map(entry => entry && rankedTrack(entry)),
    }
  }, [report.data])
  const changeMusic = (enabled: boolean) => {
    music.setEnabled(enabled)
    setMusicEnabled(enabled)
  }
  const dismiss = () => {
    if (closeTimer.current !== undefined) return
    music.stop()
    setClosing(true)
    closeTimer.current = window.setTimeout(onDismiss, RECAP_CLOSE_MS)
  }

  return <dialog ref={dialog} className={`yr-dialog${loading ? ' yr-loading-overlay' : ''}`} aria-label={lang === 'ru' ? 'Итоги года' : 'Year in review'}
    data-closing={closing}
    onCancel={event => { event.preventDefault(); dismiss() }}
    onClick={event => { if (event.target === event.currentTarget) dismiss() }}
    onKeyDown={event => { if (event.key !== 'Escape') event.stopPropagation() }}>
    {loading
      ? <RecapLoading ru={lang === 'ru'} />
      : <YearRecapExperience year={recapYear} lang={lang} data={data} error={Boolean(report.error)} closing={closing}
        onRetry={() => { reportJob.current = null; report.reload() }}
        onDismiss={dismiss} musicEnabled={musicEnabled} onMusicChange={changeMusic}
        onPlayTrack={music.play} onStopTrack={music.stop} onPlayOriginal={music.playOriginal} />}
  </dialog>
}
