import {
  lazy,
  Suspense,
  useContext,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
} from 'react'
import { Eye, EyeOff, FolderPlus, Play, Pencil, Trash2 } from 'lucide-react'
import { GuideFlowContext } from '../components/onboarding/flowContext'
import { api } from '../api/client'
import type { Playlist, ScTrack, TopTrackItem, Track } from '../types/models'
import { useHomePageData } from '../features/home/useHomePageData'
import { useFolders } from '../hooks/useFolders'
import { useLibraryVersion } from '../hooks/useLibraryVersion'
import { useSettings } from '../state/settings'
import { useT } from '../i18n'
import { playerController } from '../player/controller'
import { useNav } from '../state/nav'
import { bumpLibraryVersion } from '../utils/libraryVersion'
import { toast } from '../components/common/Toast'
import { scTrackToUnified, scTracksToUnified, trackToUnified } from '../utils/unified'
import { transientSoundCloudTrack } from '../utils/transientTracks'
import HomeToolbar from '../components/home/HomeToolbar'
import HomeMixFeature from '../components/home/HomeMixFeature'
import { playHomeMix, selectMixTrack } from '../features/home/mixPlayback'
import DeleteRuleDialog from '../components/common/DeleteRuleDialog'
import { useCustomMixes } from '../features/mixes/useCustomMixes'
import { presetFromMix } from '../features/mixes/presets'
import type { CustomMixRule } from '../features/mixes/types'
import { applyMixOrder, hideMixUntilNextGeneration, isMixGenerationHidden, mergeMixOrder, saveMixOrder, useMixPresentation } from '../features/mixes/presentation'
import HomeShelves from '../components/home/HomeShelves'
import RecommendationsShelf from '../components/home/RecommendationsShelf'
import { HOME_RAIL_GAP, useHomeRailCardSize } from '../components/home/useRecommendationRail'
import EmptyState from '../components/common/EmptyState'
import ScanLine from '../components/common/ScanLine'
import { openContextMenu, type ContextMenuItem } from '../components/common/ContextMenu'
import TrackContextMenu, { type TrackContextRequest } from '../components/common/TrackContextMenu'
import { requestTrackCache } from '../soundcloud/cacheJobs'
import { recommendationService } from '../features/recommendations/service'
import {
  anySectionHidden,
  hideSectionUntilTomorrow,
  isSectionHidden,
  unhideAllSections,
  useHiddenSections,
} from '../utils/hiddenSections'

const CustomMixEditor = lazy(() => import('../components/home/CustomMixEditor'))

const NO_TRACKS: Track[] = []
const NO_TOP_TRACKS: TopTrackItem[] = []
const NO_PLAYLISTS: Playlist[] = []

