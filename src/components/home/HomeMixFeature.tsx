import { memo, useContext, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { ArrowUpRight, Check, Heart, Plus, ThumbsDown } from 'lucide-react'
import { createPortal } from 'react-dom'
import type { Track } from '../../types/models'
import { resolveLang, useT } from '../../i18n'
import { formatCount } from '../../i18n/count'
import { fmtTime } from '../../utils/format'
import { HomeTrackRows } from './HomeTrackRows'
import { useSettings } from '../../state/settings'
import { useNav } from '../../state/nav'
import { resolveFlowArtistView } from '../../utils/artistNavigation'
import type { HourMix } from '../../utils/hourMixes'
import { playerController } from '../../player/controller'
import { usePlayerField } from '../../player/usePlayer'
import { playHomeMix, selectMixTrack } from '../../features/home/mixPlayback'
import { flowMetrics } from '../../features/home/flowMetrics'
import Cover from '../common/Cover'
import { dislikeInFlow } from '../common/dislikeInFlow'
import { useLikes } from '../../hooks/useLikes'
import { useFlowTaste } from '../../features/home/flowFeedback'
import { flowKey } from '../../features/home/flowTaste'
import { originalFor, originalLink, useFlowOriginals } from '../../features/home/flowOriginals'
import { GuideFlowContext } from '../onboarding/flowContext'
import Modal from '../common/Modal'
import { useMixReorder } from './useMixReorder'
import FlowHero from './flow/FlowHero'
import { wrapped } from './flow/songs'
import type { ArtworkProps } from './flow/CoverWheel'
import { mixQueueIndex, playingMix, shuffleMix } from '../../features/home/mixOrder'
import './homeMixFeature.css'

interface HomeMixFeatureProps {
  mixes: HourMix[]
  motion: boolean
  loading?: boolean
  onOpen: (mix: HourMix) => void
  onMixMenu: (event: MouseEvent, mix: HourMix) => void
  onTrackMenu: (event: MouseEvent, track: Track, tracks: Track[], index: number, mix: HourMix) => void
  onSectionMenu: (event: MouseEvent, mix: HourMix) => void
  onCreateRule: () => void
  onReorder: (keys: string[]) => void
}

const MixArtwork = memo(function MixArtwork({ item, active }: ArtworkProps) {
  return <Cover path={item.image} label={item.title} youtubeVideoId={item.videoId} size={172}
    loading="eager" fetchPriority={active ? 'high' : 'low'} thumbnailOnly readable />
})

function MixThumbnail({ mix }: { mix: HourMix }) {
  const [unavailable, setUnavailable] = useState<Set<string>>(() => new Set())
  const art = mix.tracks.find(track => (track.coverPath || (track.source === 'youtube' && track.externalId))
    && !unavailable.has(flowKey(track)))
  return <Cover path={art?.coverPath} label={mix.title} size={42} thumbnailOnly
    youtubeVideoId={art?.source === 'youtube' ? art.externalId : null}
    onUnavailable={art ? () => setUnavailable(prev => new Set(prev).add(flowKey(art))) : undefined} />
}

function heading(mix: HourMix, t: (key: string) => string) {
  return mix.kind === 'flow' ? t('My flow') : mix.title
}

function mixTime(mix: HourMix) {
  const seconds = mix.tracks.reduce((total, track) => total + (track.durationSec ?? 0), 0)
  return seconds ? ' · ' + fmtTime(seconds) : ''
}

function MixPicker({ mixes, onReorder, onMixMenu, onCreateRule, selected, select, close }: Pick<HomeMixFeatureProps,
  'mixes' | 'onReorder' | 'onMixMenu' | 'onCreateRule'> & {
    selected: string
    select: (key: string) => void
    close: () => void
  }) {
  const t = useT()
  const { settings } = useSettings()
  const lang = resolveLang(settings.lang)
  const flow = mixes.find(mix => mix.kind === 'flow')
  const movable = mixes.filter(mix => mix.kind !== 'flow')
  const reorder = useMixReorder(movable.map(mix => mix.key), onReorder, window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  return createPortal(
    <Modal open onClose={close} title={t('Mixes')} className="home-mix-picker">
      {flow && <div className="home-flow-pin">
        <button type="button" className="home-mix-choice" aria-pressed={selected === flow.key} onClick={() => select(flow.key)}
          onContextMenu={event => { close(); onMixMenu(event, flow) }}>
          <MixThumbnail mix={flow} />
          <span><strong>{flow.title}</strong><small>{t(flow.description)}</small></span>
          {selected === flow.key && <Check size={18} />}
        </button>
      </div>}
      <div ref={reorder.railRef} {...reorder.railHandlers} role="group" aria-label={t('Choose a mix')}
        className={`home-mix-items${reorder.draggingKey ? ' is-reordering' : ''}`}>
        <span ref={reorder.slotRef} className="home-mix-drop-slot" aria-hidden="true" />
        {movable.map(mix => {
          return (
          <button type="button" className={`home-mix-choice${reorder.draggingKey === mix.key ? ' is-dragging' : ''}`}
            key={mix.key} data-mix-key={mix.key} aria-pressed={selected === mix.key}
            title={t('Drag to reorder. Alt + arrow keys also move the mix.')}
            onPointerDown={event => reorder.onPointerDown(event, mix.key)}
            onDragStart={event => event.preventDefault()} onClick={() => select(mix.key)}
            onContextMenu={event => {
              if (reorder.draggingKey) return event.preventDefault()
              close()
              onMixMenu(event, mix)
            }}>
            <MixThumbnail mix={mix} />
            <span>
              <strong>{heading(mix, t)}</strong>
              <small>{formatCount(mix.tracks.length, 'track', t, lang)}{mixTime(mix)}</small>
            </span>
            {selected === mix.key && <Check size={18} />}
          </button>
          )
        })}
      </div>
      <button type="button" className="btn btn-ghost home-mix-create" onClick={() => { close(); onCreateRule() }}>
        <Plus size={16} />{t('Your rule')}
      </button>
    </Modal>, document.body)
}

function FlowHeart({ track }: { track: Track }) {
  const t = useT()
  const likes = useLikes()
  // Streamed tracks can be recognised by their provider key after a restart.
  useFlowTaste()
  const liked = likes.isLiked(track.id, track)
  const label = t(liked ? 'Remove like' : 'Like')
  return <button type="button" className="tool flow-heart" data-guide="flow-like" title={label}
    aria-label={label} aria-pressed={liked} onClick={() => likes.toggle(track.id, track)}>
    <Heart size={20} fill={liked ? 'currentColor' : 'none'} />
  </button>
}

export default function HomeMixFeature(props: HomeMixFeatureProps) {
  const { mixes, motion, onCreateRule, onOpen, onTrackMenu, onMixMenu, onSectionMenu } = props
  const t = useT()
  const { settings } = useSettings()
  const current = usePlayerField('currentTrack')
  const originals = useFlowOriginals()
  const { navigate } = useNav()
  const artistRequest = useRef(0)
  useEffect(() => () => { artistRequest.current++ }, [])
  const queue = usePlayerField('queue')
  const playing = usePlayerField('isPlaying')
  const shuffle = usePlayerField('shuffle')
  const [selected, select] = useState<string | null>(null)
  const [panel, open] = useState<'mixes' | 'songs' | null>(null)
  const touring = !!useContext(GuideFlowContext)
  const mix = useMemo(() => {
    const key = touring ? 'mix' : selected ?? current?.homeMixKey
    const found = mixes.find(item => item.key === key)
    if (!found && key === 'mix' && current?.homeMixKey === key) {
      return { key, kind: 'flow' as const, title: t('My flow'), description: 'Endless playback', tracks: [] }
    }
    return found ?? mixes[0]
  }, [touring, selected, current, mixes, t])
  const preview = useMemo(() => {
    if (!mix || !shuffle || touring || (mix.kind === 'flow' && current?.homeMixKey === mix.key)) return mix
    return { ...mix, tracks: shuffleMix(mix.tracks, mix.kind === 'flow', settings.soundcloud.flowLocalTracks) }
  }, [mix, shuffle, touring, current?.homeMixKey, settings.soundcloud.flowLocalTracks])
  // Manual edits to the queue should also update the order of the covers.
  const view = useMemo(() => {
    if (!mix || !preview) return null
    const session = playingMix(preview, current, queue)
    const queuedFlow = new Map(queue.filter(entry => entry.flowEntry).map(entry => [entry.flowEntry, entry]))
    const seen = new Set<string>()
    const coverKey = (track: Track) => {
      const key = flowKey(track)
      if (seen.has(key) && track.flowEntry) return track.flowEntry
      seen.add(key)
      return key
    }
    return {
      ...session,
      key: mix.key,
      title: heading(mix, t),
      subtitle: mix.kind === 'artist' ? t('Artist mix')
        : mix.kind === 'custom' ? mix.description || t('Custom mix') : t(mix.description),
      tint: '#b7acff',
      songs: session.tracks.map(track => {
        const cloud = mix.kind === 'flow' && track.source === 'soundcloud'
        const match = cloud && originals ? originalFor(track.externalId) : undefined
        return {
          id: coverKey(track), flowEntry: track.flowEntry, artist: match?.artist || track.artistName || t('Unknown artist'),
          image: track.coverPath, title: match?.title ?? track.title, videoId: track.source === 'youtube' ? track.externalId : null,
          songUrl: cloud ? originalLink(track, queuedFlow.get(track.flowEntry)) : undefined,
          catalogId: cloud && settings.soundcloud.flowMusicBrainz ? track.externalId : undefined,
          original: !!match,
        }
      }),
    }
  }, [mix, preview, current, queue, t, originals, settings.soundcloud.flowMusicBrainz])

  const endless = mix?.kind === 'flow' && !!view?.active
  const pendingNext = useRef<{ entry: string; wheel: boolean } | null>(null)
  useEffect(() => {
    if (!pendingNext.current) return
    if (!endless || !mix || !view || current?.flowEntry !== pendingNext.current.entry) {
      pendingNext.current = null
    } else if (view.index + 1 < view.tracks.length) {
      const { wheel } = pendingNext.current
      pendingNext.current = null
      flowMetrics.navigate(current, wheel ? 'skipCover' : 'skipHome')
      selectMixTrack(mix, view.tracks, view.index + 1, wheel)
    }
  }, [current, endless, mix, view])

  // Don't briefly offer the hourly mix in place of a pending Flow preview.
  const waitingForFlow = !selected && !current?.homeMixKey && mix?.kind !== 'flow'
  if (props.loading && (!view || waitingForFlow)) return <div className="tempo-flow home-flow-loading" aria-busy="true" aria-label={t('Loading…')} />
  if (!view || !mix) return <button type="button" className="btn" onClick={onCreateRule}>
    <Plus size={16} />{t('Your rule')}
  </button>

  function close() { open(null) }
  const choose = (cursor: number, wheel = false) => {
    pendingNext.current = null
    if (endless && cursor >= view.tracks.length && view.index === view.tracks.length - 1) {
      pendingNext.current = current?.flowEntry ? { entry: current.flowEntry, wheel } : null
      return
    }
    const index = wrapped(cursor, view.tracks.length)
    if (view.active && index === view.index) void playerController.toggle()
    else {
      if (endless) flowMetrics.navigate(current, wheel ? 'skipCover' : 'skipHome')
      selectMixTrack(mix, view.tracks, index, wheel)
    }
  }
  const context = (event: MouseEvent, index: number) => onTrackMenu(event, view.tracks[index], view.tracks, index, mix)

  const rated = mix.kind === 'flow' ? view.tracks[view.index] : undefined
  return <>
    <FlowHero mix={view} index={view.index} motion={motion} playing={view.active && playing}
      t={t} Artwork={MixArtwork}
      choose={choose} endless={endless}
      dislike={rated && <button type="button" className="tool flow-down" data-guide="flow-dislike"
        aria-label={t('Dislike')} title={t('Dislike in My flow')} onClick={() => dislikeInFlow(rated, t)}>
        <ThumbsDown size={19} />
      </button>}
      like={rated && <FlowHeart track={rated} />}
      shuffle={() => {
        const source = mix.tracks.length ? mix.tracks : view.tracks
        if (shuffle) playHomeMix(mix, source, Math.floor(Math.random() * source.length))
        else playHomeMix(mix, shuffleMix(source, mix.kind === 'flow', settings.soundcloud.flowLocalTracks))
      }}
      open={open}
      onMixMenu={event => onMixMenu(event, preview ?? mix)}
      onSectionMenu={event => onSectionMenu(event, preview ?? mix)}
      onTrackMenu={context}
      onArtist={mix.kind === 'flow' ? async index => {
        const track = view.tracks[index]
        if (!track?.artistName) return
        const request = ++artistRequest.current
        const sc = track.source === 'soundcloud'
        const queued = sc ? queue[mixQueueIndex(queue, mix.key, track)] : undefined
        const match = sc ? originalFor(track.externalId) : undefined
        const target = await resolveFlowArtistView(match?.artist ?? track.artistName, match?.id ?? (sc ? track.externalId : null),
          match?.uploaderId ?? queued?.artistSourceId)
        if (request === artistRequest.current) navigate(target)
      } : undefined}
    />
    {panel === 'mixes' && <MixPicker {...props} selected={mix.key}
      select={key => { select(key); close() }} close={close} />}
    {panel === 'songs' && mix.kind !== 'flow' && createPortal(
      <Modal open onClose={close} title={view.title} className="home-added">
        <HomeTrackRows tracks={view.tracks} mixIndex={view.active ? view.index : -1}
          onPlay={(_, index) => { choose(index); close() }}
          onTrackMenu={(event, _track, _tracks, index) => context(event, index)} />
        <button type="button" className="btn btn-ghost home-mix-create"
          onClick={() => { close(); onOpen(view.active ? { ...mix, tracks: view.tracks } : mix) }}>
          {t('Open mix page')}<ArrowUpRight size={16} />
        </button>
      </Modal>, document.body)}
  </>
}
