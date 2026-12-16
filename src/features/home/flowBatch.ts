import { api } from '../../api/client'
import type { HomePageData, Track, UnifiedTrack } from '../../types/models'
import { rememberSoundCloudTrack } from '../../soundcloud/cacheMetadata'
import { recommendationService } from '../recommendations/service'
import { blendFlow, flowBase, sourceKey, type FlowCandidate } from './flowRanking'
import { getFlowTaste } from './flowFeedback'

const none: Track[] = []
let lastLookup: { key: string; time: number; result: Promise<Track[]> } | null = null

function matchLibrary(pool: FlowCandidate[], total: number) {
  const ids = pool.map(item => item.track.id)
  const key = JSON.stringify([total, ids.slice().sort()])
  if (lastLookup && lastLookup.key === key && Date.now() - lastLookup.time < 60_000) return lastLookup.result
  const titles = new Set<string>()
  for (const { track } of pool) {
    const title = track.title.replace(/\s*[([]\s*(?:official (?:audio|video|music video)|lyrics?(?: video)?|hq|hd|free download)\s*[)\]]/giu, '')
    titles.add(title)
    titles.add(title.replace(/^.+?\s+[-–—]\s+/u, ''))
  }
  const result = api.getFlowMatches([...titles], ids).catch(() => {
    if (lastLookup?.key === key) lastLookup = null
    return none
  })
  lastLookup = { key, time: Date.now(), result }
  return result
}


// Negative is device-only. Zero explicitly means no library slots.
export function flowMode(enabled: boolean, localCount: number, online = navigator.onLine) {
  return enabled && online ? localCount : -1
}

export function libraryPool(data: HomePageData, picks: Track[], feedback = getFlowTaste()) {
  const liked = new Set(data.likedTracks.map(track => track.id))
  const library = data.mixLibrary.filter(track => !feedback.isBlocked(track))
  const stored = new Set(library.map(track => track.id))
  const history = [...data.topTracks.map(item => item.track), ...data.likedTracks, ...data.played, ...picks]
    .filter(track => !feedback.isBlocked(track))
  for (const track of [...library, ...history]) if (feedback.liked.has(sourceKey(track))) liked.add(track.id)
  const available = (track: Track) => track.source === 'local' || stored.has(track.id) || track.fileSize > 0
  return { liked, history, feedback, local: [...history.filter(available), ...library],
    hour: picks.filter(track => available(track) && !feedback.isBlocked(track)) }
}

export function queueKey(track: UnifiedTrack) {
  return track.source + ':' + track.sourceId
}

export function recentlyQueued(entries: UnifiedTrack[]) {
  return new Set(entries.map(queueKey))
}

// Only relax exclusions after exhausting a small library. Keep the currently
// audible song out until it really is the only one available.
function fresh(tracks: Track[], recent: Set<string>, last?: string) {
  const unseen = tracks.filter(track => !recent.has(sourceKey(track)))
  if (unseen.length) return unseen
  const rest = tracks.filter(track => sourceKey(track) !== last)
  return rest.length ? rest : tracks
}

export function libraryBatch(pool: ReturnType<typeof libraryPool>, previous: UnifiedTrack[] = []) {
  const recent = recentlyQueued(previous)
  const last = previous.at(-1)
  const local = fresh(pool.local, recent, last && queueKey(last))
  const hour = pool.hour.filter(track => !recent.has(sourceKey(track)))
  return flowBase(hour, local, pool.liked, pool.feedback)
}

let relatedCache: { key: string; time: number; result: Promise<FlowCandidate[]> } | null = null

// A first listen may precede the taste profile. Use the actual seed instead
// of requesting a generic chart. Multiple seeds still corroborate a match.
function related(ids: string[]) {
  if (!ids.length) return Promise.resolve([])
  const key = ids.slice(0, 2).join('/')
  if (relatedCache && Date.now() - relatedCache.time < 45_000) {
    return relatedCache.key === key ? relatedCache.result : Promise.resolve([])
  }
  const result = Promise.all(ids.slice(0, 2).map(async id => {
    const tracks = await api.scRelatedTracks([id], 30).catch(() => [])
    return { seed: 'soundcloud:' + id, tracks }
  })).then(pages => {
    const rows = new Map<string, FlowCandidate>()
    for (const { seed, tracks } of pages) tracks.forEach((track, i) => {
      const row = rows.get(track.id)
      if (row) { row.seeds.push(seed); row.origins.push(seed); return }
      rows.set(track.id, { track, group: 'soundcloud:' + track.id, seeds: [seed],
        origins: [seed], affinity: 1.55 - i * .015 })
    })
    return [...rows.values()]
  })
  relatedCache = { key, time: Date.now(), result }
  return result
}

