import { api } from '../../api/client'
import { flowTags, type FlowArtist } from './flowTaste'
import type { ScTrack } from '../../types/models'
import { duplicateConfidence, normalizeRecordingText, recordingIdentity } from '../recommendations/identity'
import { hasSupportedRecommendationTitle } from '../recommendations/title'
import { directStream } from './flowPlaylistCache'
import { chooseOriginal } from './flowCredits'

const normalize = (s?: string | null) => normalizeRecordingText(s ?? '').replace(/ё/g, 'е')
const credit = (track: ScTrack) => track.metadataArtist?.split(/\s*(?:,|;|\s+feat\.?\s+|\s+ft\.?\s+)\s*/iu)[0]?.trim()
const owner = (track: ScTrack) => track.uploaderName || track.artist
function titleArtist(track: ScTrack) {
  const match = track.title.match(/^(.{1,72}?)\s+[-–—]\s+(.+)$/u)
  if (!match || /^(?:slowed|sped up|remix|live|instrumental|cover|кавер|ремикс)(?:$|[^\p{L}])/iu.test(match[2])) return
  return match[1].trim()
}

function artistName(track: ScTrack) {
  const metadata = credit(track)
  const prefix = titleArtist(track)
  // Reposters sometimes put their own username into the publisher field.
  return (prefix && (!metadata || normalize(metadata) === normalize(owner(track))) ? prefix : metadata)
    || owner(track)
}

function eligible(track: ScTrack) {
  return directStream(track) && track.durationMs >= 45_000 && track.durationMs <= 540_000
    && !!track.title.trim() && hasSupportedRecommendationTitle(track.title)
}

// Look for a separate, publicly playable recording. A title alone is not
// sufficient evidence for automatically substituting another upload.
async function findRecording(seed: ScTrack, artist: string): Promise<ScTrack[]> {
  const source = recordingIdentity({ ...seed, metadataArtist: artist })
  if (!source.specificTitle && !source.isrc) return []
  const name = normalize(artist)
  const query = normalize(seed.title).startsWith(name + ' - ') ? seed.title : artist + ' ' + seed.title
  const tracks = await api.scSearchTracks(query.slice(0, 170), 16, 0)
  const original = chooseOriginal(seed, tracks.filter(directStream))
  if (original) return [original]
  for (const track of tracks) {
    if (track.id === seed.id || !directStream(track)) continue
    const exactPrefix = normalize(titleArtist(track)) === name
    const confirmed = normalize(credit(track)) === name
    if (!exactPrefix && !confirmed && !(source.isrc && normalize(owner(track)) === name)) continue
    if (credit(track) && !confirmed && normalize(credit(track)) !== normalize(owner(track))) continue
    const candidate = recordingIdentity({ ...track, metadataArtist: artist })
    if (duplicateConfidence(source, candidate) >= .95) return [track]
  }
  return []
}

async function moreByArtist(seed: ScTrack, name: string) {
  const key = normalize(name)
  const credited = key === normalize(credit(seed))
  let userId = seed.uploaderId
  if (userId && key === normalize(owner(seed))) {
    // When the upload has no release credit, require a verified account.
    if (!credited) {
      const account = await api.scGetArtist(userId)
      if (!account.verified || normalize(account.username) !== key) return []
    }
  } else {
    const matches = (await api.scSearchArtists(name, 6, 0))
      .filter(account => account.verified && normalize(account.username) === key)
    if (matches.length !== 1) return []
    userId = matches[0].id
  }
  const tracks = await api.scArtistTracks(userId, 24, 0)
  return tracks.filter(track => {
    if (!eligible(track) || track.id === seed.id || track.uploaderId !== userId) return false
    const metadata = credit(track)
    if (metadata && normalize(metadata) !== key) return false
    const prefix = titleArtist(track)
    return !prefix || normalize(prefix) === key
  }).slice(0, 10)
}

interface DiscoveryPage {
  expires: number
  tracks: ScTrack[]
}

const pages = new Map<string, DiscoveryPage>()
const pending = new Map<string, Promise<void>>()
let nextLookup = 0

function request(key: string, fetch: () => Promise<ScTrack[]>) {
  const work = fetch().then(tracks => {
    const compact = tracks.map(track => ({ ...track, description: undefined, tags: flowTags(track.tags) }))
    pages.set(key, { tracks: compact, expires: Date.now() + (tracks.length ? 6 : 1) * 3600_000 })
  }).catch(error => {
    if (/\b429\b/.test(String(error))) nextLookup = Date.now() + 15 * 60_000
    pages.set(key, { tracks: [], expires: Date.now() + 10 * 60_000 })
  }).finally(() => { pending.delete(key) })
  pending.set(key, work)
}

// Warm a single explicitly liked SC profile in the same rate budget as
// starter discovery. Never send local artist names to a search service here.
export function likedArtistTracks(likes: readonly FlowArtist[], canRequest: boolean) {
  const now = Date.now()
  for (const [key, page] of pages) if (now >= page.expires) pages.delete(key)
  const artists = likes.filter(item => item.scId).slice(0, 24)
  if (canRequest && !pending.size && now >= nextLookup) {
    const id = artists.find(item => !pages.has('liked:' + item.scId))?.scId
    if (id) {
      nextLookup = now + 60_000
      request('liked:' + id, async () => {
        const tracks = await api.scArtistTracks(id, 32, 0)
        return tracks.filter(track => track.uploaderId === id && eligible(track)).slice(0, 16)
      })
    }
  }
  return () => artists.flatMap(item => pages.get('liked:' + item.scId)?.tracks ?? [])
}

// At most one artist page and one recording search per window, shared by
// repeated Home renders and queue refills. No requests per playlist entry.
export function expandReferences(seeds: ScTrack[], canRequest: boolean) {
  const now = Date.now()
  for (const [key, page] of pages) if (now >= page.expires) pages.delete(key)
  const artists = new Map<string, ScTrack>()
  const recordings = new Map<string, ScTrack>()
  for (const seed of seeds) {
    const name = normalize(artistName(seed))
    if (!name || name === 'unknown') continue
    if (!artists.has(name)) artists.set(name, seed)
    if (!directStream(seed)) recordings.set('recording:' + seed.id, seed)
  }
  if (canRequest && !pending.size && now >= nextLookup) {
    const artist = [...artists].find(([name]) => !pages.has('artist:' + name))
    const recording = [...recordings].find(([id]) => !pages.has(id))
    if (artist || recording) nextLookup = now + 60_000
    if (recording) request(recording[0], () => findRecording(recording[1], artistName(recording[1])))
    if (artist) request('artist:' + artist[0], () => moreByArtist(artist[1], artistName(artist[1])))
  }

  return {
    pending: Promise.all([...pending.values()]),
    read() {
      const extras: { track: ScTrack; seed: ScTrack; replacement: boolean }[] = []
      for (const [key, seed] of recordings) {
        const track = pages.get(key)?.tracks[0]
        if (track) extras.push({ track, seed, replacement: true })
      }
      for (const [name, seed] of artists) {
        for (const track of pages.get('artist:' + name)?.tracks ?? []) {
          extras.push({ track, seed, replacement: false })
        }
      }
      return extras
    },
  }
}
