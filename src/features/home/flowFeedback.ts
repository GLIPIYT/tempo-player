import { invoke } from '@tauri-apps/api/core'
import { useSyncExternalStore } from 'react'
import { getKnownSoundCloudTrack } from '../../soundcloud/cacheMetadata'
import type { ListeningEvent } from '../recommendations/types'
import { buildFlowTaste, flowArtistName, flowTags, sameFlowArtist, type FlowArtist, type ListeningVote, flowVote, voteTraits, type FlowInput, type FlowMetadata, type FlowVote } from './flowTaste'
import type { FlowTimeEvent } from './flowTime'
import { flowCatalogTags } from './flowCatalog'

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
const listening = new Map<string, ListeningVote & { at: number }>()
const timeListening = new Map<string, FlowTimeEvent>()
// The native queue trims its played prefix to 24 entries. Remember recent
// streams separately, including quick skips that carry no taste weight.
const recentStreams = new Map<string, { at: number; row: FlowVote }>()
const DAY = 86_400_000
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
let taste = buildFlowTaste(likes.values(), dislikes, listening.values(), artistLikes)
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
  taste = buildFlowTaste(likes.values(), dislikes, listening.values(), artistLikes, timeListening.values())
  for (const listener of listeners) listener()
}
export function resetFlowListening() {
  historyGeneration++
  discardedBefore = 0
  evictedThrough = 0
  recentStreams.clear()
  listening.clear()
  timeListening.clear()
  rotationChanged()
  publish()
}

// Rehydrate from Tempo's existing listening log and update only at session
// boundaries. The last qualified session wins, including after a replay.
export function learnFlowListening(events: readonly ListeningEvent[]) {
  const now = Date.now()
  let changed = false
  let rotated = false
  for (const event of events) {
    if (event.generation < historyGeneration) continue
    if (event.generation > historyGeneration) {
      // Initial hydration can race a user starting playback. Only an actual
      // history reset may discard skips already observed in this process.
      if (historyGeneration !== -1) {
        recentStreams.clear()
        evictedThrough = 0
      }
      historyGeneration = event.generation
      discardedBefore = 0
      listening.clear()
      timeListening.clear()
      changed = true
      rotated = true
    }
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
    if (!event.finished) continue
    const skipped = event.endReason === 'next' || event.endReason === 'select'
    if ((!skipped && event.endReason !== 'end') || event.elapsedSec < 1.5 || duration < 20
      || !Number.isFinite(event.coveredSec)) continue
    // Unique source seconds exclude seeking, waiting and replayed fragments.
    const share = Math.min(1, event.coveredSec / duration)
    const weight = share >= .65 ? .12 + .28 * ((share - .65) / .35)
      : skipped && share < .45 ? -.48 * (1 - share / .45) : 0
    if (!weight) continue
    // The same song can be a morning favourite and an evening skip.
    // Only collapse repeated plays within the same local hour.
    const date = new Date(at)
    const timeKey = JSON.stringify([track.provenance?.recordingGroup ?? key,
      date.getFullYear(), date.getMonth(), date.getDate(), date.getHours()])
    const updateTime = (timeListening.get(timeKey)?.at ?? 0) < at
    const updateGeneral = at > discardedBefore && (listening.get(key)?.at ?? 0) < at
    if (!updateTime && !updateGeneral) continue
    const row: FlowVote = { key, title: track.title, artist: track.artists.join(', '), seconds: duration,
      genre: track.traits?.genre ?? null, group: track.provenance?.recordingGroup, seedIds: track.provenance?.seedIds?.slice(0, 2),
      tags: flowTags([...(track.source === 'soundcloud' ? flowCatalogTags(track.sourceId) ?? [] : []), ...(track.traits?.tags ?? [])]),
      bpm: track.traits?.bpm ?? undefined }
    if (updateTime) {
      timeListening.set(timeKey, { key, row, at, value: weight })
      changed = true
    }
    if (!updateGeneral) continue
    const value = weight * Math.exp(-Math.max(0, now - at) / (30 * 86400000))
    listening.set(key, { row, value, at })
    changed = true
  }
  trimRecent()
  if (rotated) rotationChanged()
  if (!changed) return
  if (timeListening.size > 1200) {
    for (const [key] of [...timeListening].sort((a, b) => b[1].at - a[1].at).slice(1200)) timeListening.delete(key)
  }
  if (listening.size > 300) {
    for (const [key, entry] of [...listening].sort((a, b) => b[1].at - a[1].at).slice(300)) {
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
  save([row, ...dislikes])
  return row.key
}

export function restoreFlowTrack(key: string) {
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
export function updateFlowLike(id: number, liked: boolean, source: FlowInput | undefined, ids: ReadonlySet<number>) {
  if (liked && !source) {
    void invoke<FlowMetadata[]>('flow_like_details', { ids: [id] }).then(([track]) => {
      if (track && ids.has(id)) updateFlowLike(id, true, track, ids)
    }).catch(() => undefined)
    return
  }
  const row = source ? evidence(source) : likes.get(id)
  if (liked && row) likes.set(id, row)
  else likes.delete(id)
  if (!row) { publish(); return }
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
