import { useSyncExternalStore } from 'react'
import { api } from '../../api/client'
import type { ScTrack, Track, UnifiedTrack } from '../../types/models'
import { getKnownSoundCloudTrack, rememberSoundCloudTrack } from '../../soundcloud/cacheMetadata'
import { transientSoundCloudTrack } from '../../utils/transientTracks'
import { scTrackToUnified } from '../../providers/soundcloudProvider'
import { chooseOriginal, flowCredit, flowOwnerKeys, originalConfidence, soundCloudSongLink } from './flowCredits'
import { beforeCatalog, withCatalog } from './flowCatalog'
import { flowMetrics } from './flowMetrics'
import { eligibleForFlow } from './flowEligibility'
import { directStream } from './flowPlaylistCache'
import type { FlowCandidate } from './flowRanking'
import type { FlowTaste } from './flowTaste'

// Only retain positive matches for this session. Both an earlier upload and
// the artist's recording can occur in search, cached pages or a saved queue.
const originals = new Map<string, ScTrack>()
const attempts = new Map<string, number>()
let revision = 0
const listeners = new Set<() => void>()
function subscribe(notify: () => void) {
  listeners.add(notify)
  return () => { listeners.delete(notify) }
}
export const useFlowOriginals = () => useSyncExternalStore(subscribe, () => revision)
let busy = false
let nextSearch = 0

function remember(source: ScTrack, match: ScTrack) {
  if (originals.get(source.id)?.id === match.id) return
  flowMetrics.mark('originalsFound', source.id)
  const raw = beforeCatalog(source)
  if (raw && originalConfidence(raw, match) < 2) flowMetrics.mark('mbAssistedFound', source.id)
  const compact = { ...match, description: undefined, tags: match.tags?.slice(0, 12) }
  originals.set(source.id, compact)
  if (originals.size > 400) originals.delete(originals.keys().next().value!)
  rememberSoundCloudTrack(compact)
  revision++
  for (const notify of listeners) notify()
}

export function resolvePoolOriginals(candidates: FlowCandidate[], allowed: (item: FlowCandidate) => boolean) {
  const owners = new Map<string, ScTrack[]>()
  for (const item of candidates) {
    for (const track of [item.track, ...(item.alternates ?? [])]) {
      if (!track.uploaderId) continue
      for (const owner of flowOwnerKeys(track)) {
        const bucket = owners.get(owner) ?? []
        bucket.push(track)
        owners.set(owner, bucket)
      }
    }
  }
  const result: FlowCandidate[] = []
  for (const item of candidates) {
    const source = withCatalog(item.track)
    const credit = flowCredit(source)
    const match = originals.get(source.id) ?? (credit.suspect ? chooseOriginal(source, owners.get(credit.name) ?? []) : undefined)
    if (!match) { result.push({ ...item, track: source }); continue }
    const replacement = { ...item, track: withCatalog(match), replacedId: source.id }
    if (!allowed(replacement)) continue
    remember(source, match)
    // A verified page is useful even if the full stream is unavailable.
    result.push(directStream(match) ? replacement : { ...item, track: source })
  }
  return result
}

export function flowSource(track: Track | UnifiedTrack): ScTrack | undefined {
  if (track.source !== 'soundcloud') return
  const unified = 'sourceId' in track
  const id = unified ? track.sourceId : track.externalId
  if (!id) return
  const cached = getKnownSoundCloudTrack(id)
  if (cached) return cached
  const artist = unified ? track.artists[0] : track.artistName
  if (!artist) return
  return {
    id, artist, title: track.title, durationMs: (track.durationSec ?? 0) * 1000,
    uploaderName: artist, uploaderId: unified ? track.artistSourceId : undefined,
    permalinkUrl: unified ? track.externalUrl : null, artworkUrl: null, artistAvatarUrl: null,
    streamable: true, hasHls: false, hasProgressive: false,
  }
}

async function findOriginal(source: ScTrack) {
  const { artist, title } = flowCredit(source)
  const hits = await api.scSearchTracks((artist + ' ' + title).slice(0, 170), 18, 0)
  const best = chooseOriginal(source, hits)
  if (best) return best
  // An ambiguous corroborated match must not be overridden by a weaker hit.
  if (hits.some(hit => originalConfidence(source, hit) > 1)) return
  // Some SC search responses omit the user's verification flag. Resolve
  // only one exact account, never the first fuzzy search hit.
  const possible = hits.filter(hit => originalConfidence(source, hit) === 1)
  const candidate = possible[0]
  if (!candidate?.uploaderId || possible.some(t => t.uploaderId !== candidate.uploaderId)) return
  const account = await api.scGetArtist(candidate.uploaderId)
  if (account.id !== candidate.uploaderId || !account.verified) return
  return chooseOriginal(source, possible.map(hit => ({
    ...hit, uploaderName: account.username, uploaderVerified: true,
  })))
}

