import { useMemo, useState, type MouseEvent, type PointerEvent, type ReactNode } from 'react'
import { ArrowUpRight, ChevronLeft, ChevronRight, Clock3, Headphones, Heart, History, ListMusic, Play, type LucideIcon } from 'lucide-react'
import type { Playlist, TopTrackItem, Track } from '../../types/models'
import { useT } from '../../i18n'
import { beginTrackDrag, consumeDragClick } from '../../dnd/trackDrag'
import { isSectionHidden } from '../../utils/hiddenSections'
import { playlistDisplayName } from '../../utils/playlists'
import { createPortal } from 'react-dom'
import Modal from '../common/Modal'
import { HomeTrackRows, HomeLike } from './HomeTrackRows'
import Cover from '../common/Cover'
import HomeSectionTitle from './HomeSectionTitle'
import { HOME_RAIL_GAP, onHomeRailKeyDown, scrollHomeRail, useRecommendationRail } from './useRecommendationRail'

type Section = { title: string; id: string; tracks?: Track[]; playlistId?: number }
const SIDEBAR_COVER_SIZE = 42

interface HomeShelvesProps {
  cardSize: number
  topTracks: TopTrackItem[]
  recentAdded: Track[]
  recentPlays: Track[]
  likedTracks: Track[]
  likesPlaylist: Playlist | null
  featuredPlaylists: Playlist[]
  recommendations?: (recent: ReactNode) => ReactNode
  hasPlaylistHistory: boolean
  unknownArtist: string
  onPlay: (tracks: Track[], index: number, playlistId?: number) => void
  onPlayPlaylist: (playlist: Playlist) => void
  onOpenPlaylist: (playlist: Playlist) => void
  onTrackMenu: (event: MouseEvent, track: Track, tracks: Track[], index: number, playlistId?: number) => void
  onSectionMenu: (event: MouseEvent, section: Section) => void
}

function startDrag(event: PointerEvent<HTMLButtonElement>, track: Track, scrollRail?: HTMLDivElement | null) {
  beginTrackDrag({ e: event, title: track.title, coverPath: track.coverPath, trackId: track.id, sourceTrack: track, allowButtons: true, scrollRail })
}

interface TrackRailProps {
  cardSize: number
  title: string
  icon: LucideIcon
  id: string
  tracks: Track[]
  playlistId?: number
  unknownArtist: string
  caption?: (track: Track) => string
  onOpen?: () => void
  onPlay: HomeShelvesProps['onPlay']
  onTrackMenu: HomeShelvesProps['onTrackMenu']
  onSectionMenu: HomeShelvesProps['onSectionMenu']
}

function TrackRail({ cardSize, title, icon, id, tracks, playlistId, unknownArtist, caption, onOpen, onPlay, onTrackMenu, onSectionMenu }: TrackRailProps) {
  const t = useT()
  const visible = tracks.length > 0 && !isSectionHidden(id)
  const step = cardSize + HOME_RAIL_GAP
  const { ref, start, end, canScrollLeft, canScrollRight } = useRecommendationRail(visible ? tracks.length : 0, step)
  if (!visible) return null

  return (
    <section className="home-section home-rail-section" aria-label={title}>
      <div className="home-section-head" onContextMenu={(event) => onSectionMenu(event, { title, id, tracks, playlistId })}>
        <HomeSectionTitle icon={icon}>{title}</HomeSectionTitle>
        <div className="home-section-tools">
          {onOpen ? <button type="button" className="home-section-open" onClick={onOpen}>{t('Open Likes')} <ArrowUpRight size={14} /></button> : null}
          <div className="home-rail-controls">
            <button type="button" aria-label={t('Play all')} title={t('Play all')} onClick={() => onPlay(tracks, 0, playlistId)}><Play size={13} /></button>
            {(canScrollLeft || canScrollRight) && <>
              <button type="button" aria-label={t('Scroll left')} disabled={!canScrollLeft} onClick={() => scrollHomeRail(ref.current, -1, step)}><ChevronLeft size={15} /></button>
              <button type="button" aria-label={t('Scroll right')} disabled={!canScrollRight} onClick={() => scrollHomeRail(ref.current, 1, step)}><ChevronRight size={15} /></button>
            </>}
          </div>
        </div>
      </div>
      <div className="home-track-rail" ref={ref} tabIndex={0} aria-label={title} onKeyDown={(event) => onHomeRailKeyDown(event, step)}>
        <div className="home-rail-row" style={{ width: tracks.length * step - HOME_RAIL_GAP, paddingInlineStart: start * step }}>
          {tracks.slice(start, end).map((track, offset) => {
            const index = start + offset
            const subtitle = caption?.(track) ?? track.artistName ?? unknownArtist
            return (
              <div className="home-tile" key={track.id}>
                <button
                  type="button"
                  className="home-rail-track"
                  onClick={() => { if (!consumeDragClick()) onPlay(tracks, index, playlistId) }}
                  onPointerDown={(event) => startDrag(event, track, ref.current)}
                  onContextMenu={(event) => onTrackMenu(event, track, tracks, index, playlistId)}
                >
                  <span className="home-thumb"><Cover path={track.coverPath} youtubeVideoId={track.source === 'youtube' ? track.externalId : undefined} label={track.title} size={cardSize} thumbnailOnly />
                    <Play size={22} fill="currentColor" aria-hidden="true" /></span>
                  <strong title={track.title}>{track.title}</strong>
                  <small title={subtitle}>{subtitle}</small>
                </button>
                <HomeLike track={track} />
              </div>
            )
          })}
        </div>
      </div>
    </section>
  )
}

