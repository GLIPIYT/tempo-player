import { flowContentReason } from './flowContent'
import { flowMetrics } from './flowMetrics'
import { flowKey, flowVote, type FlowInput, type FlowTaste } from './flowTaste'

// Only automatic Flow entries pass this gate. A content classification
// must never become a dislike or restrict search and manual playback.
export function eligibleForFlow(track: FlowInput, taste?: FlowTaste, group?: string) {
  if (taste?.isBlocked(track, group)) return false
  const reason = taste ? taste.contentReason(track) : flowContentReason(flowVote(track))
  if (!reason) return true
  flowMetrics.filtered(reason, flowKey(track))
  return false
}
