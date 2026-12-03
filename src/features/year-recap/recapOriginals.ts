import { api } from '../../api/client'
import { scTrackToUnified } from '../../providers/soundcloudProvider'
import { canPlaySoundCloudTrack } from '../../soundcloud/playability'
import type { ScTrack, Track, UnifiedTrack } from '../../types/models'
import { normalizeProviderSearchQuery } from '../../utils/searchText'

const coverMarker = /[([{]\s*(?:cover(?:\s+(?:by|of)\s+[^)\]}]+)?|кавер(?:\s+на\s+[^)\]}]+)?)\s*[)\]}]/giu
const alternateVersion = /(?:\b(?:cover|remix|sped[ -]?up|slowed|karaoke|nightcore)\b|(?:^|[^\p{L}])кавер(?:$|[^\p{L}]))/iu
const nameKey = (name: string) => name.normalize('NFKC').toLowerCase().replace(/ё/g, 'е')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

function splitTitle(value: string) {
  const [artist, ...title] = value.trim().split(/\s+[-—–]\s+/u)
  return title.length ? { artist: nameKey(artist), title: nameKey(title.join(' ')) }
    : { artist: '', title: nameKey(artist) }
}

export function originalQuery(title: string): string {
  const named = title.match(/[([{]\s*(?:cover\s+of|кавер\s+на)\s+([^)\]}]+)[)\]}]/iu)
  return named?.[1].trim() || title.replace(coverMarker, ' ').replace(/\s+/g, ' ').trim()
}

export function findOriginalCandidate(cover: Pick<Track, 'source' | 'externalId' | 'artistName'>, query: string, results: readonly ScTrack[]): ScTrack | undefined {
  const wanted = splitTitle(query)
  if (!wanted.title) return undefined
  const coverArtist = nameKey(cover.artistName ?? '')
  const candidates = results.flatMap(track => {
    if (!canPlaySoundCloudTrack(track) || alternateVersion.test(track.title)
      || (cover.source === 'soundcloud' && track.id === cover.externalId)) return []

    const candidate = splitTitle(track.title)
    if (candidate.title !== wanted.title && nameKey(track.title) !== nameKey(query)) return []
    const creditedArtist = nameKey(track.metadataArtist || track.artist)
    const artist = candidate.artist || creditedArtist
    if (wanted.artist && wanted.artist !== artist && wanted.artist !== creditedArtist) return []
    if (coverArtist && artist === coverArtist) return []
    const score = Number(Boolean(track.isrc)) * 4 + Number(Boolean(track.metadataArtist)) * 2
    return [{ track, artist, score }]
  }).sort((a, b) => b.score - a.score)
  const best = candidates[0]
  if (!best || candidates.some(other => other.score === best.score && other.artist !== best.artist)) return undefined
  return best.track
}

/** Search while the year's history is opening, with a shared deadline for slow providers. */
export async function collectRecapOriginals(covers: readonly Track[]): Promise<ReadonlyMap<number, UnifiedTrack>> {
  const originals = new Map<number, UnifiedTrack>()
  if (!covers.length) return originals
  const queries = new Map<string, Promise<ScTrack[]>>()
  let expired = false
  let next = 0
  let timer: number | undefined
  const deadline = new Promise<void>(resolve => { timer = window.setTimeout(resolve, 3200) })
  const search = async () => {
    while (!expired && next < covers.length) {
      const cover = covers[next++]
      const query = normalizeProviderSearchQuery(originalQuery(cover.title))
      if (!query) continue
      const results = queries.get(query) ?? api.scSearchTracks(query, 12, 0).catch(() => [])
      queries.set(query, results)
      const matches = await results
      if (expired) break
      const original = findOriginalCandidate(cover, query, matches)
      if (original) originals.set(cover.id, scTrackToUnified(original))
    }
  }
  try {
    await Promise.race([Promise.all([search(), search()]), deadline])
    return originals
  } finally {
    expired = true
    window.clearTimeout(timer)
  }
}
