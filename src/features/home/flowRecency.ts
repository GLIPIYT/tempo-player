import type { UnifiedTrack } from '../../types/models'
import { getKnownSoundCloudTrack } from '../../soundcloud/cacheMetadata'
import { flowKey, flowVote, type FlowInput, type FlowVote } from './flowTaste'
import { FlowCopies } from './flowCopies'
import { flowMetrics } from './flowMetrics'

// A fingerprint can finish after a queue was built or restored. Restrict
// repairs to the generated tail. Never move a manual addition or the cursor.
export function uniqueFlowTail(queue: UnifiedTrack[], index: number, group: (key: string) => string) {
  if (index < 0 || index >= queue.length - 1 || queue.length - index - 1 > 64) return
  const tail = queue.slice(index + 1)
  if (tail.some(entry => entry.homeMixKey !== 'mix' || !entry.flowEntry)) return
  const seen = new Set<string>()
  const copies = new FlowCopies<boolean>()
  function keep(entry: UnifiedTrack) {
    const key = group(flowKey(entry))
    const family = group(entry.provenance?.recordingGroup ?? key)
    const row = flowVote(entry)
    const duplicate = seen.has(key) || seen.has(family) || copies.find(row)
    seen.add(key)
    seen.add(family)
    if (!duplicate) copies.add(row, true)
    return !duplicate
  }
  for (const entry of queue.slice(Math.max(0, index - 63), index + 1)) keep(entry)
  const result = tail.filter(entry => {
    if (keep(entry)) return true
    flowMetrics.mark('duplicatesExcluded', flowKey(entry))
    return false
  })
  return result.length < tail.length ? result : undefined
}

// A cached copy, a playlist entry and a related result can all refer to the
// same recording. Apply one exclusion window before dividing them into slots.
export function recentRecordings(history: FlowVote[], queue: UnifiedTrack[], group: (key: string) => string) {
  const keys = new Set<string>()
  const copies = new FlowCopies<boolean>()
  for (const row of [...history, ...queue.map(flowVote)]) {
    keys.add(row.key)
    keys.add(group(row.key))
    if (row.group) keys.add(group(row.group))
    if (!row.seconds) continue
    copies.add(row, true)
    // The queue may show the uploader, while the catalog knows the artist.
    // Keep both credits, still requiring a matching version and duration.
    if (row.key.startsWith('soundcloud:')) {
      const sc = getKnownSoundCloudTrack(row.key.slice('soundcloud:'.length))
      if (sc && (sc.isrc || sc.metadataArtist && sc.metadataArtist !== row.artist)) copies.add(flowVote(sc), true)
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
    const match = !!copies.find(flowVote(track))
    if (match) flowMetrics.mark('duplicatesExcluded', id)
    matches.set(track, match)
    return match
  }
}