// Two independent searches only when neither library nor personal discovery
// can fill a stream. Results are ordered by plays in the native client.
const startingPairs = [
  ['pop', 'hip hop'], ['indie rock', 'electronic'], ['rap', 'dance'],
  ['alternative', 'r&b'], ['house', 'rock'], ['phonk', 'indie pop'],
]
let pairIndex = Math.floor(Date.now() / 86400000) % startingPairs.length
let starter: { time: number; ttl: number; result: Promise<FlowCandidate[]> } | undefined
function popularPicks(rotate = false) {
  const age = Date.now() - (starter?.time ?? 0)
  if (starter && age < (rotate ? 60_000 : starter.ttl)) return starter.result
  const queries = startingPairs[pairIndex++ % startingPairs.length]
  const result: Promise<FlowCandidate[]> = Promise.all(queries.map(async query => {
    const tracks = await api.scPopularTracks(query).catch(() => [])
    return tracks.map((track, i) => ({
      track, group: 'soundcloud:' + track.id, seeds: [], origins: ['popular:' + query],
      affinity: 1.35 - i * .027,
    }))
  })).then(pages => {
    const tracks = pages.flat()
    if (!tracks.length && starter?.result === result) starter.ttl = 30_000
    return tracks
  })
  starter = { time: Date.now(), ttl: 20 * 60_000, result }
  return result
}

export async function makeFlowBatch(data: HomePageData, pool: ReturnType<typeof libraryPool>, base: Track[],
  mode: number, previous: UnifiedTrack[] = [], refresh = false) {
  if (mode < 0) return base
  const recent = recentlyQueued(previous)
  const { feedback } = pool
  const groups = new Set(previous.map(entry => entry.provenance?.recordingGroup))
  const allowed = (item: FlowCandidate) => !recent.has('soundcloud:' + item.track.id) && !groups.has(item.group)
    && !feedback.isBlocked(item.track, item.group)
  // Don't reintroduce a just-played recording via a different SC upload.
  let candidates = recommendationService.getFlowCandidates(feedback).filter(allowed)
  if (refresh && candidates.length < 12) {
    await recommendationService.activate()
    candidates = recommendationService.getFlowCandidates(feedback).filter(allowed)
  }
  const canRequest = (recommendationService.getSnapshot().retryAt ?? 0) <= Date.now()
  if (candidates.length < 4 && (refresh || !candidates.length) && canRequest) {
    // Don't use a skipped song as the starting point for related music.
    // Unplayed entries further down the queue are not evidence of taste.
    const sources = [...pool.history, ...previous.slice().reverse()]
      .filter(track => track.source === 'soundcloud' && !feedback.isBlocked(track)
        && feedback.seedStrength(track) >= 0
        && (!('sourceId' in track) || feedback.seedStrength(track) > 0 || track.flowEntry?.startsWith('first-')))
      .sort((a, b) => feedback.seedStrength(b) - feedback.seedStrength(a))
    const seeds = new Set(sources.map(track => 'sourceId' in track ? track.sourceId : track.externalId)
      .filter((id): id is string => !!id))
    const more = await related([...seeds])
    candidates.push(...more.filter(allowed))
  }
  const coldStart = !base.length && candidates.length < 6 && canRequest
  if (coldStart) {
    let popular = await popularPicks()
    if (previous.length && !popular.some(allowed)) popular = await popularPicks(true)
    candidates.push(...popular.filter(allowed))
    // Once exhausted, keep the current song excluded even on a tiny pool.
    if (!candidates.length && previous.length) {
      const last = queueKey(previous[previous.length - 1])
      candidates.push(...popular.filter(item => sourceKey(item.track) !== last
        && !feedback.isBlocked(item.track, item.group)))
    }
  }
  const matches = candidates.length && data.total > data.mixLibrary.length ? await matchLibrary(candidates, data.total) : none
  let preceding = 0
  for (let i = previous.length - 1; i >= 0; i--) {
    const entry = previous[i]
    if (entry.homeMixKey !== 'mix') continue
    if (entry.source === 'soundcloud' && (entry.dbId == null || entry.flowPick)) break
    preceding++
  }
  const spacing = !base.length ? 0 : mode
  const ranked = blendFlow(base, [...pool.local, ...pool.history, ...matches], candidates, pool.liked, spacing, preceding, feedback)
  // A short first batch lets the next refill react after just a few songs.
  const result = coldStart ? ranked.slice(0, 12) : ranked
  const chosen = new Set(result.filter(track => track.source === 'soundcloud').map(track => track.externalId))
  for (const item of candidates) if (chosen.has(item.track.id)) rememberSoundCloudTrack(item.track)
  if (result.length) return result
  // In SC-only mode, use familiar SC tracks if the service has no new picks.
  const known = [...pool.history, ...pool.local].filter(track => track.source === 'soundcloud' && track.externalId)
  const last = previous.at(-1)
  return flowBase([], fresh(known, recent, last && queueKey(last)), pool.liked, feedback)
}
