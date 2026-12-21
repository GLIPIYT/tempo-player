import type { UnifiedTrack } from '../../types/models'
import { getKnownSoundCloudTrack } from '../../soundcloud/cacheMetadata'
import { flowKey, flowVote, voteTraits, type FlowInput, type FlowVote } from './flowTaste'

// A cached copy, a playlist entry and a related result can all refer to the
// same recording. Apply one exclusion window before dividing them into slots.
export function recentRecordings(history: FlowVote[], queue: UnifiedTrack[], group: (key: string) => string) {
  const keys = new Set<string>()
  const lengths = new Map<string, number[]>()
  function add(name: string | null, seconds: number) {
    if (!name) return
    const durations = lengths.get(name) ?? []
    durations.push(seconds)
    lengths.set(name, durations)
  }
  for (const row of [...history, ...queue.map(flowVote)]) {
    keys.add(row.key)
    keys.add(group(row.key))
    if (row.group) keys.add(group(row.group))
    if (!row.seconds) continue
    const name = voteTraits(row).recording
    add(name, row.seconds)
    // The queue may show the uploader, while the catalog knows the artist.
    // Keep both credits, still requiring a matching version and duration.
    if (row.key.startsWith('soundcloud:')) {
      const sc = getKnownSoundCloudTrack(row.key.slice('soundcloud:'.length))
      if (sc?.metadataArtist && sc.metadataArtist !== row.artist) {
        const credit = voteTraits(flowVote(sc)).recording
        if (credit !== name) add(credit, row.seconds)
      }
    }
  }
  const matches = new WeakMap<FlowInput, boolean>()
  return (track: FlowInput, recordingGroup?: string) => {
    if (!keys.size) return false
    const id = flowKey(track)
    if (keys.has(id) || keys.has(group(id)) || (recordingGroup && keys.has(group(recordingGroup)))) return true
    // Alternate uploads may arrive before the audio fingerprint is available.
    // Match artist, version and duration as well as the normalized title.
    const known = matches.get(track)
    if (known !== undefined) return known
    const row = flowVote(track)
    const name = voteTraits(row).recording
    const seconds = row.seconds
    const match = !!(name && seconds && lengths.get(name)?.some(value =>
      Math.abs(seconds - value) <= Math.max(3, Math.min(seconds, value) * .018)))
    matches.set(track, match)
    return match
  }
}
