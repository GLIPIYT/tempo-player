import { api } from '../../api/client'
import type { HomePageData, Track, UnifiedTrack } from '../../types/models'
import { rememberSoundCloudTrack } from '../../soundcloud/cacheMetadata'
import { recommendationLanguagePreference, recommendationService } from '../recommendations/service'
import { blendFlow, flowBase, sourceKey, type FlowCandidate } from './flowRanking'
import { getFlowTaste, recentFlowStreams } from './flowFeedback'
import { recentRecordings } from './flowRecency'
import { flowSourceIds } from './flowPlaylists'
import { starterFlow } from './flowStarter'
import { likedArtistTracks } from './flowStarterDiscovery'
import { resolvePoolOriginals, warmOriginals } from './flowOriginals'
import { warmFlowCatalog } from './flowCatalog'
import { cachedFlowSets, directStream } from './flowPlaylistCache'
import { flowVariation } from './flowVariation'
import { artistShortlist, artistTrail } from './flowArtists'
import { trackToUnified } from '../../utils/unified'
import { buildFlowLanguage, type FlowLanguageMode } from './flowLanguage'
import { flowMetrics } from './flowMetrics'
import { eligibleForFlow } from './flowEligibility'

const none: Track[] = []
// Keep the five upcoming covers on the wheel stable, then consult the
// current taste again instead of committing dozens of tracks in advance.
export const FLOW_RESERVE = 6
export function flowWindow<T>(tracks: T[], initial: boolean) {
  const limit = initial ? FLOW_RESERVE * 2 : FLOW_RESERVE
  return tracks.length <= limit ? tracks : tracks.slice(0, limit)
}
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

const MIN_STREAM_LIBRARY = 12

// Home carries the newest 300 rows, which can consist almost entirely of
// yesterday's stream cache. Read two small, non-overlapping slices further
// back. Leave the shared Home data (and Recently added) untouched.
export async function sampleFlowLibrary(data: HomePageData, rotation: string): Promise<HomePageData> {
  const first = data.mixLibrary.length
  const tail = data.total - first
  if (tail <= 0) return data
  const parts = tail > 128 ? 2 : 1
  const pages = await Promise.all(Array.from({ length: parts }, (_, i) => {
    const start = first + Math.floor(tail * i / parts)
    const end = first + Math.floor(tail * (i + 1) / parts)
    const count = Math.min(128 / parts, end - start)
    const offset = start + Math.floor(flowVariation(rotation + ':' + i) * (end - start - count + 1))
    return api.libraryTracks('', count, offset, 'added', 'all', 'all').catch(() => none)
  }))
  return { ...data, mixLibrary: [...pages.flat(), ...data.mixLibrary] }
}

export function flowLanguageFor(feedback: ReturnType<typeof getFlowTaste>, mode: FlowLanguageMode) {
  return buildFlowLanguage(mode, feedback, recommendationLanguagePreference(), recommendationService.flowLanguageEvidence,
    mode === 'all' ? undefined : cachedFlowSets())
}

