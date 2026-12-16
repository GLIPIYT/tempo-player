import { useRef } from 'react'
import { Play } from 'lucide-react'
import type { Track } from '../../types/models'
import { usePlayer } from '../../player'
import { useT } from '../../i18n'
import { fmtTime } from '../../utils/format'
import { trackToUnified } from '../../utils/unified'
import { beginTrackDrag } from '../../dnd/trackDrag'
import Cover from './Cover'
import CollectionTrackTableHeader from './CollectionTrackTableHeader'
import TrackSourceIcon from './TrackSourceIcon'
import TrackMenu from './TrackMenu'
import type { TrackMenuHandle } from './TrackMenu'

interface TrackListProps {
  tracks: Track[]
  showAlbum?: boolean
  showIndex?: boolean
  showHeader?: boolean
  onPlayAt?: (index: number) => void
  showSource?: boolean
}

export default function TrackList({ tracks, showAlbum = true, showIndex = true, showHeader = false, onPlayAt, showSource = false }: TrackListProps) {
  const t = useT()
  const player = usePlayer()
  // one handle per rendered row, so right-clicking a row opens that row's menu
  const menus = useRef(new Map<number, TrackMenuHandle | null>())

  const playAt = (index: number) => {
    if (onPlayAt) onPlayAt(index)
    else player.playTracks(tracks.map((t) => trackToUnified(t)), index)
  }

  const playAria = t('Play')
  const unknownArtist = t('Unknown artist')

  const cls = ['tl']
  if (!showAlbum) cls.push('tl-noalbum')
  if (!showIndex) cls.push('tl-noindex')
  if (showHeader) cls.push('tl-has-header')

  return (
    <div className={cls.join(' ')}>
      {showHeader && <CollectionTrackTableHeader showIndex={showIndex} showAlbum={showAlbum} />}
      {tracks.map((t, i) => {
        const playing = player.currentTrack?.source === t.source && player.currentTrack?.sourceId === (t.source === 'local' ? String(t.id) : t.externalId)
        return (
          <div
            key={t.flowEntry ?? t.id}
            className={'tl-row' + (playing ? ' is-playing' : '')}
            onPointerDown={(e) => {
              if (e.button !== 0) return
              beginTrackDrag({
                e,
                title: t.title,
                coverPath: t.coverPath,
                trackId: t.id,
                sourceTrack: t,
              })
            }}
            onDoubleClick={() => playAt(i)}
            onContextMenu={(e) => {
              const handle = menus.current.get(i)
              if (!handle) return
              e.preventDefault()
              handle.openAt(e.clientX, e.clientY)
            }}
          >
            {showIndex ? (
              <div className="tl-index">
                <span className="tl-num">{i + 1}</span>
                <span className="tl-eq" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
                <button
                  className="tl-play"
                  aria-label={`${playAria} ${t.title}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    playAt(i)
                  }}
                >
                  <Play size={13} />
                </button>
              </div>
            ) : null}
            <div className="tl-main">
              <Cover path={t.coverPath} youtubeVideoId={t.source === 'youtube' ? t.externalId : undefined}
                label={t.title} size={30} />
              <div className="tl-meta">
                <span className="tl-title">{t.title}</span>
                <span className="tl-artist"><span className="tl-artist-name">{t.artistName ?? unknownArtist}</span>{showSource && <TrackSourceIcon source={t.source} />}</span>
              </div>
            </div>
            {showAlbum ? <div className="tl-album">{t.albumTitle ?? '—'}</div> : null}
            <div className="tl-duration">{fmtTime(t.durationSec)}</div>
            <TrackMenu
              ref={(h) => {
                if (h) menus.current.set(i, h)
                else menus.current.delete(i)
              }}
              track={t}
              tracks={tracks}
              index={i}
              playback={onPlayAt ? { track: trackToUnified(t), playNow: () => onPlayAt(i) } : undefined}
            />
          </div>
        )
      })}
    </div>
  )
}
