import { useState, type MouseEvent } from 'react'
import { Heart, Pause, Play } from 'lucide-react'
import { useT } from '../../i18n'
import { useLikes } from '../../hooks/useLikes'
import { usePlayerField } from '../../player/usePlayer'
import { playerController } from '../../player/controller'
import type { Track } from '../../types/models'
import { beginTrackDrag, consumeDragClick } from '../../dnd/trackDrag'
import { fmtTime } from '../../utils/format'
import Cover from '../common/Cover'

export interface RowActions {
  onPlay: (tracks: Track[], index: number, playlistId?: number) => void
  onTrackMenu: (event: MouseEvent, track: Track, tracks: Track[], index: number, playlistId?: number) => void
}

export function HomeLike({ track }: { track: Track }) {
  const t = useT()
  const likes = useLikes()
  const liked = likes.isLiked(track.id, track)
  const label = t(liked ? 'Remove from Likes' : 'Add to Likes')
  return <button type="button" className="home-like" aria-label={label} title={label} aria-pressed={liked}
    onClick={() => likes.toggle(track.id, track)}>
    <Heart size={16} fill={liked ? 'currentColor' : 'none'} />
  </button>
}

export function HomeTrackRows({ tracks, limit, mixIndex, onPlay, onTrackMenu }: RowActions & {
  tracks: Track[]; limit?: number; mixIndex?: number
}) {
  const t = useT()
  const current = usePlayerField('currentTrack')
  const playing = usePlayerField('isPlaying')
  const [shown, show] = useState(30)
  return (
    <div className="home-new-list">
      {tracks.slice(0, limit ?? shown).map((track, index) => {
        const active = mixIndex == null ? current?.source === track.source && current.dbId === track.id : mixIndex === index
        return <div key={track.flowEntry ?? track.id} className="home-new-row" onContextMenu={event => onTrackMenu(event, track, tracks, index)}>
          <button type="button" className="home-new-track" aria-pressed={active && playing}
            onClick={() => {
              if (consumeDragClick()) return
              if (active && mixIndex == null) void playerController.toggle()
              else onPlay(tracks, index)
            }}
            onPointerDown={event => beginTrackDrag({ e: event, title: track.title, coverPath: track.coverPath,
              trackId: track.id, sourceTrack: track, allowButtons: true })}>
            <Cover path={track.coverPath} youtubeVideoId={track.source === 'youtube' ? track.externalId : undefined} label={track.title} size={40} thumbnailOnly />
            <span><strong>{track.title}</strong><small>{track.artistName ?? t('Unknown artist')}</small></span>
            <small className="home-new-track-duration">{fmtTime(track.durationSec)}</small>
            <span className="home-row-action" aria-hidden="true">
              {playing && active ? <Pause size={15} fill="currentColor" /> : <Play size={15} fill="currentColor" />}
            </span>
          </button>
          <HomeLike track={track} />
        </div>
      })}
      {!limit && shown < tracks.length && <button className="btn btn-ghost" onClick={() => show(shown + 30)}>{t('Load more')}</button>}
    </div>
  )
}