export default function HomePage() {
  const page = useRef<HTMLDivElement>(null)
  const [searching, setSearching] = useState(false)
  const cardSize = useHomeRailCardSize(page)
  const [deletingRule, setDeletingRule] = useState<CustomMixRule | null>(null)
  const t = useT()
  const { settings } = useSettings()
  const { navigate } = useNav()
  const foldersApi = useFolders()
  const version = useLibraryVersion()
  const [editingRule, setEditingRule] = useState<CustomMixRule | 'new' | null>(null)
  const mixPresentation = useMixPresentation()
  const unknownArtist = t('Unknown artist')
  const home = useHomePageData(version, unknownArtist)
  const reportFlow = useContext(GuideFlowContext)
  useEffect(() => {
    reportFlow?.(home.foregroundReady ? home.flow : undefined)
    return () => reportFlow?.(undefined)
  }, [reportFlow, home.foregroundReady, home.flow])
  const { recommendations } = home
  const custom = useCustomMixes(version, editingRule !== null, home.foregroundReady)
  const hourMixes = home.hourMixes
  // Reuse one track menu for cards across the home shelves.
  const [ctx, setCtx] = useState<TrackContextRequest | null>(null)
  useHiddenSections()

  const error = home.error ?? foldersApi.error
  const topTracks: TopTrackItem[] = home.data?.topTracks ?? NO_TOP_TRACKS
  const recentPlays = home.data?.played ?? NO_TRACKS
  const recentAdded = home.data?.mixLibrary ?? NO_TRACKS
  const likedTracks = home.data?.likedTracks ?? NO_TRACKS

  const playSection = (tracks: Track[], index: number, playlistId?: number) => {
    playerController.playTracks(tracks.map(trackToUnified), index, playlistId)
  }

  const playRecommendations = (index: number) => {
    playerController.playTracks(recommendations.tracks.map(track => recommendationService.toUnified(track)), index)
  }
  const playFavoriteGenre = (tracks: ScTrack[], index: number) => {
    playerController.playTracks(scTracksToUnified(tracks), index)
  }

  const cacheRecommendation = (track: ScTrack) => {
    void requestTrackCache(track)
      .then((outcome) => {
        if (outcome === 'cached') toast.show(t('Cached'))
        else if (outcome === 'empty') toast.show(t('This track cannot be cached'), 'info')
      })
      .catch((cause: unknown) => toast.show(cause instanceof Error ? cause.message : String(cause), 'error'))
  }

  /**
   * Right-click menu for a section header or a generated mix: play the lot, or
   * hide it for the rest of the day.
   */
  const sectionMenu = (e: ReactMouseEvent, opts: { title: string; id: string; tracks?: Track[]; playlistId?: number; play?: () => void }) => {
    e.preventDefault()
    e.stopPropagation()
    const items: ContextMenuItem[] = []
    const sectionTracks = opts.tracks
    if (sectionTracks) items.push({
        id: 'play',
        label: t('Play all'),
        icon: <Play size={13} />,
        disabled: sectionTracks.length === 0,
        onSelect: opts.play ?? (() => playSection(sectionTracks, 0, opts.playlistId)),
      })
    items.push({
        id: 'hide',
        label: t('Hide until tomorrow'),
        icon: <EyeOff size={13} />,
        onSelect: () => hideSectionUntilTomorrow(opts.id),
      })
    if (anySectionHidden()) {
      items.push({
        id: 'unhide',
        label: t('Show hidden sections'),
        icon: <Eye size={13} />,
        onSelect: () => unhideAllSections(),
      })
    }
    openContextMenu({ x: e.clientX, y: e.clientY, title: opts.title, items })
  }

  const trackContext = (e: ReactMouseEvent, track: Track, tracks: Track[], index: number, playlistId?: number) => {
    e.preventDefault()
    e.stopPropagation()
    setCtx({ x: e.clientX, y: e.clientY, track, tracks, index, playlistId })
  }

  const recommendationContext = (event: ReactMouseEvent, source: ScTrack, playNow: () => void, isGenre: boolean) => {
    event.preventDefault()
    event.stopPropagation()
    const track = transientSoundCloudTrack(source)
    const unified = isGenre ? scTrackToUnified(source) : recommendationService.toUnified(source)
    setCtx({ x: event.clientX, y: event.clientY, track, tracks: [track], index: 0, playback: { track: unified, playNow } })
  }

  const hidden = (id: string) => isSectionHidden(id)
  const allMixes = applyMixOrder([...hourMixes, ...custom.mixes], mixPresentation.order)
  const orderedMixes = allMixes.filter((mix) => !hidden(`home.mix:${mix.key}`)
    && !isMixGenerationHidden(mix, mixPresentation.hiddenGenerations))
  const visibleMixes = home.flow ? [home.flow, ...orderedMixes] : orderedMixes
  const featuredPlaylists = home.data?.featuredPlaylists ?? NO_PLAYLISTS
  const hasPlaylistHistory = home.data?.hasPlaylistHistory ?? false

  const playPlaylist = async (playlist: Playlist) => {
    try {
      const tracks = (await api.getPlaylist(playlist.id)).map((row) => row.track)
      if (tracks.length === 0) return
      playerController.playTracks(tracks.map(trackToUnified), 0, playlist.id)
      await api.recordPlaylistStart(playlist.id)
      bumpLibraryVersion()
    } catch (cause) {
      toast.show(String(cause), 'error')
    }
  }

  const addRecommendationToPlaylist = (playlistId: number, track: ScTrack) => {
    const playlist = featuredPlaylists.find((item) => item.id === playlistId)
    void api.addScTrackToPlaylist(playlistId, track, settings.ytdlp.path)
      .then(() => {
        bumpLibraryVersion()
        toast.show(`${t('Added to')} ${playlist?.name ?? t('playlist')}`)
      })
      .catch((cause: unknown) => toast.show(cause instanceof Error ? cause.message : String(cause), 'error'))
  }

  return (
    <div className="page tempo-home" ref={page} style={{
      '--home-rail-card-size': `${cardSize}px`,
      '--home-rail-gap': `${HOME_RAIL_GAP}px`,
    } as CSSProperties}>
      {deletingRule?.id != null ? <DeleteRuleDialog name={deletingRule.name} onDelete={() => custom.remove(deletingRule.id!)} onClose={() => setDeletingRule(null)} /> : null}
      {editingRule ? <Suspense fallback={null}><CustomMixEditor initial={editingRule === 'new' ? undefined : editingRule}
        genres={custom.genres}
        presets={allMixes.map(mix => ({ name: mix.title, rule: presetFromMix(mix), cover: mix.tracks.find(tr => tr.coverPath)?.coverPath }))}
        onSave={custom.save} onDelete={editingRule !== 'new' && editingRule.id != null ? () => custom.remove(editingRule.id!) : undefined} onClose={() => setEditingRule(null)} /></Suspense> : null}
      {error ? <div className="error-line">{error}</div> : null}
      {custom.error ? <div className="error-line">{custom.error}</div> : null}
      <HomeToolbar busy={foldersApi.busy}
        add={() => void foldersApi.addFolder()} onSearch={setSearching} onPlay={playSection} onTrackMenu={trackContext} />
      <ScanLine />
      <div hidden={searching}>
        {!hidden('home.hour') ? (
          <HomeMixFeature
            mixes={visibleMixes}
            onReorder={keys => saveMixOrder(mergeMixOrder(allMixes.map(mix => mix.key), keys))}
            onCreateRule={() => setEditingRule('new')}
            motion
            loading={!home.foregroundReady}
            onTrackMenu={(event, track, tracks, index, mix) => {
              event.preventDefault()
              event.stopPropagation()
              setCtx({ x: event.clientX, y: event.clientY, track, tracks, index,
                playback: { track: trackToUnified(track), playNow: () => selectMixTrack(mix, tracks, index) } })
            }}
            onOpen={(mix) => navigate({ name: 'hour-mix', mix })}
            onMixMenu={(event, mix) => {
              if (mix.kind === 'flow') {
                event.preventDefault()
                openContextMenu({ x: event.clientX, y: event.clientY, title: mix.title, items: [
                  { id: 'flow', label: t('Start My flow'), icon: <Play size={13} />, disabled: !mix.tracks.length, onSelect: () => playHomeMix(mix) },
                ] })
                return
              }
              if (!mix.rule) return sectionMenu(event, { title: mix.title, id: 'home.mix:' + mix.key, tracks: mix.tracks, play: () => playHomeMix(mix) })
              event.preventDefault(); event.stopPropagation()
              const items: ContextMenuItem[] = [
                { id: 'play', label: t('Play all'), icon: <Play size={13} />, disabled: !mix.tracks.length, onSelect: () => playHomeMix(mix) },
                { id: 'edit', label: t('Edit rule'), icon: <Pencil size={13} />, onSelect: () => setEditingRule(mix.rule!) },
              ]
              if (mix.rule.refreshIntervalMinutes > 0 && mix.generatedAt != null) items.push({
                id: 'hide', label: t('Hide until next generation'), icon: <EyeOff size={13} />,
                onSelect: () => hideMixUntilNextGeneration(mix),
              })
              items.push({ id: 'delete', label: t('Delete rule'), icon: <Trash2 size={13} />, danger: true, onSelect: () => setDeletingRule(mix.rule!) })
              openContextMenu({ x: event.clientX, y: event.clientY, title: mix.title, items })
            }}
            onSectionMenu={(event, mix) => sectionMenu(event, {
              title: t('Mixes'), id: 'home.hour', tracks: mix.tracks, play: () => playHomeMix(mix),
            })}
          />
        ) : null}
        {home.data?.total === 0 && custom.mixes.length === 0 ? (
          <EmptyState
            icon={<FolderPlus size={34} />}
            title={t('Your library is empty')}
            hint={t('Add a folder containing music files. Tempo scans it locally and builds your collection.')}
            action={
              <button
                className="btn btn-primary"
                onClick={() => void foldersApi.addFolder()}
                disabled={foldersApi.busy}
              >
                <FolderPlus size={15} />
                {t('Add folder')}
              </button>
            }
          />
        ) : (
          <>
            <HomeShelves
              cardSize={cardSize}
              topTracks={topTracks}
              recentAdded={recentAdded}
              recentPlays={recentPlays}
              likedTracks={likedTracks}
              likesPlaylist={home.data?.likesPlaylist ?? null}
              featuredPlaylists={featuredPlaylists}
              recommendations={!hidden('home.recommendations') ? recent => (
                <RecommendationsShelf
                  recent={recent}
                  cardSize={cardSize}
                  tracks={recommendations.tracks}
                  favoriteGenre={recommendations.favoriteGenre}
                  loading={recommendations.loading}
                  error={recommendations.error}
                  persistenceError={recommendations.persistenceError}
                  hasLoaded={recommendations.hasLoaded}
                  hasMore={recommendations.hasMore}
                  cachedTrackIds={recommendations.cachedTrackIds}
                  exhausted={recommendations.exhausted}
                  retryAt={recommendations.retryAt}
                  onPlay={playRecommendations}
                  onPlayFavoriteGenre={playFavoriteGenre}
                  onTrackMenu={recommendationContext}
                  onCache={cacheRecommendation}
                  onDropToPlaylist={addRecommendationToPlaylist}
                  onRetry={recommendations.retry}
                  onLoadMore={recommendations.loadMore}
                  onNearViewport={recommendations.activate}
                  onImpression={recommendations.recordImpression}
                  onVisibleIds={recommendations.reportVisibleIds}
                  onTrimPassed={recommendations.trimPassed}
                  onSectionMenu={(event) => sectionMenu(event, { title: t('Recommended for you'), id: 'home.recommendations' })}
                />
              ) : undefined}
              hasPlaylistHistory={hasPlaylistHistory}
              unknownArtist={unknownArtist}
              onPlay={playSection}
              onPlayPlaylist={(playlist) => void playPlaylist(playlist)}
              onOpenPlaylist={(playlist) => navigate({ name: 'playlist', id: playlist.id })}
              onTrackMenu={trackContext}
              onSectionMenu={sectionMenu}
            />

            {/* without this, hiding every section would leave nothing to
                right-click and no way back */}
            {anySectionHidden() ? (
              <div className="home-restore">
                <button className="btn btn-ghost" onClick={() => unhideAllSections()}>
                  <Eye size={15} />
                  {t('Show hidden sections')}
                </button>
              </div>
            ) : null}
          </>
        )}
      </div>
      <TrackContextMenu req={ctx} onClose={() => setCtx(null)} />
    </div>
  )
}
