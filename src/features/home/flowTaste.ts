import { cleanUploadTitle, uploadCredit } from '../../soundcloud/uploadTitle'
import type { ScTrack, Track, UnifiedTrack } from '../../types/models'
import { normalizeRecordingText } from '../recommendations/identity'
import { buildFlowTime, type FlowTimeEvent } from './flowTime'
import type { FlowContext } from './flowContext'
import { flowContentReason, isKidsMusic, type FlowContentReason } from './flowContent'
import type { buildSeedMemory } from './flowSeedMemory'
import type { RecoveryLevel } from './flowRecovery'

// Only these fields are needed from a liked library row. Never retain artwork,
// paths, audio or the player's queue in the taste profile.
export type FlowMetadata = Pick<Track, 'id' | 'source' | 'externalId' | 'artistName' | 'title' | 'genre' | 'durationSec' | 'provenance'>
export type FlowInput = FlowMetadata | UnifiedTrack | ScTrack
export type FlowVote = {
  key: string
  title: string
  artist: string
  genre: string | null
  seconds: number | null
  group?: string
  aliases?: string[]
  seedIds?: string[]
  discoveryAt?: number
  likedAt?: number
  tags?: string[]
  bpm?: number
  isrc?: string | null
}

export type FlowArtist = { name: string; scId?: string }
export function flowTags(tags?: string[] | null) {
  if (!Array.isArray(tags)) return undefined
  return tags.slice(0, 8).filter(t => typeof t === 'string').map(t => t.slice(0, 42))
}

export function flowKey(track: FlowInput) {
  if ('durationMs' in track) return 'soundcloud:' + track.id
  if ('sourceId' in track) return track.source + ':' + track.sourceId
  return track.source + ':' + (track.source === 'local' ? track.id : track.externalId ?? track.id)
}

export function flowVote(track: FlowInput): FlowVote {
  const key = flowKey(track)
  if ('durationMs' in track) return {
    key, title: track.title, artist: track.metadataArtist || track.artist, seconds: track.durationMs / 1000,
    genre: track.genre ?? null, aliases: [track.artist, track.uploaderName ?? ''],
    tags: flowTags(track.tags), bpm: track.bpm ?? undefined, isrc: track.isrc,
  }
  const unified = 'sourceId' in track
  return {
    key, title: track.title, artist: unified ? track.artists?.join(', ') ?? '' : track.artistName ?? '',
    genre: unified ? track.traits?.genre ?? null : track.genre, seconds: track.durationSec,
    group: track.provenance?.recordingGroup, seedIds: track.provenance?.seedIds?.slice(0, 2),
    tags: unified ? flowTags(track.traits?.tags) : undefined, bpm: unified ? track.traits?.bpm ?? undefined : undefined,
  }
}

const norm = (value: string) => normalizeRecordingText(value).replace(/ё/g, 'е')
const token = (value: string) => norm(value).replace(/[^\p{L}\p{N}]+/gu, '')
const unknown = new Set(['unknown', 'unknownartist', 'неизвестныйисполнитель', 'неизвестныйартист', 'variousartists'])
export function flowArtistName(name: string) {
  const key = token(norm(name).replace(/\s*-\s*topic$/u, ''))
  return unknown.has(key) ? '' : key
}
export function sameFlowArtist(a: FlowArtist, b: FlowArtist) {
  return a.scId && b.scId ? a.scId === b.scId : flowArtistName(a.name) === flowArtistName(b.name)
}
const ignoredTags = new Set(['music', 'soundcloud', 'new', 'song', 'track', 'original', 'audio', 'viral', 'fyp', 'tiktok', 'музыка'])
const markers: [string, RegExp][] = [
  ['mashup', /^(?:mash[ ._-]*up|м[аэе]ш[ ._-]*ап)(?:ы)?$/u],
  ['fast', /^(?:(?:sped|speed)[ ._-]*up|nightcore|спид[ ._-]*ап|ускоренн(?:ая|ый|ое)|ускорение)$/u],
  ['slow', /^(?:slow(?:ed)?|замедленн(?:ая|ый|ое)|замедление|слоу(?:д)?)$/u],
  ['reverb', /^(?:reverb(?:ed)?|реверб)$/u],
  ['remix', /^(?:re[ ._-]*mix|rmx|bootleg|ремикс)$/u],
  ['cover', /^(?:cover|кавер)$/u],
  ['live', /^(?:live|лайв)$/u],
  ['instrumental', /^(?:instrumental|инструментал|минус)$/u],
  ['edit', /^(?:edit|эдит)$/u],
]

