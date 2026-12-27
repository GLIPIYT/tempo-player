import { DAY } from '../recommendations/listeningSignals'
import type { LikeAdjustment } from '../recommendations/likeSignals'
import { listeningLinks, type PlaylistLinks } from './flowConnections'
import type { FlowListen } from './flowLearning'
import { voteTraits, type FlowArtist, type FlowVote } from './flowTaste'
import { artistHistory } from './flowOpenness'

const MINUTE = 60_000
const SESSION_GAP = 25 * MINUTE
const SESSION_SIZE = 8
type Weights = Map<string, number>
type Reaction = { row: FlowVote; at: number; value: number }

// Each axis is bounded independently so an artist with a lot of tags cannot
// take over the session. A missing genre or tempo contributes nothing.
function styleProfile(anchors: ReadonlyMap<FlowVote, number>, skimmed?: ReadonlySet<FlowVote>) {
  const weights: Weights = new Map()
  function add(feature: string, value: number) {
    weights.set(feature, (weights.get(feature) ?? 0) + value)
  }
  for (const [row, strength] of anchors) {
    const t = voteTraits(row)
    if (t.artists[0]) add('a:' + t.artists[0], strength)
    // Several quick wheel selections are weaker evidence about an entire
    // style than a deliberate skip. Keep the track and artist signals intact.
    const value = skimmed?.has(row) ? strength * .25 : strength
    for (const genre of t.genres) add('g:' + genre, value / t.genres.length)
    for (const tag of t.tags) add('t:' + tag, value / Math.sqrt(t.tags.length))
    for (const version of t.versions) add('v:' + version, value / t.versions.length)
    if (t.tempo != null) {
      for (const i of [-1, 0, 1]) add('b:' + (t.tempo + i), value * (i === 0 ? 1 : .45))
    }
  }
  const affinity = (key: string) => {
    const value = weights.get(key) ?? 0
    return value / (1 + Math.abs(value))
  }
  return (row: FlowVote) => {
    const t = voteTraits(row)
    const genre = t.genres.reduce((sum, g) => sum + affinity('g:' + g), 0) / Math.max(1, t.genres.length)
    const tags = t.tags.reduce((sum, tag) => sum + affinity('t:' + tag), 0) / Math.sqrt(Math.max(1, t.tags.length))
    const edit = t.versions.reduce((sum, v) => sum + affinity('v:' + v), 0) / Math.max(1, t.versions.length)
    const tempo = t.tempo == null ? 0 : affinity('b:' + t.tempo)
    return genre * .85 + Math.max(-.55, Math.min(.55, tags * .65)) + edit * .55
      + tempo * .35 + affinity('a:' + t.artists[0]) * .45
  }
}

