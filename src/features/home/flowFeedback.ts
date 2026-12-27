import { invoke } from '@tauri-apps/api/core'
import { useSyncExternalStore } from 'react'
import { getKnownSoundCloudTrack } from '../../soundcloud/cacheMetadata'
import type { ListeningEvent, RecommendationContext } from '../recommendations/types'
import { buildFlowTaste, flowArtistName, flowTags, sameFlowArtist, type FlowArtist, flowVote, voteTraits, type FlowInput, type FlowMetadata, type FlowVote } from './flowTaste'
import { DAY } from '../recommendations/listeningSignals'
import { adjustedLikes, collectLikePlay, type LikePlay } from '../recommendations/likeSignals'
import { collectListen, summarizeListens, type FlowListen } from './flowLearning'
import { flowContext } from './flowContext'
import { flowRecovery } from './flowRecovery'
import { buildSeedMemory } from './flowSeedMemory'
import { PlaylistLinks } from './flowConnections'
import { flowCatalogTags } from './flowCatalog'
import { artistExposure } from './flowOpenness'
import { flowMetrics } from './flowMetrics'

const STORAGE = 'tempo.flow.feedback.v1'
const ARTISTS = 'tempo.flow.artistLikes.v1'
type MetadataHint = Pick<FlowVote, 'genre' | 'aliases' | 'seedIds' | 'tags' | 'bpm'>
type Saved = { dislikes: FlowVote[]; hints: [string, MetadataHint][] }
function validHint(row: MetadataHint) {
  return !!row && (row.genre == null || typeof row.genre === 'string')
    && (row.tags == null || (Array.isArray(row.tags) && row.tags.length <= 8 && row.tags.every(v => typeof v === 'string')))
    && (row.bpm == null || Number.isFinite(row.bpm))
    && (row.seedIds == null || (Array.isArray(row.seedIds) && row.seedIds.length <= 2 && row.seedIds.every(v => typeof v === 'string')))
    && (row.aliases == null || (Array.isArray(row.aliases) && row.aliases.every(v => typeof v === 'string')))
}
function read(): Saved {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE) ?? 'null') as Saved | null
    if (saved && Array.isArray(saved.dislikes)) return {
      dislikes: saved.dislikes.filter(row => typeof row?.key === 'string' && typeof row.title === 'string'
        && typeof row.artist === 'string' && validHint(row)),
      hints: Array.isArray(saved.hints)
        ? saved.hints.filter(pair => Array.isArray(pair) && typeof pair[0] === 'string' && validHint(pair[1])) : [],
    }
  } catch { /* A damaged preference should never prevent playback. */ }
  return { dislikes: [], hints: [] }
}

