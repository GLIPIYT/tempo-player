import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Ellipsis, ExternalLink, Lock, Play, Plus } from 'lucide-react'
import { api } from '../../api/client'
import type { Playlist, ScTrack, UnifiedTrack } from '../../types/models'
import TrackPlaybackMenu from '../../components/common/TrackPlaybackMenu'
import { useMenuPosition, type MenuPoint } from '../../components/common/useMenuPosition'
import CreatePlaylistDialog from '../../components/common/CreatePlaylistDialog'
import ScArtwork from '../../components/common/ScArtwork'
import { toast } from '../../components/common/Toast'
import { openExternalUrl } from '../../utils/externalLinks'
import { useT } from '../../i18n'
import { fmtTime } from '../../utils/format'
import { scTrackToUnified, scTracksToUnified } from '../../utils/unified'
import { ytdlpPath } from '../../providers/youtubeProvider'
import { bumpLibraryVersion } from '../../utils/libraryVersion'
import { canPlaySoundCloudTrack } from '../../soundcloud/playability'
import { soundCloudCover, uploaderArtwork } from '../../soundcloud/artwork'
import { playerController } from '../../player/controller'
import { usePlayerField } from '../../player'
import TrackNumber from '../../components/common/TrackNumber'

export function playSoundCloud(tracks: ScTrack[], clicked: ScTrack) {
  const playable = tracks.filter(canPlaySoundCloudTrack)
  const index = playable.findIndex(track => track.id === clicked.id)
  if (index >= 0) playerController.playTracks(scTracksToUnified(playable), index)
}

export const SoundCloudTracks = memo(function SoundCloudTracks({ tracks, limit }: { tracks: ScTrack[]; limit: number }) {
  const t = useT()
  const current = usePlayerField('currentTrack')
  const playing = usePlayerField('isPlaying')
  const [menu, show] = useState<{ track: ScTrack; point: MenuPoint }>()
  function play(track: ScTrack) {
    if (canPlaySoundCloudTrack(track)) playSoundCloud(tracks, track)
    else toast.show(t('Track unavailable'), 'info')
  }
  return <div className="sc-list">
    {tracks.slice(0, limit).map((track, index) => {
      const playable = canPlaySoundCloudTrack(track)
      const active = current?.source === 'soundcloud' && current.sourceId === track.id
      return <div key={track.id} className={'sc-row' + (playable ? '' : ' is-disabled')} data-current={active}
        onContextMenu={event => {
          event.preventDefault()
          event.stopPropagation()
          show({ track, point: { x: event.clientX, y: event.clientY } })
        }}>
        <button type="button" className="search-track" onClick={() => play(track)}>
          <TrackNumber index={index} active={active && playing} />
          <ScArtwork url={soundCloudCover(track)} fallbackUrl={uploaderArtwork(track)} title={track.title} compact loading="lazy" />
          <span className="sc-meta"><span className="sc-title">{track.title}</span><span className="sc-artist">{track.artist}</span></span>
          <span className="sc-duration">{playable ? fmtTime(track.durationMs / 1000) : <Lock size={13} />}</span>
        </button>
        {track.permalinkUrl && <button className="icon-btn sc-open" aria-label={t('Open on SoundCloud')}
          onClick={() => void openExternalUrl(track.permalinkUrl!).catch(() => toast.show(t('Could not open external link'), 'error'))}>
          <ExternalLink size={14} />
        </button>}
        <button type="button" className="icon-btn sc-menu-btn" aria-label={t('More actions for') + ' ' + track.title}
          onClick={event => {
            const box = event.currentTarget.getBoundingClientRect()
            show({ track, point: { x: box.right, y: box.bottom, align: 'right' } })
          }}><Ellipsis size={15} /></button>
      </div>
    })}
    {menu && tracks.includes(menu.track) && <ScRowMenu key={menu.track.id} track={menu.track}
      point={menu.point} unified={scTrackToUnified(menu.track)} onPlay={() => play(menu.track)} />}
  </div>
})

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

interface ScRowMenuProps {
  track: ScTrack
  unified: UnifiedTrack
  onPlay: () => void
}