// One background lookup at a time even when playback, preview and queue
// updates overlap. Negative cache entries expire, rate limits pause discovery.
export function warmOriginals(tracks: readonly (Track | UnifiedTrack)[]) {
  const now = Date.now()
  if (busy || nextSearch > now || globalThis.navigator?.onLine === false) return
  for (const track of tracks) {
    const raw = flowSource(track)
    if (!raw || originals.has(raw.id) || (attempts.get(raw.id) ?? 0) > now) continue
    const source = withCatalog(raw)
    if (!flowCredit(source).suspect || !soundCloudSongLink(source.permalinkUrl)) continue
    busy = true
    nextSearch = now + 6500
    attempts.set(source.id, now + 30 * 60_000)
    if (attempts.size > 512) attempts.delete(attempts.keys().next().value!)
    flowMetrics.count('scSearches')
    void findOriginal(source).then(match => {
      if (match) remember(source, match)
    }).catch(error => {
      flowMetrics.count('scSearchErrors')
      attempts.set(source.id, Date.now() + 120_000)
      nextSearch = Date.now() + (/429|rate limit/i.test(String(error)) ? 15 * 60_000 : 30_000)
    }).finally(() => { busy = false })
    return
  }
}

export function originalFor(id: string | null | undefined) {
  return id ? originals.get(id) : undefined
}

// The controller's refresh operation replaces only the generated tail. Skip
// mixed queues entirely so a user's manual additions never move.
export function originalTail(queue: UnifiedTrack[], index: number, feedback: FlowTaste,
  recent: (track: ScTrack) => boolean) {
  const tail = queue.slice(index + 1)
  if (!tail.length || tail.length > 64 || tail.some(item => item.homeMixKey !== 'mix' || !item.flowEntry)) return
  const ids = new Set(queue.filter(item => item.source === 'soundcloud').map(item => item.sourceId))
  let changed = false
  const result = tail.flatMap(item => {
    if (!item.flowPick || item.source !== 'soundcloud' || item.dbId != null) return [item]
    const match = originalFor(item.sourceId)
    if (!match) return [item]
    if (!eligibleForFlow(withCatalog(match), feedback) || ids.has(match.id) || recent(match)) {
      changed = true
      return []
    }
    if (!directStream(match)) return [item]
    changed = true
    ids.add(match.id)
    return [flowMetrics.stage({
      ...scTrackToUnified(withCatalog(match)), homeMixKey: item.homeMixKey, flowEntry: item.flowEntry, flowArtist: item.flowArtist,
      flowPick: item.flowPick, flowSpacing: item.flowSpacing, homeMixRank: item.homeMixRank,
      provenance: item.provenance, selectionReason: item.selectionReason,
    }, item.sourceId)]
  })
  return changed ? result : undefined
}

export function originalLink(track: Track, queued?: UnifiedTrack) {
  if (track.source !== 'soundcloud') return
  const original = originalFor(track.externalId)
  return soundCloudSongLink(original?.permalinkUrl ?? queued?.externalUrl ?? flowSource(track)?.permalinkUrl)
}

// Only replace generated discoveries. Saved files and ordinary library picks
// retain their playback identity, even when a better public link was found.
export function originalPreview(tracks: Track[], taste: FlowTaste, recent?: (track: ScTrack) => boolean) {
  const ids = new Set(tracks.filter(track => track.source === 'soundcloud').map(track => track.externalId))
  return tracks.flatMap(track => {
    if (track.source !== 'soundcloud' || track.id >= 0) return [track]
    const original = originalFor(track.externalId)
    if (!original) return [track]
    if (ids.has(original.id) || !eligibleForFlow(withCatalog(original), taste) || recent?.(original)) return []
    if (!directStream(original)) return [track]
    ids.add(original.id)
    rememberSoundCloudTrack(original)
    return [flowMetrics.choice({ ...transientSoundCloudTrack(original), provenance: track.provenance },
      { replacedId: track.externalId ?? undefined })]
  })
}
