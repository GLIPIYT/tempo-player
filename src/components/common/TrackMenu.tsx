import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { ArrowDown, ArrowUp, Disc3, FolderOpen, Heart, MoreHorizontal, PencilLine, Plus, ThumbsDown, Trash2, User } from 'lucide-react'
import { dislikeFlowTrack, restoreFlowTrack } from '../../features/home/flowFeedback'
import { api } from '../../api/client'
import type { Playlist, Track, UnifiedTrack } from '../../types/models'
import { usePlayer } from '../../player'
import { withPlaylistOrigin } from '../../player/queue'
import { useLikes } from '../../hooks/useLikes'
import { useNav } from '../../state/nav'
import { useT } from '../../i18n'
import { trackToUnified } from '../../utils/unified'
import { playlistDisplayName } from '../../utils/playlists'
import { bumpLibraryVersion } from '../../utils/libraryVersion'
import { addTrackToPlaylistAndCache } from '../../soundcloud/cacheJobs'
import { trackMenuNavigationVisibility } from '../../utils/trackMenuNavigation'
import { toast } from './Toast'
import CreatePlaylistDialog from './CreatePlaylistDialog'
import TrackMetadataEditor from './TrackMetadataEditor'
import TrackPlaybackMenu from './TrackPlaybackMenu'
import { useMenuPosition, type MenuPoint } from './useMenuPosition'

interface TrackMenuProps {
  track: Track
  tracks: Track[]
  index: number
  playlistMode?: boolean
  playlistId?: number
  /** Render without the trigger button - for surfaces that only open on right-click. */
  hideTrigger?: boolean
  onChanged?: () => void
  onMove?: (delta: 1 | -1) => void
  playback?: TrackMenuPlayback
}

export interface TrackMenuPlayback {
  track: UnifiedTrack
  playNow: () => void
  fromFlow?: boolean
}

