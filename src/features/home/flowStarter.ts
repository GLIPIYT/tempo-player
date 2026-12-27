import type { ScTrack, UnifiedTrack } from '../../types/models'
import { cachedFlowSets, directStream, loadFlowSets } from './flowPlaylistCache'
import { expandReferences } from './flowStarterDiscovery'
import { flowPlaylists, flowSourceIds } from './flowPlaylists'
import type { FlowCandidate } from './flowRanking'
import type { FlowTaste } from './flowTaste'
import { flowVariation as jitter } from './flowVariation'
import { artistShortlist } from './flowArtists'
import { eligibleForFlow } from './flowEligibility'
import type { FlowLanguage } from './flowLanguage'

type Sets = ReturnType<typeof cachedFlowSets>
type Channel = { id: string; tags: string[] }
type StarterPick = { channel: string; preference: number; discovery: number }
export interface StarterPlan {
  position: number
  previousArtist: string
  picks: Map<string, StarterPick>
  moods?: Map<string, string[]>
  slots: ('playlist' | 'personal' | 'explore')[]
}

const channels: Channel[] = flowSourceIds.map(id => ({
  id, tags: Object.entries(flowPlaylists[id]).map(([axis, value]) => axis + ':' + value),
}))

function channelScores(sets: Sets, feedback: FlowTaste, locale: string | null, language?: FlowLanguage) {
  // A track may be in both a genre and a mood playlist. Give it only one
  // vote per axis, even if the same language occurs on every matching set.
  const labels = new Map<string, Set<string>>()
  for (const { id, tags } of channels) {
    for (const track of sets.get(id)?.tracks ?? []) {
      const row = labels.get(track.id) ?? new Set<string>()
      for (const tag of tags) row.add(tag)
      labels.set(track.id, row)
    }
  }
  const weights = new Map<string, number>()
  const exposure = new Map<string, number>()
  for (const [id, tags] of labels) {
    const value = feedback.channelVote('soundcloud:' + id)
    if (!value) continue
    const axes = new Map<string, number>()
    for (const tag of tags) {
      const axis = tag.split(':')[0]
      axes.set(axis, (axes.get(axis) ?? 0) + 1)
    }
    for (const tag of tags) {
      const share = 1 / (axes.get(tag.split(':')[0]) ?? 1)
      weights.set(tag, (weights.get(tag) ?? 0) + value * share)
      exposure.set(tag, (exposure.get(tag) ?? 0) + Math.abs(value) * share)
    }
  }
  return channels.map(({ id, tags }) => {
    let preference = 0, discovery = 0
    for (const tag of tags) {
      const evidence = exposure.get(tag) ?? 0
      if (tag.startsWith('language:') && language?.mode === 'all') continue
      const code = tag === 'language:ru' ? 'rus' : tag === 'language:en' ? 'eng' : undefined
      const prior = code === locale && !language ? .15 : 0
      if (code && language) preference += language.preference(code)
      const scale = tag.startsWith('language:') ? .8 : 1
      preference += scale * ((weights.get(tag) ?? 0) + prior) / (1.3 + evidence)
      discovery += 1 / (1 + evidence)
    }
    return { id, tags, preference, discovery: discovery / Math.max(1, tags.length) }
  })
}

function nextSources(scores: ReturnType<typeof channelScores>, sets: Sets) {
  const count = [...sets.values()].reduce((sum, page) => sum + page.time, 0)
  const order = scores.map(row => ({ ...row, priority: row.preference + row.discovery * .35 + jitter(row.id + count) * .55 }))
    .sort((a, b) => b.priority - a.priority)
  // Start with two different directions rather than two similar sets.
  const first = order.shift()
  if (!first) return []
  const score = (row: (typeof order)[number]) => row.priority - row.tags.filter(tag => first.tags.includes(tag)).length * .7
  return [first.id, ...order.sort((a, b) => score(b) - score(a)).map(row => row.id)]
}

// The queue drops old entries as it grows, so its length alone cannot
// determine when the next exploration slot is due.
function nextPosition(previous: UnifiedTrack[]) {
  for (let i = previous.length - 1; i >= 0; i--) {
    const item = previous[i]
    if (item.homeMixKey !== 'mix') continue
    const step = item.provenance?.recommendationId?.match(/^flow:starter:(\d+):/)
    if (step) return Number(step[1]) + 1
  }
  return previous.length
}

function schedule(feedback: FlowTaste, position: number): StarterPlan['slots'] {
  // Reserve one in seven slots for a less explored direction. Hand the
  // remaining slots to personal discovery as genuine reactions accumulate.
  const priority = [0, 3, 5, 1, 6, 2, 4]
  const confidence = (feedback.positiveCount + feedback.likeMass * 3) / 16
  const quota = Math.round(4 * Math.max(0, 1 - confidence))
  return Array.from({ length: position ? 4 : 8 }, (_, i) => {
    const rank = priority[(position + i) % priority.length]
    return rank === 6 ? 'explore' : rank < quota ? 'playlist' : 'personal'
  })
}

