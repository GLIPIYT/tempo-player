import { DAY } from '../recommendations/listeningSignals'
import type { FlowListen } from './flowLearning'
import { voteTraits, type FlowVote } from './flowTaste'
import { trackMood, type FlowAudioRead, type FlowMood } from './flowTransitions'

const WEEK = 7 * DAY
type SeedMemory = {
  (seeds: readonly string[], candidate?: FlowVote, read?: FlowAudioRead): number
  sourceFit?: (seeds: readonly string[], candidate: FlowVote, read?: FlowAudioRead) => number | undefined
}
type Evidence = { score: number; row: FlowVote }

// Audio readers belong to one ranking pass. Do not fetch the same cached
// measurements for every sibling pair, or carry a stale miss into a refill.
const moods = new WeakMap<FlowAudioRead, WeakMap<FlowVote, FlowMood>>()
const metadataMoods = new WeakMap<FlowVote, FlowMood>()
function mood(row: FlowVote, read?: FlowAudioRead) {
  let cache = read ? moods.get(read) : metadataMoods
  if (!cache && read) {
    cache = new WeakMap()
    moods.set(read, cache)
  }
  const cached = cache?.get(row)
  if (cached) return cached
  const result = trackMood(row, read)
  cache?.set(row, result)
  return result
}

/** Learns whether recommendations from a SoundCloud seed branch tend to work. */
export function buildSeedMemory(listens: readonly FlowListen[], now: number, likes: Iterable<FlowVote> = []): SeedMemory {
  const recordings = new Map<string, { score: number; sources: Set<string>; row: FlowVote }>()
  const parents = new Map<string, FlowVote>()
  for (const row of likes) parents.set(row.key, row)

  for (const item of listens) {
    if (!parents.has(item.key)) parents.set(item.key, item.row)
    if (!item.value || item.exposure == null || item.key !== item.row.key || !item.key.startsWith('soundcloud:')) continue
    const age = now - item.at
    if (age < 0 || age > 35 * DAY) continue
    const recording = item.row.group || item.key
    const sources = [...new Set((item.row.seedIds ?? []).filter(source =>
      source.startsWith('soundcloud:') && source !== item.key && source !== recording))]
    if (!sources.length) continue

    const fade = Math.exp(-age / WEEK)
    const raw = item.value > 0 ? Math.min(.22, item.value * .18) : Math.max(-.06, item.value * .08)
    const score = raw * fade
    const previous = recordings.get(recording)
    if (!previous) recordings.set(recording, { score, sources: new Set(sources), row: item.row })
    else {
      // Reposts and replays still represent one recording and one vote.
      if (score > 0) previous.score = Math.max(previous.score, score)
      else if (previous.score < 0) previous.score = Math.min(previous.score, score)
      for (const source of sources) previous.sources.add(source)
    }
  }

  const memory = new Map<string, number>()
  const evidence = new Map<string, Evidence[]>()
  for (const { score, sources, row } of recordings.values()) {
    const share = score / sources.size
    for (const source of sources) {
      memory.set(source, (memory.get(source) ?? 0) + share)
      const list = evidence.get(source) ?? []
      if (list.length < 24) list.push({ score: share, row })
      evidence.set(source, list)
    }
  }

  const score: SeedMemory = (seeds, candidate, read) => {
    const unique = [...new Set(seeds.filter(seed => seed.startsWith('soundcloud:')))]
    if (!unique.length) return 0
    let total = 0
    for (const seed of unique) {
      if (!candidate) total += memory.get(seed) ?? 0
      else for (const item of evidence.get(seed) ?? []) {
        total += item.score * (similarity(candidate, item.row, read) ?? 0)
      }
    }
    const sum = total / Math.sqrt(unique.length)
    return Math.max(-.22, Math.min(.28, sum / (1 + Math.abs(sum) * 1.5)))
  }
  // A known parent and a successful sibling are separate signals. Missing
  // metadata provides no reason to penalize the parent.
  score.sourceFit = (seeds, candidate, read) => {
    let best: number | undefined
    for (const seed of seeds) {
      const parent = parents.get(seed)
      if (!parent) continue
      const value = similarity(candidate, parent, read)
      if (value !== undefined) best = Math.max(best ?? 0, value)
    }
    return best
  }
  return score
}

function similarity(a: FlowVote, b: FlowVote, read?: FlowAudioRead) {
  const left = voteTraits(a), right = voteTraits(b)
  // Never reward an exact recording, version, or repost of the listened track.
  if (a.key === b.key || (left.recording && left.recording === right.recording) || (a.group && a.group === b.group)) return 0

  let total = 0, weight = 0
  const add = (value: number, amount: number) => { total += value * amount; weight += amount }
  const overlap = (x: readonly string[], y: readonly string[]) => x.some(value => y.includes(value))
  const sameArtist = overlap(left.artists, right.artists)
  if (sameArtist) add(.55, .22)
  const moodA = mood(a, read), moodB = mood(b, read)
  const related = moodA.family && moodA.family === moodB.family
  if (left.genres.length && right.genres.length) add(overlap(left.genres, right.genres) ? .7 : related ? .2 : -.8, .26)
  if (left.tags.length && right.tags.length) add(overlap(left.tags, right.tags) ? .45 : -.2, .12)
  const measured = moodA.measured && moodB.measured
  if (moodA.family && moodB.family) add(moodA.family === moodB.family ? .7 : -.8, .15)
  const compare = (x: number | undefined, y: number | undefined, amount: number) => {
    if (x != null && y != null) add(1 - Math.min(2, Math.abs(x - y) * 3), amount)
  }
  compare(moodA.energy, moodB.energy, measured ? .25 : .08)
  compare(moodA.tone, moodB.tone, measured ? .18 : .05)
  compare(moodA.dance, moodB.dance, .12)
  compare(moodA.tempo, moodB.tempo, .09)
  if (!weight) return undefined
  // Duration alone never transfers a preference.
  if (left.duration != null && right.duration != null) {
    const distance = Math.abs(left.duration - right.duration)
    if (distance > 5) return 0
    add(distance <= 1 ? .45 : distance <= 3 ? .1 : -.5, .1)
  }

  // Missing fields reduce confidence. One shared artist alone is weak evidence;
  // require multiple compatible traits before transferring much of a vote.
  const confidence = Math.min(1, weight / .55)
  const fit = total / weight
  return Math.max(0, Math.min(.72, (fit - .05) * confidence * .72))
}