const saved = read()
function readArtists(): FlowArtist[] {
  try {
    const data = JSON.parse(localStorage.getItem(ARTISTS) ?? '[]')
    if (Array.isArray(data)) return data.filter(a => typeof a?.name === 'string' && flowArtistName(a.name)
      && (a.scId == null || typeof a.scId === 'string'))
  } catch { /* An unreadable preference should not interrupt playback. */ }
  return []
}
let artistLikes = readArtists()
export function toggleFlowArtist(artist: FlowArtist) {
  if (!flowArtistName(artist.name)) return
  const remaining = artistLikes.filter(item => !sameFlowArtist(item, artist))
  const next = remaining.length === artistLikes.length ? [artist, ...artistLikes] : remaining
  localStorage.setItem(ARTISTS, JSON.stringify(next))
  artistLikes = next
  publish()
}
// Likes themselves always belong to the library. SC streaming metadata can
// carry a genre that isn't present in the downloaded file's tags.
const hints = new Map(saved.hints)
const likes = new Map<number, FlowVote>()
let dislikes = saved.dislikes
const listening = new Map<string, FlowListen>()
const likePlays = new Map<string, LikePlay>()
let savedTimes: ReadonlyMap<string, number> = new Map()
let playlists = new PlaylistLinks()
export function prepareFlowPlaylists(groups: RecommendationContext['flowPlaylists']) {
  return playlists.updated(groups ?? [])
}
const reactions = new Map<string, { row: FlowVote; at: number; value: number; flow: boolean }>()
function reactTo(row: FlowVote, value: number, flow = false) {
  reactions.delete(row.key)
  if (value) reactions.set(row.key, { row, at: Date.now(), value, flow })
  while (reactions.size > 8) reactions.delete(reactions.keys().next().value!)
}
// The native queue trims its played prefix to 24 entries. Remember recent
// streams separately, including quick skips that carry no taste weight.
const recentStreams = new Map<string, { at: number; row: FlowVote }>()
// A daily listener should not get the same opening set just because they
// arrived a few minutes later than yesterday. Retain compact identities only.
const ROTATION_WINDOW = 7 * DAY
export const FLOW_HISTORY_LIMIT = 768
let evictedThrough = 0
let rotationRevision = 0
const rotationListeners = new Set<() => void>()
function rotationChanged() {
  rotationRevision++
  for (const listener of rotationListeners) listener()
}
function subscribeRotation(listener: () => void) {
  rotationListeners.add(listener)
  return () => { rotationListeners.delete(listener) }
}
export const useFlowRotation = (active: boolean) => useSyncExternalStore(subscribeRotation, () => active ? -1 : rotationRevision)
function trimRecent() {
  if (recentStreams.size <= FLOW_HISTORY_LIMIT) return
  const oldest = [...recentStreams].sort((a, b) => a[1].at - b[1].at)
  for (const [key, item] of oldest.slice(0, oldest.length - FLOW_HISTORY_LIMIT)) {
    recentStreams.delete(key)
    evictedThrough = Math.max(evictedThrough, item.at)
  }
}
// A fast skip may happen before audio starts, with no listening event at all.
// Avoid reshuffling that cover back in without treating this as a negative vote.
export function rememberFlowPass(track: FlowInput) {
  const row = flowVote(track)
  const previous = recentStreams.get(row.key)
  recentStreams.set(row.key, { at: Date.now(), row })
  trimRecent()
  if (!previous || Date.now() - previous.at > 1000) rotationChanged()
}
export function recentFlowStreams() {
  const cutoff = Date.now() - ROTATION_WINDOW
  return [...recentStreams.values()].filter(item => item.at >= cutoff).sort((a, b) => a.at - b.at).map(item => item.row)
}
let historyGeneration = -1
let discardedBefore = 0
let taste = buildFlowTaste(likes.values(), dislikes, [], artistLikes)
const listeners = new Set<() => void>()
function subscribe(notify: () => void) {
  listeners.add(notify)
  return () => { listeners.delete(notify) }
}
export const getFlowTaste = () => taste
export const useFlowTaste = () => useSyncExternalStore(subscribe, getFlowTaste)
export const useFlowDislikes = () => useSyncExternalStore(subscribe, () => dislikes)
export const useFlowArtists = () => useSyncExternalStore(subscribe, () => artistLikes)

function publish() {
  const now = Date.now()
  const times = new Map<string, number>()
  const excluded = new Set(dislikes.map(row => row.key))
  for (const row of likes.values()) {
    const at = row.likedAt ?? savedTimes.get(row.key)
    if (at && !excluded.has(row.key)) times.set(row.key, at)
  }
  const adjustments = adjustedLikes(times, likePlays.values(), now)
  // The paired skip has already reduced the like. Do not penalize the
  // artist, genre and recommendation branch again for the same action.
  const recent = [...listening.values()].map(item =>
    adjustments.get(item.key)?.pairedAt === item.at ? { ...item, value: 0 } : item)
    .sort((a, b) => b.at - a.at)
  const { votes, timed } = summarizeListens(recent.filter(item => item.value !== 0), now)
  taste = buildFlowTaste(likes.values(), dislikes, votes, artistLikes, timed,
    flowContext(recent, playlists, reactions.values(), now, dislikes, likes.values(), artistLikes, adjustments),
    buildSeedMemory(recent, now, likes.values()),
    flowRecovery(recent, reactions.values(), new Set(Array.from(likes.values(), row => row.key)), now))
  flowMetrics.cadence(taste.discoveryInterval)
  flowMetrics.likeFeedback(adjustments)
  for (const listener of listeners) listener()
}
export function resetFlowListening() {
  historyGeneration++
  discardedBefore = 0
  evictedThrough = 0
  recentStreams.clear()
  listening.clear()
  likePlays.clear()
  savedTimes = new Map()
  reactions.clear()
  rotationChanged()
  publish()
}

