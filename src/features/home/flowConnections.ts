import type { RecommendationContext } from '../recommendations/types'
import type { FlowListen } from './flowLearning'
import { voteTraits, type FlowVote } from './flowTaste'

type Groups = NonNullable<RecommendationContext['flowPlaylists']>
type Membership = Map<string, number[]>

function add(index: Membership, key: string, group: number) {
  const ids = index.get(key)
  if (!ids) index.set(key, [group])
  else if (ids.at(-1) !== group) ids.push(group)
}

// Store memberships, not all combinations of songs. Identical context
// refreshes reuse the index without reparsing titles or artists.
export class PlaylistLinks {
  private readonly tracks: Membership = new Map()
  private readonly artists: Membership = new Map()
  constructor(private readonly groups: Groups = []) {}

  async updated(groups: Groups) {
    if (groups.length === this.groups.length && groups.every((list, i) => {
      const old = this.groups[i]
      return old.length === list.length && list.every(([key, artist, title], j) =>
        key === old[j][0] && artist === old[j][1] && title === old[j][2])
    })) return this
    // Keep the old index usable during a refresh. Parsing a full library in
    // one task can otherwise stall the wheel at startup or after an edit.
    const next = new PlaylistLinks(groups)
    let slice = performance.now()
    for (const [i, list] of groups.entries()) {
      for (const [key, artist, title] of list) {
        add(next.tracks, key, i)
        const info = voteTraits({ key, title, artist, seconds: null, genre: null })
        if (info.recording) add(next.tracks, info.recording, i)
        if (info.artists[0]) add(next.artists, info.artists[0], i)
        if (performance.now() - slice >= 5) {
          await new Promise<void>(resolve => setTimeout(resolve, 0))
          slice = performance.now()
        }
      }
    }
    return next
  }

  private matches(row: FlowVote) {
    const info = voteTraits(row)
    const exact = this.tracks.get(row.key) ?? (info.recording && this.tracks.get(info.recording))
    return exact ? { ids: exact, weight: 1 } : { ids: this.artists.get(info.artists[0]), weight: .45 }
  }

  activate(anchors: ReadonlyMap<FlowVote, number>) {
    const active = new Map<number, number>()
    for (const [row, strength] of anchors) {
      if (strength <= 0) continue
      const { ids, weight } = this.matches(row)
      if (!ids) continue
      for (const id of ids) {
        // A short, specific list is a stronger connection than a catch-all.
        const specificity = Math.min(1, Math.sqrt(18 / this.groups[id].length))
        const signal = strength * weight * specificity / Math.sqrt(ids.length)
        active.set(id, Math.min(1.25, (active.get(id) ?? 0) + signal))
      }
    }
    return (row: FlowVote) => {
      if (!active.size) return 0
      const { ids, weight } = this.matches(row)
      let strongest = 0
      if (ids) for (const id of ids) strongest = Math.max(strongest, active.get(id) ?? 0)
      return strongest * weight
    }
  }
}

// Only look for neighbours of the active artists. Require co-listening on
// two different days, not consecutive entries of the same playlist on loop.
export function listeningLinks(listens: readonly FlowListen[], anchors: ReadonlyMap<FlowVote, number>) {
  const active = new Map<string, number>()
  for (const [row, strength] of anchors) {
    const artist = voteTraits(row).artists[0]
    if (artist && strength > 0) active.set(artist, Math.max(active.get(artist) ?? 0, strength))
  }
  const bonuses = new Map<string, number>()
  if (!active.size) return bonuses
  const pairs = new Map<string, { day: number; count: number }>()
  function connect(a: string, b: string, day: number) {
    const strength = active.get(a)
    if (!strength) return
    const pair = a + '/' + b
    const seen = pairs.get(pair)
    if (!seen) { pairs.set(pair, { day, count: 1 }); return }
    if (seen.day === day) return
    seen.day = day
    seen.count++
    bonuses.set(b, Math.max(bonuses.get(b) ?? 0, strength * Math.min(.95, .35 + seen.count * .12)))
  }
  for (let i = 1; i < listens.length; i++) {
    const newer = listens[i - 1], older = listens[i]
    if (newer.value <= 0 || older.value <= 0 || newer.at - older.until > 12 * 60_000
      || (newer.playlist && newer.playlist === older.playlist)) continue
    const a = voteTraits(newer.row).artists[0], b = voteTraits(older.row).artists[0]
    if (!a || !b || a === b) continue
    connect(a, b, newer.day)
    connect(b, a, newer.day)
  }
  return bonuses
}
