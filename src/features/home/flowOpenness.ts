import { DAY } from '../recommendations/listeningSignals'
import type { LikeAdjustment } from '../recommendations/likeSignals'
import type { FlowListen } from './flowLearning'
import { flowArtistName, voteTraits, type FlowArtist, type FlowVote } from './flowTaste'

// Keep the classification made at selection time through queue restoration
// and the native listening log. Older builds labelled only promoted picks.
export function artistExposure(id?: string) {
  if (!id?.startsWith('flow:')) return
  if (id.endsWith(':discovery')) return 'new'
  if (id.endsWith(':known')) return 'known'
  return 'legacy'
}

const WEEK = 7 * DAY
type Response = { at: number; value: number }

// The history is newest first. Count the first encounter with each artist,
// including organic recommendations outside reserved discovery positions.
export function artistHistory(listens: readonly FlowListen[], now: number, dislikes: readonly FlowVote[],
  likes: Iterable<FlowVote>, artists: readonly FlowArtist[], adjustments: ReadonlyMap<string, LikeAdjustment> = new Map()) {
  const supported = new Set(artists.map(item => flowArtistName(item.name)).filter(Boolean))
  const familiar = new Set(supported)
  const liked = new Set<string>()
  for (const row of likes) {
    liked.add(row.key)
    const name = voteTraits(row).artists[0]
    if (!name) continue
    familiar.add(name)
    if ((adjustments.get(row.key)?.weight ?? 1) >= .55) supported.add(name)
  }
  const responses = new Map<string, Response>()
  for (let i = listens.length - 1; i >= 0; i--) {
    const item = listens[i]
    const name = voteTraits(item.row).artists[0]
    if (!name) continue
    // Infer a first encounter only for old flow entries with no explicit
    // classification. Playing a song from search never counts as discovery.
    const first = item.exposure === 'new' || (item.exposure === 'legacy' && !familiar.has(name))
    if (first && now - item.at < WEEK && !responses.has(name)) {
      const adjustment = adjustments.get(item.key)
      // Saving the current discovery and skipping it is a weak endorsement.
      // An old favourite skipped on a new play is not another positive vote.
      const value = !liked.has(item.key) ? item.value
        : item.value < 0 && adjustment && adjustment.pairedAt !== item.at ? item.value * .5
        : .4 * (adjustment?.weight ?? 1)
      responses.set(name, { at: item.at, value })
    }
    familiar.add(name)
    if (item.value > 0) supported.add(name)
  }
  // An explicit dislike can remove the track before a skip is recorded.
  // It replaces any skip by this artist, and undo removes it on the next publish.
  for (const row of dislikes) {
    const at = row.discoveryAt
    if (!at || !Number.isFinite(at) || at > now || now - at >= WEEK) continue
    const name = voteTraits(row).artists[0]
    if (name && (responses.get(name)?.at ?? 0) <= at) responses.set(name, { at, value: -1.35 })
  }
  const recent = [...responses.values()].sort((a, b) => b.at - a.at).slice(0, 8)
  // Two full listens move the target from six to four. One early skip
  // usually adds one position, a dislike three. Older reactions decay.
  const response = recent.reduce((sum, item, i) => sum + item.value * Math.pow(.92, i)
    * Math.exp(-Math.max(0, now - item.at) / (3 * DAY)), 0)
  return { familiar, supported, discoveryInterval: Math.max(4, Math.min(12, 6 - Math.round(response * 2.4))) }
}