// Rehydrate from Tempo's existing listening log and update only at session
// boundaries. Live events can arrive before the first database snapshot.
export function learnFlowListening(events: readonly ListeningEvent[],
  links = playlists, generation?: number, times?: ReadonlyMap<string, number>) {
  if (generation != null && generation < historyGeneration) return
  const now = Date.now()
  let changed = links !== playlists
  playlists = links
  let rotated = false
  function advance(next: number) {
    if (next > historyGeneration) {
      // Initial hydration can race a user starting playback. Only an actual
      // history reset may discard skips already observed in this process.
      if (historyGeneration !== -1) {
        recentStreams.clear()
        evictedThrough = 0
        reactions.clear()
      }
      historyGeneration = next
      discardedBefore = 0
      listening.clear()
      likePlays.clear()
      savedTimes = new Map()
      changed = true
      rotated = true
    }
  }
  if (generation != null) advance(generation)
  if (times && (times.size !== savedTimes.size || [...times].some(([key, at]) => savedTimes.get(key) !== at))) {
    savedTimes = times
    changed = true
  }
  for (const event of events) {
    if (event.generation < historyGeneration) continue
    advance(event.generation)
    const at = event.startedAt
    if (!Number.isFinite(at) || at > now || now - at > 60 * DAY) continue
    const duration = event.durationSec ?? event.track.durationSec ?? 0
    const key = event.trackKey
    const track = event.track
    if (event.endReason !== 'error' && now - at <= ROTATION_WINDOW
      && (event.finished || event.elapsedSec > 0)
      && at > evictedThrough
      && at > (recentStreams.get(key)?.at ?? 0)) {
      recentStreams.set(key, { at, row: { key, title: track.title, artist: track.artists.join(', '),
        seconds: duration, genre: null, group: track.provenance?.recordingGroup } })
      rotated = true
    }
    if (at > discardedBefore) {
      if (collectLikePlay(likePlays, event) && taste.liked.has(key)) changed = true
      if (collectListen(listening, event, now)) changed = true
    }
  }
  if (likePlays.size > 1400) {
    for (const [id] of [...likePlays].sort((a, b) => b[1].at - a[1].at).slice(1200)) likePlays.delete(id)
  }
  trimRecent()
  if (rotated) rotationChanged()
  if (!changed) return
  if (listening.size > 1200) {
    for (const [key, entry] of [...listening].sort((a, b) => b[1].at - a[1].at).slice(1200)) {
      discardedBefore = Math.max(discardedBefore, entry.at)
      listening.delete(key)
    }
  }
  publish()
}

function save(next: FlowVote[]) {
  // Metadata is recoverable. Give explicit ratings priority over cached tags.
  while (hints.size > 512) hints.delete(hints.keys().next().value!)
  try {
    localStorage.setItem(STORAGE, JSON.stringify({ dislikes: next, hints: [...hints] }))
  } catch {
    localStorage.setItem(STORAGE, JSON.stringify({ dislikes: next, hints: [] }))
  }
  dislikes = next
  publish()
}