export default function HomeShelves({ cardSize, topTracks, recentAdded, recentPlays, likedTracks, likesPlaylist, featuredPlaylists, recommendations, hasPlaylistHistory, unknownArtist, onPlay, onPlayPlaylist, onOpenPlaylist, onTrackMenu, onSectionMenu }: HomeShelvesProps) {
  const t = useT()
  const topList = useMemo(() => topTracks.map((item) => item.track), [topTracks])
  const playCounts = useMemo(() => new Map(topTracks.map((item) => [item.track.id, item.playCount])), [topTracks])
  const [allAdded, setAllAdded] = useState(false)
  const addedVisible = recentAdded.length > 0 && !isSectionHidden('home.recent')
  const playlistVisible = featuredPlaylists.length > 0 && !isSectionHidden('home.playlists')
  const playlistTitle = t(hasPlaylistHistory ? 'Frequently played playlists' : 'Your playlists')
  const trackActions = { cardSize, unknownArtist, onPlay, onTrackMenu, onSectionMenu }

  const recent = addedVisible ? (
    <section className="home-section home-recent-section" aria-label={t('Recently added')}>
      <div className="home-section-head" onContextMenu={event => onSectionMenu(event, { title: t('Recently added'), id: 'home.recent', tracks: recentAdded })}>
        <HomeSectionTitle icon={Clock3}>{t('Recently added')}</HomeSectionTitle>
        {recentAdded.length > 4 && <div className="home-rail-controls">
          <button type="button" aria-label={t('Recently added')} onClick={() => setAllAdded(true)}><ChevronRight size={16} /></button>
        </div>}
      </div>
      <HomeTrackRows tracks={recentAdded} limit={4} onPlay={onPlay} onTrackMenu={onTrackMenu} />
      {allAdded && createPortal(
        <Modal open onClose={() => setAllAdded(false)} title={t('Recently added')} className="home-added">
          <HomeTrackRows tracks={recentAdded} onPlay={onPlay} onTrackMenu={onTrackMenu} />
        </Modal>, document.body)}
    </section>
  ) : null

  return (
    <>
      {recommendations ? recommendations(recent) : recent}
      <TrackRail title={t('Likes')} icon={Heart} id="home.likes" tracks={likedTracks} playlistId={likesPlaylist?.id}
        onOpen={likesPlaylist ? () => onOpenPlaylist(likesPlaylist) : undefined} {...trackActions} />
      {playlistVisible ? (
        <section className="home-section home-playlist-section" aria-label={playlistTitle}>
          <div className="home-section-head" onContextMenu={(event) => onSectionMenu(event, { title: playlistTitle, id: 'home.playlists' })}>
            <HomeSectionTitle icon={ListMusic}>{playlistTitle}</HomeSectionTitle>
          </div>
          <div className="home-playlist-list">
            {featuredPlaylists.map((playlist) => (
              <div key={playlist.id} className="home-playlist-card" onContextMenu={(event) => onSectionMenu(event, { title: playlistTitle, id: 'home.playlists' })}>
                <button type="button" className="home-playlist-open" onClick={() => onOpenPlaylist(playlist)}>
                  <Cover path={playlist.coverPath} label={playlist.name} size={SIDEBAR_COVER_SIZE} />
                  <span><strong>{playlistDisplayName(playlist, playlist.name, t)}</strong><small>{playlist.trackCount} {t('tracks')}</small></span>
                </button>
                <button type="button" className="home-side-play" aria-label={`${t('Play all')}: ${playlist.name}`} onClick={() => onPlayPlaylist(playlist)}><Play size={15} fill="currentColor" /></button>
              </div>
            ))}
          </div>
        </section>
      ) : null}
      <div className="home-library-shelves">
        <TrackRail title={t('Listened recently')} icon={History} id="home.played" tracks={recentPlays} {...trackActions} />
        <TrackRail title={t('Most played')} icon={Headphones} id="home.top" tracks={topList}
          caption={(track) => `${track.artistName ?? unknownArtist} · ${playCounts.get(track.id) ?? 0} ${t('plays')}`} {...trackActions} />
      </div>
    </>
  )
}