export async function starterFlow(feedback: FlowTaste, locale: string | null, canRequest: boolean,
  previous: UnifiedTrack[], allowed: (item: FlowCandidate) => boolean, language?: FlowLanguage) {
  if (!channels.length) return
  const position = nextPosition(previous)
  const cached = cachedFlowSets()
  const order = nextSources(channelScores(cached, feedback, locale, language), cached)
  const sets = await loadFlowSets(order, canRequest)
  language?.addSets(sets)
  // Keep all direct mood labels, even if a song also belongs to a hits set.
  const moods = new Map<string, string[]>()
  for (const [id, page] of sets) {
    const mood = flowPlaylists[id]?.mood
    if (!mood) continue
    for (const track of page.tracks) {
      const key = 'soundcloud:' + track.id
      moods.set(key, [...(moods.get(key) ?? []), mood])
    }
  }
  const picks = new Map<string, StarterPick>()
  const references = new Map<string, StarterPick>()
  const candidates: FlowCandidate[] = []
  const seeds: { track: ScTrack; score: number; channel: string }[] = []
  const scores = channelScores(sets, feedback, locale, language).sort((a, b) => b.preference - a.preference)
  for (const { id, preference, discovery } of scores) {
    const tracks = sets.get(id)?.tracks
    if (!tracks?.length) continue
    // Apply preferences before the per-channel limit, so an artist like can
    // help even when there are few other signals and most candidates are cut.
    const shuffled = tracks.map(track => {
      const random = jitter(track.id + ':' + position)
      return { track, random, priority: random + feedback.score(track) * .55 }
    }).sort((a, b) => b.priority - a.priority)
    let accepted = 0
    for (const { track, random } of artistShortlist(shuffled, item => feedback.artistKey(item.track), shuffled.length)) {
      if (references.has(track.id) || !eligibleForFlow(track, feedback)) continue
      const direction = { channel: id, preference, discovery }
      references.set(track.id, direction)
      const interest = feedback.seedStrength(track)
      if (interest >= 0 && !language?.skip(track)) {
        seeds.push({ track, score: preference + feedback.score(track) + interest * 2 + random * .4, channel: id })
      }
      if (!directStream(track)) continue
      picks.set(track.id, direction)
      if (accepted >= Math.max(5, Math.ceil(24 / sets.size))) continue
      const item = { track, group: 'soundcloud:' + track.id, seeds: [], origins: ['set:' + id], affinity: 1.25 + .65 * random }
      if (!allowed(item)) continue
      candidates.push(item)
      accepted++
    }
  }
  // An exhausted small set can still have unused related results cached.
  if (!candidates.length && ![...sets.values()].some(page => page.tracks.length)) return
  seeds.sort((a, b) => b.score - a.score)
  const seedIds: string[] = []
  if (seeds.length) {
    const first = seeds[0]
    seedIds.push(first.track.id)
    const different = seeds.filter(item => feedback.artistKey(item.track) !== feedback.artistKey(first.track))
    const second = different.find(item => item.channel !== first.channel) ?? different[0]
    if (second) seedIds.push(second.track.id)
  }
  const discovery = expandReferences(seeds.map(item => item.track), canRequest)
  const last = previous.at(-1)
  const previousArtist = last ? feedback.artistKey(last) : ''
  return {
    candidates, seedIds, pending: discovery.pending,
    plan: { position, previousArtist, picks, moods, slots: schedule(feedback, position) },
    extras() {
      const result: FlowCandidate[] = []
      const byArtist = new Map<string, number>()
      for (const { track, seed, replacement } of discovery.read()) {
        if (references.has(track.id)) continue
        const key = 'soundcloud:' + seed.id
        const direction = references.get(seed.id)
        if (!direction) continue
        const item: FlowCandidate = {
          track, seeds: [key], group: replacement ? key : 'soundcloud:' + track.id,
          origins: [replacement ? 'set:' + direction.channel : 'artist:' + track.uploaderId],
          affinity: replacement ? 1.7 : 1.5 + Math.min(.35, feedback.seedStrength(seed) * .35),
        }
        if (!allowed(item)) continue
        if (replacement) picks.set(track.id, direction)
        else {
          const artist = feedback.artistKey(track)
          const count = byArtist.get(artist) ?? 0
          if (count >= 3) continue
          byArtist.set(artist, count + 1)
        }
        result.push(item)
      }
      return result
    },
  }
}