export function libraryPool(data: HomePageData, picks: Track[], feedback = getFlowTaste(), previous: UnifiedTrack[] = [],
  languageMode: FlowLanguageMode = 'auto') {
  const language = flowLanguageFor(feedback, languageMode)
  const liked = new Set(data.likedTracks.map(track => track.id))
  const library = data.mixLibrary.filter(track => eligibleForFlow(track, feedback))
  const stored = new Set(library.map(track => track.id))
  const history = [...data.topTracks.map(item => item.track), ...data.likedTracks, ...data.played, ...picks]
    .filter(track => eligibleForFlow(track, feedback))
  for (const track of [...library, ...history]) if (feedback.liked.has(sourceKey(track))) liked.add(track.id)
  const available = (track: Track) => track.source === 'local' || stored.has(track.id) || track.fileSize > 0
  const saved = new Set(recommendationService.manualFlowKeys())
  const kept = (track: Track) => track.source !== 'soundcloud' || liked.has(track.id)
    || saved.has(sourceKey(track)) || feedback.seedStrength(track) > 0
    || (track.playCount > 0 && track.playCount >= track.skipCount)
  // SoundCloud caches even momentary previews. They are useful offline,
  // but must not bootstrap a loop of songs that the user skipped.
  const offline = [...history.filter(available), ...library]
  const local = offline.filter(kept)
  const played = recentFlowStreams()
  const rotationKey = played.at(-1)?.key ?? 'start'
  const artists = artistTrail(played, previous)
  const recent = recentRecordings(played, previous, recommendationService.flowRecordingGroup)
  // A small local library must not loop while new discoveries are available.
  const rotation = local.filter(track => !recent(track))
  const sparse = rotation.every(track => track.source === 'soundcloud')
    && new Set(rotation.map(sourceKey)).size < MIN_STREAM_LIBRARY
  const sound = recommendationService.flowAudioScore(feedback.acousticVotes())
  return { liked, history: history.filter(kept), feedback, local, offline, kept, sparse, rotation, rotationKey, recent, played, artists, sound, language,
    hour: picks.filter(track => available(track) && eligibleForFlow(track, feedback)) }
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

export function libraryBatch(pool: ReturnType<typeof libraryPool>, previous: UnifiedTrack[] = [], mode = -1) {
  // The first saved SoundCloud tracks on a fresh install are seeds, not a
  // library to loop. Use the same rule for the idle wheel and queue refills.
  if (mode >= 0 && pool.sparse) return []
  const recent = recentlyQueued(previous)
  const last = previous.at(-1)
  const freshOffline = mode < 0 ? pool.offline.filter(track => !pool.recent(track)) : []
  const local = mode >= 0 ? pool.rotation : freshOffline.length ? freshOffline
    : fresh(pool.offline, recent, last && queueKey(last))
  const hour = pool.hour.filter(track => !recent.has(sourceKey(track)) && !pool.recent(track)
    && (mode < 0 || pool.kept(track)))
  return flowBase(hour, local, pool.liked, pool.feedback, pool.rotationKey, pool.artists, pool.sound, previous, pool.language)
}

export function warmFlowLibrary(base: Track[]) {
  const files = base.filter(track => track.source === 'local' || track.source === 'youtube')
  if (files.length) recommendationService.warmLibraryAudio(files.slice(0, 12).map(track => trackToUnified(track)))
}

let relatedCache: { key: string; time: number; result: Promise<FlowCandidate[]> } | null = null
let starterRelated: { time: number; rows: FlowCandidate[] } | undefined
let relatedOffset = Math.floor(flowVariation('related') * 12)

// A first listen may precede the taste profile. Use the actual seed instead
// of requesting a generic chart. Multiple seeds still corroborate a match.
function related(ids: string[], curated: boolean) {
  // The next refill can be several songs away. Keep the last complete
  // response while fetching fresh results, without holding up playback.
  const warm = starterRelated && Date.now() - starterRelated.time < 30 * 60_000 ? starterRelated.rows : []
  if (!ids.length) return Promise.resolve(curated ? warm : [])
  const key = ids.slice(0, 12).join('/')
  if (relatedCache && Date.now() - relatedCache.time < 45_000) {
    if (curated && warm.length) return Promise.resolve(warm)
    return relatedCache.key === key ? relatedCache.result : Promise.resolve([])
  }
  // Rotate through strong seeds instead of querying the same two likes forever.
  const top = ids.slice(0, 12)
  const start = relatedOffset % top.length
  relatedOffset += top.length > 2 ? 2 : 1
  const selected = top.slice(start).concat(top.slice(0, start)).slice(0, 2)
  const result = Promise.all(selected.map(async id => {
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
    const items = [...rows.values()]
    if (curated && items.length) starterRelated = { time: Date.now(), rows: items }
    return items
  })
  relatedCache = { key, time: Date.now(), result }
  return curated && warm.length ? Promise.resolve(warm) : result
}

// Give the first batch a chance to include discoveries, but never make it
// wait for a slow search when the curated tracks are ready to play.
async function collectDiscoveries(request: Promise<FlowCandidate[]>, starter: Awaited<ReturnType<typeof starterFlow>>, readyCount: number) {
  if (!starter && !readyCount) return request
  let rows: FlowCandidate[] = []
  let timer: ReturnType<typeof setTimeout> | undefined
  const ready = Promise.all([request.then(result => { rows = result }), starter?.pending])
  const budget = readyCount + (starter?.candidates.length ?? 0) >= 4 ? 350 : 1800
  try {
    await Promise.race([ready, new Promise<void>(resolve => { timer = setTimeout(resolve, budget) })])
    return [...(starter?.extras() ?? []), ...rows]
  } finally { clearTimeout(timer) }
}

// Two independent searches only when neither library nor personal discovery
// can fill a stream. Results are ordered by plays in the native client.
const startingPairs = [
  ['pop', 'hip hop'], ['indie rock', 'electronic'], ['rap', 'dance'],
  ['alternative', 'r&b'], ['house', 'rock'], ['phonk', 'indie pop'],
]
let pairIndex = Math.floor(Date.now() / 86400000) % startingPairs.length
let popularCache: { time: number; ttl: number; result: Promise<FlowCandidate[]> } | undefined
function popularPicks(rotate = false) {
  const age = Date.now() - (popularCache?.time ?? 0)
  if (popularCache && age < (rotate ? 60_000 : popularCache.ttl)) return popularCache.result
  const queries = startingPairs[pairIndex++ % startingPairs.length]
  const result: Promise<FlowCandidate[]> = Promise.all(queries.map(async query => {
    const tracks = await api.scPopularTracks(query).catch(() => [])
    return tracks.map((track, i) => ({
      track, group: 'soundcloud:' + track.id, seeds: [], origins: ['popular:' + query],
      affinity: 1.35 - i * .027,
    }))
  })).then(pages => {
    const tracks = pages.flat()
    if (!tracks.length && popularCache?.result === result) popularCache.ttl = 30_000
    return tracks
  })
  popularCache = { time: Date.now(), ttl: 20 * 60_000, result }
  return result
}

export async function makeFlowBatch(data: HomePageData, pool: ReturnType<typeof libraryPool>, base: Track[],
  mode: number, previous: UnifiedTrack[] = [], refresh = false) {
  if (mode < 0) return base
  const recent = recentlyQueued(previous)
  const { feedback, language } = pool
  const allowed = (item: FlowCandidate) => !pool.recent(item.track, item.group)
    && eligibleForFlow(item.track, feedback, item.group)
  // Don't reintroduce a just-played recording via a different SC upload.
  let candidates: FlowCandidate[] = recommendationService.getFlowCandidates(feedback, pool.recent)
  // A full page of songs by three artists is still a small pool.
  const lastArtists = new Set(pool.artists.slice(-12))
  const availableArtists = (excludeRecent = true) => {
    const credits = new Set<string>()
    for (const { track } of candidates) {
      if (language.skip(track)) continue
      const artist = feedback.artistKey(track)
      if (artist && (!excludeRecent || !lastArtists.has(artist))) credits.add(artist)
      if (credits.size >= 12) break
    }
    return credits.size
  }
  const starting = !base.length && flowSourceIds.length > 0
    && ((feedback.positiveCount < 20 && pool.sparse) || availableArtists() < 6)
  if (refresh && candidates.length < 12) {
    const active = recommendationService.activate()
    if (starting) void active.catch(() => undefined)
    else await active
    candidates = recommendationService.getFlowCandidates(feedback, pool.recent)
  }
  const canRequest = (recommendationService.getSnapshot().retryAt ?? 0) <= Date.now()
  const artistTracks = likedArtistTracks(feedback.artistLikes, canRequest)
  const starter = starting
    ? await starterFlow(feedback, recommendationLanguagePreference(), canRequest, previous, allowed, language)
    : undefined
  if (starter) candidates = candidates.filter(item => directStream(item.track))
  let discovery: Promise<FlowCandidate[]> = Promise.resolve([])
  if (canRequest && availableArtists() < (base.length ? 6 : 12)) {
    // Don't use a skipped song as the starting point for related music.
    // Unplayed entries further down the queue are not evidence of taste.
    const sources = [...pool.history, ...previous.slice().reverse()]
      .filter(track => track.source === 'soundcloud' && eligibleForFlow(track, feedback) && !language.skip(track)
        && feedback.seedStrength(track) >= 0 && feedback.channelVote(sourceKey(track)) >= 0
        && (!('sourceId' in track) || feedback.seedStrength(track) > 0 || track.flowEntry?.startsWith('first-')))
      .map(track => ({ track, score: feedback.seedStrength(track) + feedback.timeScore(track)
        + feedback.contextScore(track) + pool.sound(sourceKey(track)) + feedback.branchScore([sourceKey(track)]) }))
      .sort((a, b) => b.score - a.score)
    const distinct = artistShortlist(sources, item => feedback.artistKey(item.track), 12)
    const seeds = new Set(distinct.map(({ track }) => 'sourceId' in track ? track.sourceId : track.externalId)
      .filter((id): id is string => !!id))
    for (const id of starter?.seedIds ?? []) seeds.add(id)
    discovery = related([...seeds], !!starter)
  }
  const more = await collectDiscoveries(discovery, starter, candidates.length + base.length)
  candidates.push(...more.filter(item => (!starter || directStream(item.track))
    && allowed(item) && item.seeds.every(key => feedback.channelVote(key) >= 0)))
  const artistCounts = new Map<string, number>()
  const availableIds = new Set(candidates.map(item => item.track.id))
  for (const track of artistTracks()) {
    const id = track.uploaderId
    if (!id || availableIds.has(track.id) || (artistCounts.get(id) ?? 0) >= 2) continue
    const item = { track, group: 'soundcloud:' + track.id, seeds: [], origins: ['artist:' + id], affinity: 1 }
    if (!allowed(item)) continue
    artistCounts.set(id, (artistCounts.get(id) ?? 0) + 1)
    candidates.push(item)
    availableIds.add(track.id)
    if (artistCounts.size >= 6) break
  }
  if (starter) {
    // Membership in two curated lists isn't independent personal evidence.
    const existing = new Set(candidates.map(item => item.track.id))
    candidates.push(...starter.candidates.filter(item => !existing.has(item.track.id)))
  }
  // Only resort to charts if personal and curated sources together are
  // genuinely narrow. A familiar but varied list doesn't need a chart.
  const coldStart = !base.length && canRequest && availableArtists(false) < (starter ? 3 : 6)
  if (coldStart) {
    let popular = await popularPicks()
    if (previous.length && !popular.some(allowed)) popular = await popularPicks(true)
    candidates.push(...popular.filter(allowed))
  }
  if (!base.length && !candidates.length && pool.played.length > 64) {
    // A long skipping session may exhaust all cached sets between API
    // refreshes. Reopen older discoveries in time order, never the last 64.
    const protectedRows = recentRecordings(pool.played.slice(-64), previous, recommendationService.flowRecordingGroup)
    const byId = new Map([...cachedFlowSets().values()].flatMap(page => page.tracks.map(track => [sourceKey(track), track] as const)))
    for (const row of pool.played) {
      const track = byId.get(row.key)
      if (!track || !directStream(track) || protectedRows(track) || !eligibleForFlow(track, feedback)) continue
      candidates.push({ track, group: row.key, origins: ['rotation'], seeds: [], affinity: 1 })
      if (candidates.length >= 12) break
    }
  }
  const raw = candidates
  candidates = resolvePoolOriginals(candidates, allowed).filter(item => eligibleForFlow(item.track, feedback, item.group))
  // Keep the starter position and language/mood channel on substitutions.
  if (starter) {
    const directions = new Map(raw.map(item => [item.group, starter.plan.picks.get(item.track.id)]))
    for (const item of candidates) {
      const direction = directions.get(item.group)
      if (direction) starter.plan.picks.set(item.track.id, direction)
      if (item.replacedId) {
        const labels = starter.plan.moods.get('soundcloud:' + item.replacedId)
        if (labels) starter.plan.moods.set(sourceKey(item.track), labels)
      }
    }
  }
  // Apply once to the whole pool, including charts, artist expansion, reserve and replacements.
  // A promoted discovery slot must not override a learned language rejection.
  const preferred = candidates.filter(item => !language.skip(item.track))
  if (preferred.length !== candidates.length) {
    flowMetrics.count('languageFiltered', candidates.length - preferred.length)
    candidates = preferred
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
  const withAudio = (item: FlowCandidate) => {
    const key = 'soundcloud:' + item.track.id
    return { ...item, languageScore: language.score(item.track),
      sound: pool.sound(key), seedSound: pool.sound.viaSeeds(key, item.seeds) }
  }
  candidates = candidates.map(withAudio)
  const library = [...pool.local, ...pool.history, ...matches.filter(pool.kept)]
  let ranked = blendFlow(base, library, candidates, pool.liked,
    spacing, preceding, feedback, starter?.plan, pool.rotationKey, pool.artists, previous, pool.sound.transition)
  // A large discovery pool can still contain no suitable songs. Retry the
  // curated sets once, using the same exclusions, history and quality floor.
  if (!ranked.length && !starting && !base.length && flowSourceIds.length) {
    const fallback = await starterFlow(feedback, recommendationLanguagePreference(), canRequest, previous, allowed, language)
    if (fallback) {
      candidates = resolvePoolOriginals(fallback.candidates, allowed)
        .filter(item => allowed(item) && !language.skip(item.track)).map(withAudio)
      ranked = blendFlow([], library, candidates, pool.liked, 0, 0, feedback, fallback.plan,
        pool.rotationKey, pool.artists, previous, pool.sound.transition)
    }
  }
  // A short first batch lets the next refill react after just a few songs.
  const result = !base.length && pool.sparse ? ranked.slice(0, 8) : coldStart ? ranked.slice(0, 12) : ranked
  const chosen = new Set(result.filter(track => track.source === 'soundcloud').map(track => track.externalId))
  for (const item of candidates) if (chosen.has(item.track.id)) rememberSoundCloudTrack(item.track)
  if (canRequest && result.length) {
    warmOriginals(result)
    warmFlowCatalog(candidates.filter(item => !chosen.has(item.track.id)).map(item => item.track))
  }
  if (refresh && feedback.positiveCount && candidates.length > chosen.size) {
    recommendationService.warmFlowAudio(candidates.filter(item => !chosen.has(item.track.id) && directStream(item.track))
      .slice(0, 8).map(item => item.track))
  }
  if (result.length) return result
  // In SC-only mode, use familiar SC tracks if the service has no new picks.
  const known = [...pool.history, ...pool.local].filter(track => track.source === 'soundcloud' && track.externalId
    && !language.skip(track) && (pool.liked.has(track.id) || feedback.seedStrength(track) > 0
      || (track.playCount > 0 && track.playCount > track.skipCount)))
  const unused = known.filter(track => !pool.recent(track))
  if (unused.length) return flowBase([], unused, pool.liked, feedback, pool.rotationKey, pool.artists, pool.sound, previous, language)
  // Only after exhausting discovery, try the oldest part of the listening
  // window. Never relax the queue exclusion, even for an alternate upload.
  const cooling = recentRecordings(pool.played.slice(-64), previous, recommendationService.flowRecordingGroup)
  const reserve = (mode === 0 ? known : pool.local).filter(track =>
    !language.skip(track) && !recent.has(sourceKey(track)) && !cooling(track))
  const oldest = new Map(pool.played.map((row, i) => [row.key, i]))
  const eligible = reserve.filter(track => oldest.has(sourceKey(track)))
    .sort((a, b) => oldest.get(sourceKey(a))! - oldest.get(sourceKey(b))!)
  return flowBase([], eligible.slice(0, 8), pool.liked, feedback, pool.rotationKey, pool.artists, pool.sound, previous, language).slice(0, 1)
}
