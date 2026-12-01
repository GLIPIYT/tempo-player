import { useEffect, useRef } from 'react'
import { api } from '../../api/client'
import { useAsync } from '../../hooks/useAsync'
import { resolveLang } from '../../i18n'
import { useSettings } from '../../state/settings'
import YearRecapExperience, { type RecapLanguage, type RecapStoryData } from './YearRecapExperience'

interface Props {
  mode: 'invite' | 'story'
  recapYear: number
  onDismiss: () => void
  onAccept: () => void
}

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
  const data: RecapStoryData | null = stats ? {
    seconds: stats.totalListenedSec,
    plays: stats.plays,
    uniqueTracks: stats.uniqueTracks,
    uniqueArtists: stats.uniqueArtists,
    months: stats.months.map(month => ({ seconds: month.listenedSec, plays: month.plays })),
    tracks: stats.topTracks.map(({ track, playCount }) => ({
      title: track.title, artist: track.artistName, cover: track.coverPath, plays: playCount,
    })),
    artists: stats.topArtists.map(({ artist, playCount }) => ({
      name: artist.name, cover: artist.imagePath ?? null, plays: playCount,
    })),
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