function evidence(track: FlowInput) {
  const row = flowVote(track)
  if (!row.key.startsWith('soundcloud:')) return row
  const sc = getKnownSoundCloudTrack(row.key.slice('soundcloud:'.length))
  const hint = hints.get(row.key)
  row.genre ||= sc?.genre || hint?.genre || null
  const catalog = flowCatalogTags(row.key.slice('soundcloud:'.length))
  row.tags = flowTags([...(catalog ?? []), ...(row.tags ?? sc?.tags ?? hint?.tags ?? [])])
  row.bpm ??= sc?.bpm ?? hint?.bpm
  row.seedIds ??= hint?.seedIds
  const credits = [sc?.metadataArtist, sc?.artist, sc?.uploaderName, ...(hint?.aliases ?? [])]
  row.aliases = [...new Set(credits.filter((v): v is string => !!v && v !== row.artist))].slice(0, 4)
  return row
}

export function dislikeFlowTrack(track: FlowInput) {
  const previous = taste.blockingKey(track)
  if (previous) return previous
  const row = evidence(track)
  const exposure = artistExposure('provenance' in track ? track.provenance?.recommendationId : undefined)
  if (exposure === 'new' || (exposure === 'legacy' && !taste.knownArtist(taste.artistKey(track)))) {
    row.discoveryAt = Date.now()
  }
  reactTo(row, -1.2, !!exposure || ('flowEntry' in track && !!track.flowEntry))
  save([row, ...dislikes])
  if (row.discoveryAt) flowMetrics.count('discoveryDislikes')
  return row.key
}

export function restoreFlowTrack(key: string) {
  reactions.delete(key)
  if (taste.blocked.has(key)) save(dislikes.filter(row => row.key !== key))
}

let syncGeneration = 0
export async function syncFlowLikes(ids: ReadonlySet<number>) {
  const generation = ++syncGeneration
  let changed = false
  for (const id of likes.keys()) if (!ids.has(id)) { likes.delete(id); changed = true }
  const missing = [...ids].filter(id => !likes.has(id))
  try {
    for (let start = 0; start < missing.length; start += 400) {
      const tracks = await invoke<FlowMetadata[]>('flow_like_details', { ids: missing.slice(start, start + 400) })
      if (generation !== syncGeneration) return
      for (const track of tracks) {
        if (!ids.has(track.id) || likes.has(track.id)) continue
        const row = evidence(track)
        // Spread normalization over small IPC batches, not one large render.
        voteTraits(row)
        likes.set(track.id, row)
        changed = true
      }
    }
  } catch { /* The next library update will request any remaining IDs. */ }
  if (changed) publish()
}

// Called only after a successful library operation, never on an optimistic
// button press. Repeated toggles replace the same vote rather than adding up.
export function updateFlowLike(id: number, liked: boolean, source: FlowInput | undefined, ids: ReadonlySet<number>,
  clickedAt = Date.now()) {
  if (liked && !source) {
    void invoke<FlowMetadata[]>('flow_like_details', { ids: [id] }).then(([track]) => {
      if (track && ids.has(id)) updateFlowLike(id, true, track, ids, clickedAt)
    }).catch(() => undefined)
    return
  }
  const row = source ? evidence(source) : likes.get(id)
  if (liked && row) {
    row.likedAt = clickedAt
    likes.set(id, row)
  } else likes.delete(id)
  if (!row) { publish(); return }
  reactTo(row, liked ? 1.2 : 0, !!row.seedIds?.length || recentStreams.has(row.key))
  const blockedKey = liked && source ? taste.blockingKey(source) : undefined
  const next = blockedKey ? dislikes.filter(item => item.key !== blockedKey) : dislikes
  if (liked && row.key.startsWith('soundcloud:') && (row.genre || row.aliases?.length || row.seedIds?.length || row.tags?.length || row.bpm)) {
    hints.set(row.key, { genre: row.genre, aliases: row.aliases, seedIds: row.seedIds, tags: row.tags, bpm: row.bpm })
  } else if (!liked) hints.delete(row.key)
  if (next !== dislikes || row.key.startsWith('soundcloud:')) {
    try { save(next); return } catch { /* The library like itself has already succeeded. */ }
  }
  publish()
}
