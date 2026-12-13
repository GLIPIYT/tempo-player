import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Clock3, Headphones, Heart, MoreHorizontal, Pause, Play } from 'lucide-react'
import type { Track, UnifiedTrack } from '../../types/models'
import { useLikes } from '../../hooks/useLikes'
import { resolveLang, useT } from '../../i18n'
import { useSettings } from '../../state/settings'
import { useNav } from '../../state/nav'
import { beginTrackDrag } from '../../dnd/trackDrag'
import { fmtTime } from '../../utils/format'
import Cover from '../common/Cover'
import TrackMenu, { type TrackMenuHandle } from '../common/TrackMenu'
import TrackSourceIcon from '../common/TrackSourceIcon'
import { Icon } from './CatalogControls'

export function isCurrent(song: Track, current: UnifiedTrack | null) {
  return current?.source === song.source && (current.dbId === song.id ||
    current.sourceId === (song.source === 'local' ? String(song.id) : song.externalId))
}

export function Artwork({ song, size, eager }: { song: Track; size: number; eager?: boolean }) {
  return <Cover path={song.coverPath} label={song.title} size={size} thumbnailOnly loading={eager ? 'eager' : 'lazy'}
    youtubeVideoId={song.source === 'youtube' ? song.externalId : undefined}/>
}

export default function LibrarySongs({ songs, grid, current, playing, play }: {
  songs: Track[]
  grid: boolean
  current: UnifiedTrack | null
  playing: boolean
  play: (tracks: Track[], index: number, resume: boolean) => void
}) {
  const t = useT()
  const { navigate } = useNav()
  const { settings } = useSettings()
  const lang = resolveLang(settings.lang)
  const date = useMemo(() => new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', year: 'numeric' }), [lang])
  const likes = useLikes()
  const menu = useRef<TrackMenuHandle>(null)
  const [target, setTarget] = useState<{ index: number; x: number; y: number; track: Track } | null>(null)
  // Mount one context menu on demand, without a playback subscription per row.
  useLayoutEffect(() => {
    if (target) menu.current?.openAt(target.x, target.y)
  }, [target])
  const labels = { local: t('Local file'), youtube: 'YouTube Music', soundcloud: 'SoundCloud' }
  return <div className={grid ? 'song-grid' : 'song-list'}>
    {!grid && <div className="song-row labels">
      <span>#</span><span>{t('Title')}</span><span className="provider">{t('Source')}</span><span className="added">{t('Added')}</span>
      <span className="plays"><Headphones size={14}/>{t('Plays')}</span><span/><Clock3 size={15}/><span/>
    </div>}
    {songs.map((song, index) => {
      const selected = isCurrent(song, current)
      const active = selected && playing
      const liked = likes.isLiked(song.id)
      const toggle = () => play(songs, index, selected)
      const artistId = song.artistId
      const artist = song.artistName || t('Unknown artist')
      return <article key={song.id} className="song-row" data-current={selected}
        onContextMenu={e => {
          e.preventDefault()
          setTarget({ index, track: song, x: e.clientX, y: e.clientY })
        }}
        onPointerDown={e => beginTrackDrag({ e, title: song.title, coverPath: song.coverPath, trackId: song.id,
          sourceTrack: song, allowButtons: !!(e.target as Element).closest('.song-art,.song-title') })}
        onDoubleClick={e => { if (!(e.target as Element).closest('button')) toggle() }}>
        {!grid && <span className="index">{active ? <span className="levels"><i/><i/><i/></span> : index + 1}</span>}
        <div className="song-name">
          <button className="song-art" aria-label={t(active ? 'Pause' : 'Play') + ' • ' + song.title}
            aria-pressed={active} onClick={toggle}>
            <Artwork song={song} size={grid ? 200 : 42}/>
            <span>{active ? <Pause size={17} fill="currentColor"/> : <Play size={17} fill="currentColor"/>}</span>
          </button>
          <span className="identity"><button className="song-title" title={song.title} onClick={toggle}>{song.title}</button>
            <small title={[artist, song.albumTitle].filter(Boolean).join(' · ')}>
              {artistId == null ? artist : <button onClick={() => navigate({ name: 'artist', id: artistId })}>{artist}</button>}
              {song.albumTitle && song.albumTitle !== song.title && <span> · {song.albumTitle}</span>}
            </small>
          </span>
          <span className="source"><TrackSourceIcon source={song.source}/></span>
        </div>
        {!grid && <>
          <span className="provider"><TrackSourceIcon source={song.source}/>{labels[song.source]}</span>
          <span className="added">{song.addedAt > 0 ? date.format(song.addedAt * 1000) : '—'}</span>
          <span className="plays">{song.playCount || '—'}</span>
        </>}
        <Icon label={t(liked ? 'Remove like' : 'Like') + ' • ' + song.title} pressed={liked}
          onClick={() => likes.toggle(song.id, song)}><Heart size={16} fill={liked ? 'currentColor' : 'none'}/></Icon>
        <time>{fmtTime(song.durationSec)}</time>
        <button className="song-more" aria-label={t('More actions for') + ' ' + song.title} onClick={e => {
          const rect = e.currentTarget.getBoundingClientRect()
          setTarget({ index, track: song, x: rect.left, y: rect.bottom })
        }}><MoreHorizontal size={16}/></button>
      </article>
    })}
    {target && songs[target.index]?.id === target.track.id && <TrackMenu key={target.track.id} hideTrigger
      ref={menu} track={songs[target.index]} tracks={songs} index={target.index}/>}
  </div>
}
