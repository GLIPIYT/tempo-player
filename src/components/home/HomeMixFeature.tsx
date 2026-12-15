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
import { mixTracksToUnified } from '../../utils/unified'
import Cover from '../common/Cover'
import Modal from '../common/Modal'
import { useMixReorder } from './useMixReorder'
import FlowHero from './flow/FlowHero'
import { wrapped } from './flow/songs'
import type { ArtworkProps } from './flow/CoverWheel'
import { playingMix, shuffleMix } from './flow/mixOrder'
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

export function playHomeMix(mix: HourMix, tracks = mix.tracks, index = 0) {
  if (!tracks.length) return
  playerController.playTracks(mixTracksToUnified(tracks, mix.key), index)
}

const MixArtwork = memo(function MixArtwork({ item, active }: ArtworkProps) {
  return <Cover path={item.image} label={item.title} youtubeVideoId={item.videoId} size={172}
    loading={active ? 'eager' : 'lazy'} fetchPriority={active ? 'high' : 'low'} thumbnailOnly readable />
})

function heading(mix: HourMix, t: (key: string) => string) {
  return mix.kind === 'hour' ? t('My flow') : mix.title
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
  const reorder = useMixReorder(mixes.map(mix => mix.key), onReorder, window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  return createPortal(
    <Modal open onClose={close} title={t('Mixes')} className="home-mix-picker">
      <div ref={reorder.railRef} {...reorder.railHandlers} role="group" aria-label={t('Choose a mix')}
        className={`home-mix-items${reorder.draggingKey ? ' is-reordering' : ''}`}>
        <span ref={reorder.slotRef} className="home-mix-drop-slot" aria-hidden="true" />
        {mixes.map(mix => (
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
            <Cover path={mix.tracks.find(track => track.coverPath)?.coverPath} label={mix.title} size={42} thumbnailOnly />
            <span>
              <strong>{heading(mix, t)}</strong>
              <small>{formatCount(mix.tracks.length, 'track', t, lang)}{mixTime(mix)}</small>
            </span>
            {selected === mix.key && <Check size={18} />}
          </button>
        ))}
      </div>
      <button type="button" className="btn btn-ghost home-mix-create" onClick={() => { close(); onCreateRule() }}>
        <Plus size={16} />{t('Your rule')}
      </button>
    </Modal>, document.body)
}

export default function HomeMixFeature(props: HomeMixFeatureProps) {
  const { mixes, motion, onCreateRule, onOpen, onTrackMenu, onMixMenu, onSectionMenu } = props
  const t = useT()
  const current = usePlayerField('currentTrack')
  const playing = usePlayerField('isPlaying')
  const shuffle = usePlayerField('shuffle')
  const [selected, select] = useState<string | null>(null)
  const [panel, open] = useState<'mixes' | 'songs' | null>(null)
  const mix = mixes.find(item => item.key === (selected ?? current?.homeMixKey)) ?? mixes[0]
  // Subscribe to changes of song and shuffle only, never the playback clock.
  const view = useMemo(() => {
    if (!mix) return null
    const session = playingMix(mix, current, playerController.getSnapshot().queue)
    return {
      ...session,
      shuffle,
      title: heading(mix, t),
      subtitle: mix.kind === 'hour' ? t('Music for this hour') : mix.kind === 'artist' ? t('Artist mix')
        : mix.kind === 'custom' ? mix.description || t('Custom mix') : t(mix.description),
      tint: '#b7acff',
      songs: session.tracks.map(track => ({
        id: track.source + ':' + track.id, artist: track.artistName || t('Unknown artist'),
        image: track.coverPath, title: track.title, videoId: track.source === 'youtube' ? track.externalId : null,
      })),
    }
  }, [mix, current, t, shuffle])

  if (!view && props.loading) return <div className="tempo-flow home-flow-loading" aria-busy="true" aria-label={t('Loading…')} />
  if (!view || !mix) return <button type="button" className="btn" onClick={onCreateRule}>
    <Plus size={16} />{t('Your rule')}
  </button>

  function close() { open(null) }
  const choose = (cursor: number) => {
    const index = wrapped(cursor, view.tracks.length)
    if (view.active && index === view.index) void playerController.toggle()
    else playHomeMix(mix, view.tracks, index)
  }
  const context = (event: MouseEvent, index: number) => onTrackMenu(event, view.tracks[index], view.tracks, index, mix)

  return <>
    <FlowHero mix={view} index={view.index} motion={motion} playing={view.active && playing}
      t={t} Artwork={MixArtwork}
      choose={choose}
      shuffle={() => {
        if (view.shuffle) playHomeMix(mix, mix.tracks, Math.floor(Math.random() * mix.tracks.length))
        else playHomeMix(mix, shuffleMix(view.tracks))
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
          onClick={() => { close(); onOpen({ ...mix, tracks: view.tracks }) }}>
          {t('Open mix page')}<ArrowUpRight size={16} />
        </button>
      </Modal>, document.body)}
  </>
}
