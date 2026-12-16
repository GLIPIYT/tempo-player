import { memo, useMemo, useState, type MouseEvent } from 'react'
import { ArrowUpRight, Check, Plus } from 'lucide-react'
import { createPortal } from 'react-dom'
import type { Track } from '../../types/models'
import { resolveLang, useT } from '../../i18n'
import { formatCount } from '../../i18n/count'
import { fmtTime } from '../../utils/format'
import { HomeTrackRows } from './HomeTrackRows'
import { useSettings } from '../../state/settings'
import type { HourMix } from '../../utils/hourMixes'
import { playerController } from '../../player/controller'
import { usePlayerField } from '../../player/usePlayer'
import { playHomeMix, selectMixTrack } from '../../features/home/mixPlayback'
import Cover from '../common/Cover'
import Modal from '../common/Modal'
import { useMixReorder } from './useMixReorder'
import FlowHero from './flow/FlowHero'
import { wrapped } from './flow/songs'
import type { ArtworkProps } from './flow/CoverWheel'
import { playingMix, shuffleMix } from '../../features/home/mixOrder'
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
          <Cover path={flow.tracks[0]?.coverPath} label={flow.title} size={42} thumbnailOnly
            youtubeVideoId={flow.tracks[0]?.source === 'youtube' ? flow.tracks[0].externalId : null} />
          <span><strong>{flow.title}</strong><small>{t(flow.description)}</small></span>
          {selected === flow.key && <Check size={18} />}
        </button>
      </div>}
      <div ref={reorder.railRef} {...reorder.railHandlers} role="group" aria-label={t('Choose a mix')}
        className={`home-mix-items${reorder.draggingKey ? ' is-reordering' : ''}`}>
        <span ref={reorder.slotRef} className="home-mix-drop-slot" aria-hidden="true" />
        {movable.map(mix => {
          const art = mix.tracks.find(track => track.coverPath || track.source === 'youtube')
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
            <Cover path={art?.coverPath} label={mix.title} size={42} thumbnailOnly
              youtubeVideoId={art?.source === 'youtube' ? art.externalId : null} />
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

export default function HomeMixFeature(props: HomeMixFeatureProps) {
  const { mixes, motion, onCreateRule, onOpen, onTrackMenu, onMixMenu, onSectionMenu } = props
  const t = useT()
  const { settings } = useSettings()
  const current = usePlayerField('currentTrack')
  const queue = usePlayerField('queue')
  const playing = usePlayerField('isPlaying')
  const shuffle = usePlayerField('shuffle')
  const [selected, select] = useState<string | null>(null)
  const [panel, open] = useState<'mixes' | 'songs' | null>(null)
  const mix = useMemo(() => {
    const key = selected ?? current?.homeMixKey
    const found = mixes.find(item => item.key === key)
    if (!found && key === 'mix' && current?.homeMixKey === key) {
      return { key, kind: 'flow' as const, title: t('My flow'), description: 'Endless playback', tracks: [] }
    }
    return found ?? mixes[0]
  }, [selected, current, mixes, t])
  // Manual edits to the queue should also update the order of the covers.
  const view = useMemo(() => {
    if (!mix) return null
    const session = playingMix(mix, current, queue)
    const seen = new Set<string>()
    const coverKey = (track: Track) => {
      const key = track.source + ':' + track.id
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
      songs: session.tracks.map(track => ({
        id: coverKey(track), artist: track.artistName || t('Unknown artist'),
        image: track.coverPath, title: track.title, videoId: track.source === 'youtube' ? track.externalId : null,
      })),
    }
  }, [mix, current, queue, t])

  if (!view && props.loading) return <div className="tempo-flow home-flow-loading" aria-busy="true" aria-label={t('Loading…')} />
  if (!view || !mix) return <button type="button" className="btn" onClick={onCreateRule}>
    <Plus size={16} />{t('Your rule')}
  </button>

  function close() { open(null) }
  const choose = (cursor: number) => {
    const index = wrapped(cursor, view.tracks.length)
    if (view.active && index === view.index) void playerController.toggle()
    else selectMixTrack(mix, view.tracks, index)
  }
  const context = (event: MouseEvent, index: number) => onTrackMenu(event, view.tracks[index], view.tracks, index, mix)

  return <>
    <FlowHero mix={view} index={view.index} motion={motion} playing={view.active && playing}
      t={t} Artwork={MixArtwork}
      choose={choose}
      shuffle={() => {
        const source = mix.tracks.length ? mix.tracks : view.tracks
        if (shuffle) playHomeMix(mix, source, Math.floor(Math.random() * source.length))
        else playHomeMix(mix, shuffleMix(source, mix.kind === 'flow', settings.soundcloud.flowLocalTracks))
      }}
      open={open}
      onMixMenu={event => onMixMenu(event, mix)}
      onSectionMenu={event => onSectionMenu(event, mix)}
      onTrackMenu={context}
    />
    {panel === 'mixes' && <MixPicker {...props} selected={mix.key}
      select={key => { select(key); close() }} close={close} />}
    {panel === 'songs' && createPortal(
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
