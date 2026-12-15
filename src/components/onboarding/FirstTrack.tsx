import { useEffect, useState } from 'react'
import { Cloud, FolderPlus, LoaderCircle, Music2, Pause, Play, Search } from 'lucide-react'
import { api } from '../../api/client'
import { useFolders } from '../../hooks/useFolders'
import { useLibraryVersion } from '../../hooks/useLibraryVersion'
import { useT } from '../../i18n'
import { playerController } from '../../player/controller'
import { usePlayerField } from '../../player'
import { canPlaySoundCloudTrack } from '../../soundcloud/playability'
import { scTrackToUnified, trackToUnified } from '../../utils/unified'
import type { UnifiedTrack } from '../../types/models'
import Cover from '../common/Cover'
import { Segmented } from '../settings/SettingsControls'
import FlowSwitch from '../settings/FlowSwitch'

export default function FirstTrack({ onPlay }: { onPlay: (track: UnifiedTrack) => void }) {
  const t = useT()
  const folders = useFolders()
  const version = useLibraryVersion()
  const [source, setSource] = useState<'library' | 'soundcloud'>('library')
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [tracks, setTracks] = useState<UnifiedTrack[]>([])
  const [refresh, setRefresh] = useState(0)
  const current = usePlayerField('currentTrack')
  const playing = usePlayerField('isPlaying')
  const preparing = usePlayerField('preparing')
  const online = source === 'soundcloud'
  const search = query.trim()
  const waiting = online && search.length < 2

  useEffect(() => {
    setError(false)
    setTracks([])
    setLoading(!waiting)
    if (waiting) return
    let cancelled = false
    const handle = window.setTimeout(() => {
      const request = online
        ? api.scSearchTracks(search, 12, 0).then(rows => rows.filter(canPlaySoundCloudTrack).slice(0, 6).map(scTrackToUnified))
        : api.listTracks(search, 6, 0).then(rows => rows.map(trackToUnified))
      void request.then(rows => { if (!cancelled) setTracks(rows) })
        .catch(() => { if (!cancelled) setError(true) })
        .finally(() => { if (!cancelled) setLoading(false) })
    }, search ? 280 : 0)
    return () => { cancelled = true; window.clearTimeout(handle) }
  }, [online, search, waiting, version, refresh])

  return <>
    <h1 id="welcome-title">{t('Play your first track')}</h1>
    <div className="welcome-source">
      <Segmented label={t('Music source')} value={source} options={[
        { value: 'library', label: t('Library') }, { value: 'soundcloud', label: 'SoundCloud' },
      ]} onChange={setSource} />
      {!online && <button className="btn btn-ghost" disabled={folders.busy} onClick={async () => {
        await folders.addFolder()
        setQuery('')
        setRefresh(n => n + 1)
      }}><FolderPlus size={15} />{t('Add folder')}</button>}
    </div>
    <label className="welcome-find">
      <Search size={16} />
      <input type="search" className="text-input" value={query} spellCheck={false}
        maxLength={160} placeholder={t(online ? 'Find music on SoundCloud' : 'Search tracks')}
        aria-label={t('Search tracks')} onChange={event => setQuery(event.target.value)} />
    </label>
    <div className="welcome-songs" aria-busy={loading}>
      {folders.error && !online && <p role="alert">{folders.error}</p>}
      {error ? <button className="btn" onClick={() => setRefresh(n => n + 1)}>{t('Could not load tracks. Try again')}</button>
        : loading || folders.busy ? <p role="status"><LoaderCircle size={18} className="welcome-spin" />{t('Loading…')}</p>
        : !tracks.length ? <p>{waiting ? <Cloud size={24} /> : <Music2 size={24} />}
          {t(waiting ? 'Enter a song or artist to search SoundCloud.' : online || search ? 'No tracks found'
            : 'Add a music folder or find your first track on SoundCloud.')}</p> : null}
      {tracks.map(track => {
        const active = current?.sourceId === track.sourceId && current.source === track.source
        const Icon = active && preparing ? LoaderCircle : active && playing ? Pause : Play
        return <button key={track.source + track.sourceId} className="welcome-song"
          aria-pressed={active && playing} disabled={active && preparing}
          aria-label={t(active && playing ? 'Pause' : 'Play') + ' · ' + track.title}
          onClick={() => {
            if (active) void playerController.toggle()
            else playerController.playTracks([track])
            onPlay(track)
          }}>
          <Cover size={36} path={track.coverPath} label={track.title} thumbnailOnly />
          <span><strong>{track.title}</strong><small>{track.artists.join(', ') || t('Unknown artist')}</small></span>
          <Icon className={active && preparing ? 'welcome-spin' : ''} size={16} />
        </button>
      })}
    </div>
    <FlowSwitch />
  </>
}
