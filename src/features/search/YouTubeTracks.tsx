import { memo, type MouseEvent } from 'react'
import { ExternalLink, Play } from 'lucide-react'
import { openContextMenu } from '../../components/common/ContextMenu'
import ScArtwork, { Spinner } from '../../components/common/ScArtwork'
import { toast } from '../../components/common/Toast'
import TrackNumber from '../../components/common/TrackNumber'
import { useT } from '../../i18n'
import { usePlayerActions, usePlayerField } from '../../player'
import { ytHitToUnified } from '../../providers/youtubeProvider'
import type { YtSearchHit } from '../../types/models'
import { openExternalUrl } from '../../utils/externalLinks'
import { fmtTime } from '../../utils/format'

export const YouTubeTracks = memo(function YouTubeTracks({ hits, pending, limit }: {
  hits: YtSearchHit[]; pending: ReadonlySet<string>; limit: number
}) {
  const t = useT()
  const player = usePlayerActions()
  const current = usePlayerField('currentTrack')
  const playing = usePlayerField('isPlaying')
  const currentId = current?.source === 'youtube' ? current.sourceId : null
  const openYouTube = (hit: YtSearchHit) => {
    void openExternalUrl(hit.url).catch(() => toast.show(t('Could not open external link'), 'error'))
  }

  const openYouTubeTrackMenu = (event: MouseEvent, hit: YtSearchHit) => {
    event.preventDefault()
    event.stopPropagation()
    const track = ytHitToUnified(hit)
    openContextMenu({
      x: event.clientX,
      y: event.clientY,
      title: track.title,
      track,
      items: [
        { id: 'play', icon: <Play size={13} />, label: t('Play now'), onSelect: () => player.playTracks([track], 0) },
        { id: 'external', icon: <ExternalLink size={13} />, label: t('Open on YouTube'), onSelect: () => openYouTube(hit) },
      ],
    })
  }

  return <div className="sc-list">{hits.slice(0, limit).map((hit, index) =>
    <div key={hit.id} className="sc-row" data-current={currentId === hit.id} onContextMenu={event => openYouTubeTrackMenu(event, hit)}>
      <button className="search-track" onClick={() => player.playTracks([ytHitToUnified(hit)], 0)}>
        <TrackNumber index={index} active={playing && currentId === hit.id} />
        <ScArtwork url={hit.thumbnailUrl} title={hit.title} loading="lazy" />
        <span className="sc-meta">
          <span className="sc-title">{hit.title}</span>
          <span className="sc-artist">{pending.has(hit.id) ? <Spinner size={10} /> : hit.artist || hit.album || ''}</span>
        </span>
        <span className="sc-duration">{hit.durationMs > 0 ? fmtTime(hit.durationMs / 1000) : '—'}</span>
      </button>
      <button className="icon-btn sc-open" aria-label={t('Open on YouTube')} onClick={() => openYouTube(hit)}>
        <ExternalLink size={14} />
      </button>
    </div>)}</div>
})
