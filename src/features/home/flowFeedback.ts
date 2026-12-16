import { invoke } from '@tauri-apps/api/core'
import { useSyncExternalStore } from 'react'
import { getKnownSoundCloudTrack } from '../../soundcloud/cacheMetadata'
import type { ListeningEvent } from '../recommendations/types'
import { buildFlowTaste, type ListeningVote, flowVote, voteTraits, type FlowInput, type FlowMetadata, type FlowVote } from './flowTaste'

const STORAGE = 'tempo.flow.feedback.v1'
type MetadataHint = Pick<FlowVote, 'genre' | 'aliases' | 'seedIds'>
type Saved = { dislikes: FlowVote[]; hints: [string, MetadataHint][] }
function validHint(row: MetadataHint) {
  return !!row && (row.genre == null || typeof row.genre === 'string')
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
// Likes themselves always belong to the library. SC streaming metadata can
// carry a genre that isn't present in the downloaded file's tags.
const hints = new Map(saved.hints)
const likes = new Map<number, FlowVote>()
let dislikes = saved.dislikes
const listening = new Map<string, ListeningVote & { at: number }>()
// The native queue trims its played prefix to 24 entries. Remember recent
// streams separately, including quick skips that carry no taste weight.
const recentStreams = new Map<string, { at: number; row: FlowVote }>()
const DAY = 86_400_000
export function recentFlowStreams() {
  const cutoff = Date.now() - DAY
  return [...recentStreams.values()].filter(item => item.at >= cutoff).map(item => item.row)
}
let historyGeneration = -1
let discardedBefore = 0
let taste = buildFlowTaste(likes.values(), dislikes, listening.values())
const listeners = new Set<() => void>()
function subscribe(notify: () => void) {
  listeners.add(notify)
  return () => { listeners.delete(notify) }
}
export const getFlowTaste = () => taste
export const useFlowTaste = () => useSyncExternalStore(subscribe, getFlowTaste)
export const useFlowDislikes = () => useSyncExternalStore(subscribe, () => dislikes)

function publish() {
  taste = buildFlowTaste(likes.values(), dislikes, listening.values())
  for (const listener of listeners) listener()
}
export function resetFlowListening() {
  historyGeneration++
  discardedBefore = 0
  recentStreams.clear()
  listening.clear()
  publish()
}

// Rehydrate from Tempo's existing listening log and update only at session
// boundaries. The last qualified session wins, including after a replay.
export function learnFlowListening(events: readonly ListeningEvent[]) {
  const now = Date.now()
  let changed = false
  for (const event of events) {
    if (!event.finished || event.generation < historyGeneration) continue
    if (event.generation > historyGeneration) {
      historyGeneration = event.generation
      discardedBefore = 0
      recentStreams.clear()
      listening.clear()
      changed = true
    }
    const at = event.startedAt
    const duration = event.durationSec ?? event.track.durationSec ?? 0
    const key = event.trackKey
    const track = event.track
    if (track.source === 'soundcloud' && event.endReason !== 'error' && now - at <= DAY
      && at > (recentStreams.get(key)?.at ?? 0)) {
      recentStreams.set(key, { at, row: { key, title: track.title, artist: track.artists.join(', '),
        seconds: duration, genre: null, group: track.provenance?.recordingGroup } })
    }
    const skipped = event.endReason === 'next' || event.endReason === 'select'
    if ((!skipped && event.endReason !== 'end') || event.elapsedSec < 1.5 || duration < 20
      || !Number.isFinite(event.coveredSec) || now - at > 60 * 86400000) continue
    const prior = listening.get(key)
    if (at <= discardedBefore || (prior && prior.at >= at)) continue
    // Unique source seconds exclude seeking, waiting and replayed fragments.
    const share = Math.min(1, event.coveredSec / duration)
    const weight = share >= .65 ? .12 + .28 * ((share - .65) / .35)
      : skipped && share < .45 ? -.48 * (1 - share / .45) : 0
    if (!weight) continue
    const row: FlowVote = { key, title: track.title, artist: track.artists.join(', '),
      seconds: duration, genre: track.traits?.genre ?? null, seedIds: track.provenance?.seedIds?.slice(0, 2) }
    const value = weight * Math.exp(-Math.max(0, now - at) / (30 * 86400000))
    listening.set(key, { row, value, at })
    changed = true
  }
  if (recentStreams.size > 64) {
    for (const [key] of [...recentStreams].sort((a, b) => b[1].at - a[1].at).slice(64)) recentStreams.delete(key)
  }
  if (!changed) return
  if (listening.size > 300) {
    for (const [key, entry] of [...listening].sort((a, b) => b[1].at - a[1].at).slice(300)) {
      discardedBefore = Math.max(discardedBefore, entry.at)
      listening.delete(key)
    }
  }
  publish()
}

function save(next: FlowVote[]) {
  localStorage.setItem(STORAGE, JSON.stringify({ dislikes: next, hints: [...hints] }))
  dislikes = next
  publish()
}

function evidence(track: FlowInput) {
  const row = flowVote(track)
  if (!row.key.startsWith('soundcloud:')) return row
  const sc = getKnownSoundCloudTrack(row.key.slice('soundcloud:'.length))
  const hint = hints.get(row.key)
  row.genre ||= sc?.genre || hint?.genre || null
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
  if (liked && row.key.startsWith('soundcloud:') && (row.genre || row.aliases?.length || row.seedIds?.length)) {
    hints.set(row.key, { genre: row.genre, aliases: row.aliases, seedIds: row.seedIds })
  } else if (!liked) hints.delete(row.key)
  if (next !== dislikes || row.key.startsWith('soundcloud:')) {
    try { save(next); return } catch { /* The library like itself has already succeeded. */ }
  }
  publish()
}