// Version labels are meaningful in brackets and at the end of titles.
// Avoid interpreting a song like "Live Forever" as a live recording.
const versionWords = (text: string) => text
  .replace(/(sped|speed|спид|м[аэе]ш|mash|re)[ ._-]+(up|ап|mix)/gu, '$1$2')
  .split(/[^\p{L}\p{N}]+/u).filter(Boolean)
const markerFor = (word: string) => markers.find(([, pattern]) => pattern.test(word))?.[0]
const connectors = new Set(['version', 'ver', 'audio', 'версия', 'and', 'plus', 'with'])
function onlyVersion(text: string) {
  const words = versionWords(text)
  return words.some(markerFor) && words.every(word => connectors.has(word) || markerFor(word))
}
function versionTags(name: string) {
  const tags = new Set<string>()
  const bare = name.replace(/[([{]([^()[\]{}]+)[)\]}]/gu, (_, info: string) => {
    for (const word of versionWords(info)) {
      const tag = markerFor(word)
      if (tag) tags.add(tag)
    }
    return ' '
  })
  for (const word of versionWords(bare).slice(1).reverse()) {
    if (connectors.has(word)) continue
    const tag = markerFor(word)
    if (!tag) break
    tags.add(tag)
  }
  return [...tags].sort()
}

function describe(row: FlowVote) {
  // A typographic dash is also used without spaces. Keep ordinary hyphens
  // inside band names and titles such as "Anti-Hero".
  const cleaned = cleanUploadTitle(row.title)
  const split = uploadCredit(cleaned, row.artist, true)
  const prefix = split && !onlyVersion(norm(split.title)) ? split.artist : undefined
  const name = norm(prefix && split ? split.title : cleaned)
  const artists = new Set<string>()
  for (const credit of [prefix, row.artist, ...(row.aliases ?? [])]) {
    if (!credit) continue
    for (const part of norm(credit).replace(/\s*-\s*topic$/u, '').split(/\s*(?:,|;|\s+(?:&|x|feat\.?|ft\.?|featuring|и)\s+)\s*/u)) {
      const key = token(part)
      if (key && !unknown.has(key)) artists.add(key)
      if (artists.size >= 6) break
    }
  }
  const genres = [...new Set((row.genre ?? '').split(/[,;|/]/u).map(token)
    .map(name => name === 'hiphoprap' ? 'hiphop' : name === 'drumbass' || name === 'drumandbass' ? 'dnb' : name)
    .filter(Boolean))].slice(0, 4)
  const duration = row.seconds && row.seconds > 0 ? Math.min(12, Math.round(row.seconds / 30)) : null
  const versioned = name.replace(/[[({]\s*(?:speed|sped|спид)\s*[\])}]/gu, '(speed up)')
  const versions = versionTags(versioned)
  const song = token(versioned.replace(/(?:sped|speed)[ ._-]*up/gu, 'speedup'))
  const credits = [...artists]
  const recording = credits.length && song ? JSON.stringify([credits[0], song, versions]) : null
  const tags = [...new Set((row.tags ?? []).map(token).filter(tag => tag.length > 1 && !ignoredTags.has(tag)
    && !genres.includes(tag) && !artists.has(tag) && !markerFor(tag) && !/^\d+$/u.test(tag)))]
  // Neighbouring 8 BPM bands overlap. Missing or implausible tempos are neutral.
  const tempo = row.bpm && row.bpm >= 45 && row.bpm <= 230 ? Math.round(row.bpm / 8) : null
  return { artists: credits, genres, duration, versions, recording, tags, tempo, song, prefix: !!prefix }
}

type Traits = ReturnType<typeof describe>
const voteFeatures = new WeakMap<FlowVote, Traits>()
export function voteTraits(row: FlowVote) {
  let info = voteFeatures.get(row)
  if (!info) { info = describe(row); voteFeatures.set(row, info) }
  return info
}
type Counts = Map<string, number>
const bump = (map: Counts, key: string, value: number) => map.set(key, (map.get(key) ?? 0) + value)
const affinity = (map: Counts, key: string, prior: number) => {
  const value = map.get(key) ?? 0
  return value / (Math.abs(value) + prior)
}

