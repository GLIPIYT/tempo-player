import type { Track, UnifiedTrack } from '../../types/models'
import './trackNumber.css'

export function isCurrent(song: Track, current: UnifiedTrack | null) {
  return current?.source === song.source && (current.dbId === song.id ||
    current.sourceId === (song.source === 'local' ? String(song.id) : song.externalId))
}

export default function TrackNumber({ index, active }: { index: number; active: boolean }) {
  return active
    ? <span className="track-levels" aria-hidden="true"><i /><i /><i /></span>
    : <span className="tl-num">{index + 1}</span>
}
