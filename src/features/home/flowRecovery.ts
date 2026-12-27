import type { FlowListen } from './flowLearning'
import type { FlowVote } from './flowTaste'

type Reaction = { row: FlowVote; at: number; value: number; flow?: boolean }
export type RecoveryLevel = 0 | 1 | 2
const windowMs = 15 * 60_000

// Recompute from completed plays so hydration, retries and undoing a dislike
// can't accumulate phantom strikes. Explicit votes override the matching skip.
export function flowRecovery(listens: readonly FlowListen[], reactions: Iterable<Reaction>, liked: ReadonlySet<string>,
  now: number): (at?: number) => RecoveryLevel {
  const cutoff = now - windowMs
  const actions = [...reactions].filter(item => item.flow && item.at > cutoff && item.at <= now)
  const voted = new Set(actions.map(item => item.row.key))
  const events = actions.map(item => ({ ...item, flow: true }))
  for (const item of listens) {
    if (item.until <= cutoff || item.until > now || item.skim || voted.has(item.key)) continue
    const flow = !!(item.inFlow || item.exposure)
    // An early skip of a favourite is ambiguous. It cannot start a rescue.
    const value = item.value < 0 && liked.has(item.key) ? 0 : item.value
    events.push({ row: item.row, at: item.until, value, flow })
  }
  const rejected = new Set<string>()
  let level: RecoveryLevel = 0
  let expires = 0
  for (const event of events.sort((a, b) => a.at - b.at)) {
    if (!event.flow || event.value >= 0) {
      rejected.clear()
      if (!event.flow || (level === 1 && event.value > 0)) level = 0
      else if (level && event.value > 0) level = 1
      continue
    }
    const key = event.row.group || event.row.key
    if (rejected.has(key)) continue
    rejected.add(key)
    if (rejected.size >= 3) {
      level = 2
      expires = event.at + windowMs
    }
  }
  return (at = Date.now()) => at < expires ? level : 0
}