// Listens are newest first. Score changes without a timer when a new batch
// is requested after an idle period, even if the player stayed open.
export function flowContext(listens: readonly FlowListen[], playlists: PlaylistLinks,
  reactions: Iterable<Reaction>, now: number, dislikes: readonly FlowVote[], likes: Iterable<FlowVote>,
  artists: readonly FlowArtist[], adjustments: ReadonlyMap<string, LikeAdjustment> = new Map()) {
  const recent = new Map<FlowVote, number>()
  const exact: Weights = new Map()
  const weekly = new Map<FlowVote, number>()
  const selection = new Set<string>()
  const actions = [...reactions].filter(item => now - item.at < SESSION_GAP).map(item =>
    item.value > 0 ? { ...item, value: item.value * (adjustments.get(item.row.key)?.weight ?? 1) } : item)
  // An explicit favourite followed by Next is still a favourite.
  const rated = new Set(actions.map(e => e.row.key))
  const timeline = [
    ...actions.map(e => ({ ...e, until: e.at, quickSkip: false })),
    ...listens.slice(0, 32).filter(e => !rated.has(e.key))
      .map(e => ({ ...e, value: e.value * (e.manual ? 3 : 2.4),
        quickSkip: !e.skim && e.value < 0 && e.until - e.at <= 12_000 })),
  ].sort((a, b) => b.until - a.until)
  const latest = timeline[0]?.until ?? 0
  const skimmed = new Set<FlowVote>()
  const streak: FlowVote[] = []
  let cursor = now
  for (const item of timeline) {
    if (cursor - item.until >= SESSION_GAP || now - item.until > 60 * MINUTE || recent.size >= SESSION_SIZE) break
    if (cursor - item.until > 12_000) streak.length = 0
    cursor = item.at
    const row = item.row
    const key = voteTraits(row).recording ?? row.group ?? row.key
    if (selection.has(key)) continue
    selection.add(key)
    // Explicit reactions end a run. Wheel gestures already have a lower
    // weight, so they should not take a second discount here.
    if (item.quickSkip) {
      streak.push(row)
      if (streak.length === 3) streak.forEach(entry => skimmed.add(entry))
      else if (streak.length > 3) skimmed.add(row)
    } else streak.length = 0
    const strength = item.value * Math.pow(.79, recent.size) * Math.exp(-(latest - item.until) / (30 * MINUTE))
    recent.set(row, strength)
    exact.set(row.key, strength)
  }
  // Keep the last week's interests quieter than the current session.
  // Only successful listens on distinct recordings contribute here.
  selection.clear()
  for (const item of listens) {
    if (now - item.at > 7 * DAY || weekly.size >= 48) break
    if (item.value <= 0) continue
    const key = voteTraits(item.row).recording ?? item.row.group ?? item.key
    if (selection.has(key)) continue
    selection.add(key)
    weekly.set(item.row, item.value * Math.exp(-(now - item.at) / (3 * DAY)))
  }
  const recentStyle = styleProfile(recent, skimmed)
  const weekStyle = styleProfile(weekly)
  const fromList = playlists.activate(recent)
  const weekList = playlists.activate(weekly)
  const fromHistory = listeningLinks(listens, recent)
  const history = artistHistory(listens, now, dislikes, likes, artists, adjustments)
  const languageHistory = listens.slice(0, 192).filter(item => item.value && now - item.at <= 30 * DAY)
  // Siblings from a recommendation seed can help immediately, even before
  // the user has made playlists. Do not equate this with liking the seed.
  const branches: Weights = new Map()
  for (const [row, value] of recent) {
    const parents = row.seedIds?.filter(key => key !== row.key)
    if (!parents?.length) continue
    for (const key of parents) branches.set(key, (branches.get(key) ?? 0) + value / parents.length)
  }
  const cache = new WeakMap<FlowVote, { session: number; week: number; link: number; weekLink: number }>()
  function fade(at: number) {
    const idle = Math.max(0, at - latest)
    return idle >= SESSION_GAP ? 0 : Math.exp(-idle / (18 * MINUTE))
  }
  function parts(row: FlowVote, at: number) {
    let scores = cache.get(row)
    if (!scores) {
      const neighbour = fromHistory.get(voteTraits(row).artists[0]) ?? 0
      scores = {
        session: recentStyle(row) + (exact.get(row.key) ?? 0) * .35,
        link: fromList(row) + neighbour,
        week: weekStyle(row),
        weekLink: weekList(row),
      }
      cache.set(row, scores)
    }
    const age = Math.max(0, at - now)
    const weeklyFade = age < 7 * DAY ? Math.exp(-age / (3 * DAY)) : 0
    const week = Math.max(-.35, Math.min(.35, (scores.week + scores.weekLink) * .38)) * weeklyFade
    const session = (scores.session + scores.link) * fade(at)
    return { session, links: scores.link * fade(at) + scores.weekLink * .38 * weeklyFade,
      score: Math.max(-1.3, Math.min(1.45, session + week)) }
  }
  function branch(seeds: readonly string[], at = Date.now()) {
    if (!seeds.length || !recent.size) return 0
    const weight = fade(at)
    if (!weight) return 0
    const sum = seeds.reduce((total, key) => total + (exact.get(key) ?? 0) * .65
      + (branches.get(key) ?? 0) * .45, 0) / Math.sqrt(seeds.length)
    return Math.max(-.7, Math.min(.6, sum)) * weight
  }
  function* soundVotes(at = Date.now()): Generator<[string, number]> {
    const weight = fade(at)
    if (!weight) return
    for (const [key, strength] of exact) yield [key, Math.max(-.55, Math.min(1, strength)) * weight]
  }
  return {
    score: (row: FlowVote, at = Date.now()) => parts(row, at).score,
    impact: (row: FlowVote) => parts(row, Date.now()), branch, soundVotes, adjustments, languageHistory, ...history,
    vote: (key: string) => (exact.get(key) ?? 0) * fade(Date.now()),
  }
}

export type FlowContext = ReturnType<typeof flowContext>
