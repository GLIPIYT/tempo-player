import { memo, useLayoutEffect, useRef, useState } from 'react'
import { MoreHorizontal, Play } from 'lucide-react'
import type { Track } from '../../types/models'
import { usePlayerActions, usePlayerField } from '../../player'
import { useT } from '../../i18n'
import { fmtTime } from '../../utils/format'
import { trackToUnified } from '../../utils/unified'
import { beginTrackDrag } from '../../dnd/trackDrag'
import Cover from './Cover'
import CollectionTrackTableHeader from './CollectionTrackTableHeader'
import TrackSourceIcon from './TrackSourceIcon'
import TrackNumber, { isCurrent } from './TrackNumber'
import TrackMenu from './TrackMenu'
import type { TrackMenuHandle } from './TrackMenu'

interface TrackListProps {
  tracks: Track[]
  showAlbum?: boolean
  showIndex?: boolean
  showHeader?: boolean
  onPlayAt?: (index: number) => void
  showSource?: boolean
  limit?: number
}

function TrackList({ tracks, showAlbum = true, showIndex = true, showHeader = false, onPlayAt, showSource = false, limit }: TrackListProps) {
  const t = useT()
  const player = usePlayerActions()
  const current = usePlayerField('currentTrack')
  const isPlaying = usePlayerField('isPlaying')
  const menu = useRef<TrackMenuHandle>(null)
  const [target, setTarget] = useState<{ index: number; track: Track; x: number; y: number } | null>(null)
  useLayoutEffect(() => {
    if (target) menu.current?.openAt(target.x, target.y)
  }, [target])

  const playAt = (index: number) => {
    if (onPlayAt) onPlayAt(index)
    else player.playTracks(tracks.map((t) => trackToUnified(t)), index)
  }

  const playAria = t('Play')
  const moreLabel = t('More actions for')
  const unknownArtist = t('Unknown artist')

  const cls = ['tl']
  if (!showAlbum) cls.push('tl-noalbum')
  if (!showIndex) cls.push('tl-noindex')
  if (showHeader) cls.push('tl-has-header')

  return (
    <div className={cls.join(' ')}>
      {showHeader && <CollectionTrackTableHeader showIndex={showIndex} showAlbum={showAlbum} />}
      {(limit === undefined ? tracks : tracks.slice(0, limit)).map((t, i) => {
        const playing = isCurrent(t, current)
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
              e.preventDefault()
              setTarget({ index: i, track: t, x: e.clientX, y: e.clientY })
            }}
          >
            {showIndex ? (
              <div className="tl-index">
                <TrackNumber index={i} active={playing && isPlaying} />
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
                label={t.title} size={30} loading="lazy" thumbnailOnly />
              <div className="tl-meta">
                <span className="tl-title">{t.title}</span>
                <span className="tl-artist"><span className="tl-artist-name">{t.artistName ?? unknownArtist}</span>{showSource && <TrackSourceIcon source={t.source} />}</span>
              </div>
            </div>
            {showAlbum ? <div className="tl-album">{t.albumTitle ?? '—'}</div> : null}
            <div className="tl-duration">{fmtTime(t.durationSec)}</div>
            <button type="button" className="icon-btn tm-btn" aria-label={moreLabel + ' ' + t.title}
              onDoubleClick={e => e.stopPropagation()}
              onClick={e => {
                e.stopPropagation()
                const rect = e.currentTarget.getBoundingClientRect()
                setTarget({ index: i, track: t, x: rect.left, y: rect.bottom })
              }}>
              <MoreHorizontal size={15} />
            </button>
          </div>
        )
      })}
      {target && tracks[target.index]?.id === target.track.id && <TrackMenu key={target.track.id} hideTrigger
        ref={menu} track={tracks[target.index]} tracks={tracks} index={target.index}
        playback={onPlayAt ? { track: trackToUnified(tracks[target.index]), playNow: () => onPlayAt(target.index) } : undefined} />}
    </div>
  )
}

export default memo(TrackList)