export type ListeningVote = { row: FlowVote; value: number }
export function buildFlowTaste(likes: Iterable<FlowVote>, dislikes: readonly FlowVote[], listening: Iterable<ListeningVote> = [],
  artistLikes: readonly FlowArtist[] = [], timeEvents: Iterable<FlowTimeEvent> = [], context?: FlowContext,
  seedMemory: ReturnType<typeof buildSeedMemory> = () => 0, recovery: () => RecoveryLevel = () => 0) {
  const time = buildFlowTime(timeEvents)
  const preferred = new Set(artistLikes.map(artist => flowArtistName(artist.name)).filter(Boolean))
  const accounts = new Set(artistLikes.flatMap(artist => artist.scId ? [artist.scId] : []))
  const blocked = new Set<string>()
  const groups = new Map<string, string>()
  const recordings = new Map<string, FlowVote[]>()
  const liked = new Set<string>()
  const likeWeight = (key: string) => context?.adjustments.get(key)?.weight ?? 1
  let likeMass = 0
  const languageVotes: ListeningVote[] = []
  const seedVotes: Counts = new Map()
  function creditSeeds(row: FlowVote, value: number) {
    // A similar track is weaker evidence than a vote on the actual seed.
    // Never let one prolific seed accumulate unlimited influence.
    const seeds = row.seedIds?.filter(key => key.startsWith('soundcloud:') && key !== row.key)
    if (seeds?.length) for (const key of seeds) bump(seedVotes, key, value * .35 / seeds.length)
  }
  const artists: Counts = new Map(), genres: Counts = new Map(), durations: Counts = new Map(), versions: Counts = new Map()
  const tags: Counts = new Map(), tempos: Counts = new Map()
  const cache = new WeakMap<FlowInput, Traits>()
  const scores = new WeakMap<FlowInput, number>()
  const timeRows = new WeakMap<FlowInput, FlowVote>()
  const content = new WeakMap<FlowInput, FlowContentReason | null>()
  const kidsListens = new Set<string>()
  let kidsLiked = false
  function contentReason(track: FlowInput) {
    let reason = content.get(track)
    if (reason === undefined) {
      reason = flowContentReason(timeRow(track), kidsLiked || kidsListens.size >= 2) ?? null
      content.set(track, reason)
    }
    return reason
  }
  function timeRow(track: FlowInput) {
    let row = timeRows.get(track)
    if (!row) { row = flowVote(track); timeRows.set(track, row) }
    return row
  }
  function timeScore(track: FlowInput) {
    if (blocked.size && blockingKey(track)) return 0
    return time.score(timeRow(track))
  }
  function traits(track: FlowInput) {
    let result = cache.get(track)
    if (!result) { result = voteTraits(timeRow(track)); cache.set(track, result) }
    return result
  }
  function match(recording: string | null, seconds: number | null) {
    return recording ? recordings.get(recording)?.find(row => !row.seconds || !seconds || Math.abs(row.seconds - seconds) <= Math.max(3, seconds * .018))?.key : undefined
  }
  function learn(item: Traits, value: number) {
    item.artists.forEach((name, i) => bump(artists, name, value * (i === 0 ? 1 : .55)))
    for (const genre of item.genres) bump(genres, genre, value / Math.sqrt(item.genres.length))
    for (const version of item.versions) bump(versions, version, value)
    for (const tag of item.tags) bump(tags, tag, value / Math.sqrt(item.tags.length))
    if (item.tempo != null) {
      for (const i of [-1, 0, 1]) bump(tempos, String(item.tempo + i), value * (i === 0 ? 1 : .5))
    }
    if (item.duration != null) {
      for (const i of [-1, 0, 1]) bump(durations, String(item.duration + i), value * (i === 0 ? 1 : .4))
    }
  }
  for (const row of dislikes) {
    blocked.add(row.key)
    if (row.group) groups.set(row.group, row.key)
    const info = voteTraits(row)
    if (info.recording) {
      const votes = recordings.get(info.recording) ?? []
      votes.push(row)
      recordings.set(info.recording, votes)
    }
    learn(info, -1.6)
    if (languageVotes.length < 128) languageVotes.push({ row, value: -1.6 })
    creditSeeds(row, -1)
  }
  for (const row of likes) {
    if (blocked.has(row.key) || liked.has(row.key)) continue
    const info = voteTraits(row)
    if (match(info.recording, row.seconds)) continue
    liked.add(row.key)
    const weight = likeWeight(row.key)
    if (weight >= .5 && !kidsLiked && isKidsMusic(row)) kidsLiked = true
    likeMass += weight
    if (languageVotes.length < 512) languageVotes.push({ row, value: weight })
    learn(info, weight)
    creditSeeds(row, weight)
  }
  // Don't multiply a direct vote by repeated playback. Feedback from skips
  // adjusts relevance only, never the explicit recording exclusions.
  const engagement = new Map<string, number>()
  for (const item of context?.languageHistory ?? []) {
    if (!blocked.has(item.key) && !liked.has(item.key)) languageVotes.push(item)
  }
  for (const { row, value } of listening) {
    if (blocked.has(row.key) || liked.has(row.key)) continue
    const info = voteTraits(row)
    if (match(info.recording, row.seconds)) continue
    learn(info, value)
    creditSeeds(row, value)
    engagement.set(row.key, value)
    if (value > 0 && !kidsLiked && kidsListens.size < 2 && isKidsMusic(row)) {
      kidsListens.add(row.group || info.recording || row.key)
    }
  }
  function blockingKey(track: FlowInput, group?: string) {
    if (!blocked.size) return undefined
    const key = flowKey(track)
    if (blocked.has(key)) return key
    const id = group ?? ('provenance' in track ? track.provenance?.recordingGroup : undefined)
    if (id && groups.has(id)) return groups.get(id)
    return match(traits(track).recording, 'durationMs' in track ? track.durationMs / 1000 : track.durationSec)
  }
  const isBlocked = (track: FlowInput, group?: string) => !!blockingKey(track, group)
  function contextScore(track: FlowInput) {
    return context && !isBlocked(track) ? context.score(timeRow(track)) : 0
  }
  function score(track: FlowInput) {
    const current = timeScore(track) + contextScore(track)
    if (!blocked.size && !liked.size && !engagement.size && !artistLikes.length) return current
    const cached = scores.get(track)
    if (cached != null) return cached + current
    const info = traits(track)
    const artist = info.artists.reduce((total, name, i) => total + affinity(artists, name, 2) * (i === 0 ? 1 : .45), 0)
    const genre = info.genres.reduce((sum, name) => sum + affinity(genres, name, 6), 0) / Math.max(1, info.genres.length)
    const variant = info.versions.reduce((sum, name) => sum + affinity(versions, name, 3), 0) / Math.max(1, info.versions.length)
    const length = info.duration == null ? 0 : affinity(durations, String(info.duration), 10)
    const tagScore = info.tags.reduce((sum, tag) => sum + affinity(tags, tag, 2), 0) / Math.max(1, Math.sqrt(info.tags.length))
    const tempo = info.tempo == null ? 0 : affinity(tempos, String(info.tempo), 5)
    const uploader = 'durationMs' in track ? track.uploaderId : 'sourceId' in track ? track.artistSourceId : null
    const preferredArtist = (uploader && accounts.has(uploader)) || info.artists.some(name => preferred.has(name))
    // No single artist, duration or edit style can take over the whole feed.
    const result = Math.max(-1.9, Math.min(1.45, artist * 1.05 + genre * .56 + variant * .9 + length * .25
      + Math.max(-.52, Math.min(.52, tagScore * .48)) + tempo * .32 + (engagement.get(flowKey(track)) ?? 0)))
      + (preferredArtist ? 1.15 : 0)
    scores.set(track, result)
    return result + current
  }
  const artistKey = (track: FlowInput) => traits(track).artists[0] ?? ''
  const recordingKey = (track: FlowInput) => traits(track).recording
  function seedStrength(track: FlowInput) {
    const key = flowKey(track)
    return liked.has(key) ? likeWeight(key) : engagement.get(key) ?? 0
  }
  function channelVote(key: string) {
    if (blocked.has(key)) return -1
    if (liked.has(key)) return likeWeight(key)
    return (engagement.get(key) ?? 0) + Math.max(-.5, Math.min(.5, seedVotes.get(key) ?? 0))
      + (context?.vote(key) ?? 0) * .45
  }
  // Skips can narrow the choices, but cannot by themselves establish what
  // the user likes. Keep the starter mix until there is positive evidence.
  const positiveCount = likeMass + [...engagement.values()].filter(value => value > 0).length
  const knownArtist = (name: string) => !name || artists.has(name) || preferred.has(name)
    || !!context?.familiar.has(name)
  const supportedArtist = (name: string, uploaderId?: string | null) => !!name && (
    preferred.has(name) || !!(uploaderId && accounts.has(uploaderId)) || !!context?.supported.has(name)
    || (artists.get(name) ?? 0) >= .55)
  const branchScore = (seeds: readonly string[]) => context?.branch(seeds) ?? 0
  const sessionImpact = (track: FlowInput) => context?.impact(timeRow(track))
  function* acousticVotes(): Generator<[string, number]> {
    // Let the current direction take a few slots ahead of an old favourites
    // list. A single skip must never override an explicit vote.
    if (context) for (const [key, strength] of context.soundVotes()) {
      if (!liked.has(key) && !blocked.has(key)) yield [key, strength]
    }
    for (const key of liked) yield [key, likeWeight(key)]
    for (const key of blocked) yield [key, -1]
    yield* engagement
  }
  return { isBlocked, blockingKey, score, timeScore, contextScore, artistKey, recordingKey, seedStrength, rowFor: timeRow,
    liked, likeWeight, likeMass, blocked, channelVote, positiveCount, artistLikes, acousticVotes, knownArtist, supportedArtist, branchScore,
    sessionImpact, seedMemory, recovery, contentReason, languageVotes, discoveryInterval: context?.discoveryInterval ?? 6 }
}

export type FlowTaste = ReturnType<typeof buildFlowTaste>