/** Lets a row open its own menu on right-click without owning the open state. */
export interface TrackMenuHandle {
  open: () => void
  /** Opens at a point in viewport coordinates, for right-click. */
  openAt: (x: number, y: number) => void
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

const TrackMenu = forwardRef<TrackMenuHandle, TrackMenuProps>(function TrackMenu(
  { track, tracks, index, playlistMode = false, playlistId, hideTrigger = false, onChanged, onMove, playback },
  ref,
) {
  const player = usePlayer()
  const likes = useLikes()
  const { navigate, view } = useNav()
  const t = useT()
  const [open, setOpen] = useState(false)
  const [editingMetadata, setEditingMetadata] = useState(false)
  const [pos, setPos] = useState<MenuPoint | null>(null)
  const [sub, setSub] = useState(false)
  const [creating, setCreating] = useState(false)
  const [playlists, setPlaylists] = useState<Playlist[] | null>(null)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const popRef = useRef<HTMLDivElement | null>(null)

  useMenuPosition(popRef, open ? pos : null)

  const flash = useCallback((text: string, bad: boolean) => {
    toast.show(text, bad ? 'error' : 'success')
  }, [])

  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node
      if (!rootRef.current?.contains(target) && !popRef.current?.contains(target)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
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
    setOpen(false)
    setPos(null)
    setSub(false)
    setCreating(false)
    setPlaylists(null)
  }, [])

  const openFresh = useCallback(() => {
    setSub(false)
    setCreating(false)
    setPlaylists(null)
    const anchor = rootRef.current?.getBoundingClientRect()
    setPos(anchor ? { x: anchor.right, y: anchor.bottom + 4, align: 'right' } : null)
    setOpen(true)
  }, [])

  const openAtPoint = useCallback((x: number, y: number) => {
    setSub(false)
    setCreating(false)
    setPlaylists(null)
    setPos({ x, y })
    setOpen(true)
  }, [])

  useImperativeHandle(ref, () => ({ open: openFresh, openAt: openAtPoint }), [openFresh, openAtPoint])

  const toggleOpen = () => {
    if (open) {
      close()
      return
    }
    openFresh()
  }

  const unified = withPlaylistOrigin(playback?.track ?? trackToUnified(track), playlistId)

  const playNow = () => {
    if (playback) playback.playNow()
    else player.playTracks(tracks.map(trackToUnified), index, playlistId)
    close()
  }

  const playNext = () => {
    const qLen = player.queue.length
    const qi = player.queueIndex
    if (qLen === 0 || qi < 0) {
      player.playTracks([unified], 0)
    } else {
      player.addToQueue(unified)
      const target = qi + 1
      if (qLen !== target) player.moveInQueue(qLen, target)
    }
    close()
  }

  const addQueue = () => {
    player.addToQueue(unified)
    flash(t('Added to queue'), false)
  }

  const addTo = async (pl: Playlist) => {
    try {
      await addTrackToPlaylistAndCache(pl.id, track)
      setSub(false)
      flash(`${t('Added to')} ${playlistDisplayName(pl, pl.name, t)}`, false)
    } catch (e: unknown) {
      flash(errText(e), true)
    }
  }

  const createAndAdd = async (name: string, coverPath: string | null) => {
    const playlist = await api.createPlaylist(name, coverPath)
    await addTrackToPlaylistAndCache(playlist.id, track)
    setSub(false)
    flash(`${t('Added to')} ${playlistDisplayName(playlist, playlist.name, t)}`, false)
  }

  const removeFromPlaylist = async () => {
    if (playlistId == null) return
    try {
      await api.playlistRemoveTrack(playlistId, track.id)
      close()
      onChanged?.()
    } catch (e: unknown) {
      flash(errText(e), true)
    }
  }

  const toggleLike = () => {
    likes.toggle(track.id, track)
    close()
  }

  const dislike = () => {
    close()
    try {
      const key = dislikeFlowTrack(track)
      toast.show(t('Hidden from My flow'), 'info', 5000, {
        label: t('Undo'),
        run: () => {
          try { restoreFlowTrack(key) } catch { flash(t('Could not save your rating'), true) }
        },
      })
    } catch { flash(t('Could not save your rating'), true) }
  }

  // "Gone from the library" is a deleted row plus a blacklisted path - the file on
  // disk is never touched. Undo re-reads that one file rather than rescanning.
  const hideTrack = async () => {
    close()
    if (player.currentTrack?.dbId === track.id) player.next()
    try {
      const path = await api.hideTrack(track.id)
      bumpLibraryVersion()
      onChanged?.()
      toast.show(`${t('Hidden from library')}: ${track.title}`, 'info', 2600, {
        label: t('Undo'),
        run: () => {
          api
            .unhideTrack(path)
            .then((restored) => {
              bumpLibraryVersion()
              onChanged?.()
              if (!restored) flash(t('File is gone - it will return on the next scan'), false)
            })
            .catch((e: unknown) => flash(errText(e), true))
        },
      })
    } catch (e: unknown) {
      flash(errText(e), true)
    }
  }

  const goToArtist = () => {
    if (track.artistId == null) return
    close()
    navigate({ name: 'artist', id: track.artistId })
  }

  const goToAlbum = () => {
    if (track.albumId == null) return
    close()
    navigate({ name: 'album', id: track.albumId })
  }

  const editMetadata = () => {
    close()
    setEditingMetadata(true)
  }

  const revealInExplorer = async () => {
    close()
    try {
      const shown = await api.revealInFileManager(track.path)
      if (!shown) flash(t('File not found on disk'), true)
    } catch (e: unknown) {
      flash(errText(e), true)
    }
  }

  const navigation = trackMenuNavigationVisibility(view, track)

  // Cursor coordinates are relative to the viewport. Keep the menu outside
  // the scaled app shell and any containing blocks inside a page.
  const renderMenu = (menu: ReactNode) => pos ? createPortal(menu, document.body) : menu

  return (
    <div
      ref={rootRef}
      className={'tm-cell' + (open ? ' is-open' : '')}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {hideTrigger ? null : (
        <button className="icon-btn tm-btn" aria-label={`${t('More actions for')} ${track.title}`} onClick={toggleOpen}>
          <MoreHorizontal size={15} />
        </button>
      )}
      {open
        ? renderMenu(
            <div
              ref={popRef}
              className={'menu-pop has-track-playback-settings' + (pos ? ' menu-pop-at-point' : '')}
              onContextMenu={(event) => {
                event.preventDefault()
                event.stopPropagation()
              }}
            >
              <TrackPlaybackMenu
                track={unified}
                showEntry={!sub}
                items={{
                  heart: (
                    <button className="menu-item" role="menuitem" onClick={toggleLike}>
                      <Heart size={13} fill={likes.isLiked(track.id) ? 'currentColor' : 'none'} />
                      {likes.isLiked(track.id) ? t('Remove from Likes') : t('Add to Likes')}
                    </button>
                  ),
                  dislike: (playback?.fromFlow || !!track.flowEntry || (view.name === 'hour-mix' && view.mix.kind === 'flow')) && (
                    <button className="menu-item" role="menuitem" onClick={dislike}>
                      <ThumbsDown size={13} />{t('Dislike')}
                    </button>
                  ),
                  up: playlistMode && (
                    <button
                      className="menu-item"
                      role="menuitem"
                      disabled={onMove === undefined || index <= 0}
                      onClick={() => {
                        onMove?.(-1)
                        close()
                      }}
                    >
                      <ArrowUp size={13} />
                      {t('Move up')}
                    </button>
                  ),
                  down: playlistMode && (
                    <button
                      className="menu-item"
                      role="menuitem"
                      disabled={onMove === undefined || index >= tracks.length - 1}
                      onClick={() => {
                        onMove?.(1)
                        close()
                      }}
                    >
                      <ArrowDown size={13} />
                      {t('Move down')}
                    </button>
                  ),
                  remove: playlistMode && (
                    <button className="menu-item" role="menuitem" onClick={() => void removeFromPlaylist()}>
                      {t('Remove from playlist')}
                    </button>
                  ),
                  play: (
                    <button className="menu-item" role="menuitem" disabled={!unified.playable} onClick={playNow}>
                      {t('Play now')}
                    </button>
                  ),
                  after: (
                    <button className="menu-item" role="menuitem" disabled={!unified.playable} onClick={playNext}>
                      {t('Play next')}
                    </button>
                  ),
                  add: (
                    <button className="menu-item" role="menuitem" disabled={!unified.playable} onClick={addQueue}>
                      {t('Add to queue')}
                    </button>
                  ),
                  save: !playlistMode && (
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
                  artist: navigation.artist && (
                    <button className="menu-item" role="menuitem" onClick={goToArtist}>
                      <User size={13} />
                      {t('Go to artist')}
                    </button>
                  ),
                  edit: track.source === 'local' && (
                    <button className="menu-item" role="menuitem" onClick={editMetadata}>
                      <PencilLine size={13} />
                      {t('Edit track')}
                    </button>
                  ),
                  album: navigation.album && (
                    <button className="menu-item" role="menuitem" onClick={goToAlbum}>
                      <Disc3 size={13} />
                      {t('Go to album')}
                    </button>
                  ),
                  reveal: track.source === 'local' && (
                    <button className="menu-item" role="menuitem" onClick={() => void revealInExplorer()}>
                      <FolderOpen size={13} />
                      {t('Show in Explorer')}
                    </button>
                  ),
                  hide: track.source === 'local' && (
                    <button
                      className="menu-item menu-item-danger"
                      role="menuitem"
                      onClick={() => void hideTrack()}
                      title={t('The file stays on disk')}
                    >
                      <Trash2 size={13} />
                      {t('Remove from library')}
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
                      playlists.map((pl) => {
                        const displayName = playlistDisplayName(pl, pl.name, t)
                        return (
                          <button key={pl.id} className="menu-item" role="menuitem" onClick={() => void addTo(pl)}>
                            {displayName}
                          </button>
                        )
                      })
                    )}
                    <div className="menu-sep" />
                    <button className="menu-item" role="menuitem" onClick={() => setCreating(true)}>
                      <Plus size={13} />
                      {t('New playlist…')}
                    </button>
                  </>
                )}
              </TrackPlaybackMenu>
            </div>
          )
        : null}
      {editingMetadata && track.source === 'local' ? (
        <TrackMetadataEditor
          key={track.id}
          track={track}
          onClose={() => setEditingMetadata(false)}
          onSaved={(savedTrack) => {
            player.updateTrackMetadata(savedTrack)
            setEditingMetadata(false)
            onChanged?.()
          }}
        />
      ) : null}
      {creating ? (
        <CreatePlaylistDialog
          initialCoverPath={track.coverPath}
          forTrack
          onClose={() => setCreating(false)}
          onCreate={createAndAdd}
        />
      ) : null}
    </div>
  )
})

export default TrackMenu
