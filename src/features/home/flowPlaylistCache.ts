import { api } from '../../api/client'
import { canPlaySoundCloudTrack } from '../../soundcloud/playability'
import type { ScTrack } from '../../types/models'
import { flowSourceIds } from './flowPlaylists'
import { flowTags } from './flowTaste'

const HOUR = 3600_000
const REFRESH = 12 * HOUR
const MAX_STALE = 7 * 24 * HOUR
const prefix = 'tempo.flow.set.v2.'
const maxTracks = 48
type Page = { time: number; tracks: ScTrack[] }
const pages = new Map<string, Page>()
const retryAt = new Map<string, number>()
let initialized = false
let inFlight: Promise<void> | undefined
let nextFetch = 0

// A protected reference can still tell us what to recommend. Keep it as
// metadata only. Only ordinary full streams go into the onboarding queue.
export function directStream(track: ScTrack) {
  return canPlaySoundCloudTrack(track) && (track.hasHls || track.hasProgressive)
}

function usable(track: ScTrack) {
  return !!track && typeof track.id === 'string' && /^\d+$/.test(track.id)
    && typeof track.title === 'string' && !!track.title.trim() && typeof track.artist === 'string'
    && typeof track.durationMs === 'number' && track.durationMs >= 20_000 && track.durationMs <= 12 * 60_000
    && (track.genre == null || typeof track.genre === 'string')
    && (track.metadataArtist == null || typeof track.metadataArtist === 'string')
    && (track.uploaderName == null || typeof track.uploaderName === 'string')
    && (track.uploaderId == null || typeof track.uploaderId === 'string')
    && (track.isrc == null || typeof track.isrc === 'string')
    && track.streamable === true
}

// Called only for a new listener starting an online flow. No artwork bytes,
// audio, descriptions or playlist membership are added to the library.
export function cachedFlowSets() {
  const now = Date.now()
  if (!initialized) {
    initialized = true
    for (const id of flowSourceIds) {
      try {
        const page = JSON.parse(localStorage.getItem(prefix + id) ?? 'null') as Page | null
        if (page && Number.isFinite(page.time) && page.time <= now && Array.isArray(page.tracks)) {
          pages.set(id, { time: page.time, tracks: page.tracks.slice(0, maxTracks).filter(usable) })
        }
      } catch { /* Read other playlists even if this cache entry is corrupt. */ }
    }
  }
  for (const [id, page] of pages) if (now - page.time > MAX_STALE) pages.delete(id)
  return pages
}

async function fetchPage(id: string) {
  try {
    const { playlist, tracks } = await api.scGetPlaylist(id)
    if (playlist.id !== id || (!tracks.length && playlist.trackCount > 0)) throw new Error('Missing playlist data')
    const seen = new Set<string>()
    const selected: ScTrack[] = []
    let count = 0
    for (const track of tracks) {
      if (!usable(track) || seen.has(track.id)) continue
      seen.add(track.id)
      // Sample the whole set instead of always playing the first page.
      const index = count < maxTracks ? count : Math.floor(Math.random() * (count + 1))
      count++
      if (index < maxTracks) selected[index] = { ...track, description: undefined, tags: flowTags(track.tags) }
    }
    const page = { time: Date.now(), tracks: selected }
    pages.set(id, page)
    try { localStorage.setItem(prefix + id, JSON.stringify(page)) } catch { /* Session cache still works. */ }
    retryAt.delete(id)
  } catch (error) {
    retryAt.set(id, Date.now() + 10 * 60_000)
    if (/\b429\b/.test(String(error))) nextFetch = Date.now() + 15 * 60_000
  }
}

// Share the request budget between the Home preview, onboarding and the
// queue. A cached set can play immediately while other directions rotate in.
export async function loadFlowSets(order: string[], canRequest: boolean) {
  const cache = cachedFlowSets()
  if (!canRequest || !order.length) return cache
  const now = Date.now()
  const ready = [...cache.values()].some(page => page.tracks.some(directStream))
  if (!inFlight && now >= nextFetch) {
    const ids = order.filter(id => now - (cache.get(id)?.time ?? 0) >= REFRESH && now >= (retryAt.get(id) ?? 0))
      .slice(0, 2)
    if (ids.length) {
      nextFetch = now + (ready ? 60_000 : 20_000)
      inFlight = Promise.all(ids.map(fetchPage)).then(() => { inFlight = undefined })
    }
  }
  if (!ready && inFlight) {
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([inFlight, new Promise<void>(resolve => { timer = setTimeout(resolve, 2200) })])
    clearTimeout(timer)
  }
  return cache
}
