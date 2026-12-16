import type { UnifiedTrack } from '../../types/models'
import { flowKey, flowVote, voteTraits, type FlowInput, type FlowVote } from './flowTaste'

// A cached copy, a playlist entry and a related result can all refer to the
// same recording. Apply one exclusion window before dividing them into slots.
export function recentRecordings(history: FlowVote[], queue: UnifiedTrack[], group: (key: string) => string) {
  const keys = new Set<string>()
  const lengths = new Map<string, number[]>()
  for (const row of [...history, ...queue.map(flowVote)]) {
    keys.add(row.key)
    keys.add(group(row.key))
    if (row.group) keys.add(group(row.group))
    if (!row.seconds) continue
    const name = voteTraits(row).recording
    if (!name) continue
    const durations = lengths.get(name) ?? []
    durations.push(row.seconds)
    lengths.set(name, durations)
  }
  return (track: FlowInput, recordingGroup?: string) => {
    if (!keys.size) return false
    const id = flowKey(track)
    if (keys.has(id) || keys.has(group(id)) || (recordingGroup && keys.has(group(recordingGroup)))) return true
    // Alternate uploads may arrive before the audio fingerprint is available.
    // Match artist, version and duration as well as the normalized title.
    const row = flowVote(track)
    const name = voteTraits(row).recording
    const seconds = row.seconds
    return !!(name && seconds && lengths.get(name)?.some(value =>
      Math.abs(seconds - value) <= Math.max(3, Math.min(seconds, value) * .018)))
  }
}