function ScRowMenu({ track, unified, onPlay, point }: ScRowMenuProps & { point: MenuPoint }) {
  const t = useT()
  const [position, setPosition] = useState<MenuPoint | null>(point)
  useEffect(() => { setPosition(point); setSub(false) }, [point])
  const open = position !== null
  const [sub, setSub] = useState(false)
  const [creating, setCreating] = useState(false)
  const [playlists, setPlaylists] = useState<Playlist[] | null>(null)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const popRef = useRef<HTMLDivElement | null>(null)

  useMenuPosition(popRef, position)

  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node
      if (!rootRef.current?.contains(target) && !popRef.current?.contains(target)) setPosition(null)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPosition(null)
    }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  useEffect(() => {
    if (!open || !sub || playlists !== null) return
    let cancelled = false
    api
      .listPlaylists()
      .then((list) => {
        if (!cancelled) setPlaylists(list)
      })
      .catch(() => {
        if (!cancelled) setPlaylists([])
      })
    return () => {
      cancelled = true
    }
  }, [open, sub, playlists])

  const close = useCallback(() => {
    setPosition(null)
    setSub(false)
    setCreating(false)
    setPlaylists(null)
  }, [])

  const addTo = async (pl: Playlist) => {
    try {
      await api.addScTrackToPlaylist(pl.id, track, ytdlpPath())
      bumpLibraryVersion()
      setSub(false)
      toast.show(`${t('Added to')} ${pl.name}`)
    } catch (e: unknown) {
      toast.show(errText(e), 'error')
    }
  }

  const createAndAdd = async (name: string, coverPath: string | null) => {
    const playlist = await api.createPlaylist(name, coverPath)
    await api.addScTrackToPlaylist(playlist.id, track, ytdlpPath())
    bumpLibraryVersion()
    setSub(false)
    toast.show(`${t('Added to')} ${playlist.name}`)
  }

  const openOnSoundCloud = () => {
    if (!track.permalinkUrl) return
    void openExternalUrl(track.permalinkUrl).catch(() => toast.show(t('Could not open external link'), 'error'))
    close()
  }

  return (
    <div
      ref={rootRef}
      className={'sc-cell' + (open ? ' is-open' : '')}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {position
        ? createPortal(
            <div
              ref={popRef}
              className="menu-pop menu-pop-at-point has-track-playback-settings"
              onContextMenu={(event) => {
                event.preventDefault()
                event.stopPropagation()
              }}
            >
              <TrackPlaybackMenu
                key={`${position.x}:${position.y}:${position.align ?? ''}`}
                track={unified}
                showEntry={!sub}
                items={{
                  play: (
                    <button
                      className="menu-item"
                      role="menuitem"
                      disabled={!unified.playable}
                      onClick={() => {
                        close()
                        onPlay()
                      }}
                    >
                      <Play size={13} />
                      {t('Play now')}
                    </button>
                  ),
                  save: (
                    <button
                      className="menu-item"
                      role="menuitem"
                      onClick={() => {
                        setPlaylists(null)
                        setSub(true)
                      }}
                    >
                      {t('Add to playlist')}
                    </button>
                  ),
                  external: (
                    <button
                      className={'menu-item' + (track.permalinkUrl ? '' : ' is-static')}
                      role="menuitem"
                      disabled={!track.permalinkUrl}
                      onClick={openOnSoundCloud}
                    >
                      <ExternalLink size={13} />
                      {t('Open on SoundCloud')}
                    </button>
                  ),
                }}
              >
                {sub && (
                  <>
                    <div className="menu-title">{t('Add to playlist')}</div>
                    {playlists === null ? (
                      <div className="menu-item is-static">{t('Loading…')}</div>
                    ) : playlists.length === 0 ? (
                      <div className="menu-item is-static">{t('No playlists yet')}</div>
                    ) : (
                      playlists.map((pl) => (
                        <button key={pl.id} className="menu-item" role="menuitem" onClick={() => void addTo(pl)}>
                          {pl.name}
                        </button>
                      ))
                    )}
                    <div className="menu-sep" />
                    <button className="menu-item" role="menuitem" onClick={() => setCreating(true)}>
                      <Plus size={13} />
                      {t('New playlist…')}
                    </button>
                  </>
                )}
              </TrackPlaybackMenu>
            </div>,
            document.body
          )
        : null}
      {creating ? (
        <CreatePlaylistDialog
          initialCoverPath={soundCloudCover(track)}
          forTrack
          onClose={() => setCreating(false)}
          onCreate={createAndAdd}
        />
      ) : null}
    </div>
  )
}
