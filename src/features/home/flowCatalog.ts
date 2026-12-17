import { invoke } from '@tauri-apps/api/core'
import { useSyncExternalStore } from 'react'
import { getSettings } from '../../state/settings'
import type { ScTrack } from '../../types/models'
import { normalizeRecordingText } from '../recommendations/identity'
import { flowCredit, soundCloudSongLink } from './flowCredits'

export interface CatalogRecording {
  id: string
  artist: string
  title: string
  detail: string
  durationMs: number | null
  isrcs: string[]
  tags: string[]
}

export function catalogMatch(track: ScTrack, results: CatalogRecording[], isSearch = false) {
  const { identity, conflict, name, explicitArtist } = flowCredit(track)
  if (conflict || !name || !identity.durationSec) return
  const matches = results.filter(row => {
    if (row.detail || !row.durationMs || Math.abs(track.durationMs - row.durationMs) > 2500) return false
    // A fan upload can carry the real ISRC but no artist in its title or
    // metadata. Only then can a confirmed catalog credit supersede the account.
    if (!row.artist.trim() || ((explicitArtist || !identity.isrc)
      && normalizeRecordingText(row.artist).replace(/ё/g, 'е') !== name)) return false
    if (normalizeRecordingText(row.title) !== identity.title || identity.version !== 'original') return false
    if (identity.isrc) return (isSearch && !row.isrcs.length) || row.isrcs.includes(identity.isrc)
    return identity.specificTitle
  })
  return matches.length === 1 ? matches[0] : undefined
}

export function mergeCatalogTrack(track: ScTrack, row: CatalogRecording): ScTrack {
  const tags = [...new Set([...row.tags.slice(0, 4), ...(track.tags ?? [])])].slice(0, 12)
  const { explicitArtist, name } = flowCredit(track)
  const credit = !explicitArtist && name !== normalizeRecordingText(row.artist).replace(/ё/g, 'е')
  return { ...track, tags, isrc: track.isrc || (row.isrcs.length === 1 ? row.isrcs[0] : null),
    metadataArtist: credit ? row.artist : track.metadataArtist }
}

// Keep only bounded, in-memory metadata. The catalog is opt-in and is never
// consulted for private SoundCloud links, local files or the playback clock.
const records = new Map<string, CatalogRecording | null>()
const listeners = new Set<() => void>()
function subscribe(notify: () => void) {
  listeners.add(notify)
  return () => { listeners.delete(notify) }
}
let busy = false
let retryAt = 0
const enabled = () => getSettings().soundcloud.flowMusicBrainz && getSettings().soundcloud.mixSoundCloudIntoFlow
  && globalThis.navigator?.onLine !== false
export function withCatalog(track: ScTrack) {
  const row = records.get(track.id)
  return row && enabled() ? mergeCatalogTrack(track, row) : track
}
export function flowCatalogTags(id: string) {
  const row = records.get(id)
  return row && enabled() ? row.tags : undefined
}
export function useCatalogInfo(id?: string | null) {
  const row = useSyncExternalStore(subscribe, () => id ? records.get(id) : undefined)
  if (!row || !enabled()) return ''
  const info = [...row.tags.slice(0, 3), ...(row.isrcs.length === 1 ? ['ISRC ' + row.isrcs[0]] : [])]
  return info.length ? '\nMusicBrainz · ' + info.join(' · ') : ''
}
const request = (artist: string, title: string, isrc: string | null, mbid: string | null) =>
  invoke<CatalogRecording[]>('flow_catalog', { artist, title, isrc, mbid })

async function lookup(track: ScTrack) {
  const { identity, artist } = flowCredit(track)
  const rows = await request(identity.isrc ? '' : artist, identity.isrc ? '' : identity.title, identity.isrc, null)
  const hit = catalogMatch(track, rows, true)
  if (!hit) return
  const confirmed = catalogMatch(track, [hit])
  if (confirmed && hit.tags.length) return hit
  // The search index may omit genres even when the recording has tags.
  await new Promise(resolve => setTimeout(resolve, 1350))
  if (!enabled()) return
  const details = await request('', '', null, hit.id)
  return catalogMatch(track, details.filter(row => row.id === hit.id)) ?? confirmed
}

export function warmFlowCatalog(candidates: ScTrack[]) {
  if (busy || Date.now() < retryAt || !enabled()) return
  const track = candidates.find(item => {
    if (records.has(item.id) || !soundCloudSongLink(item.permalinkUrl)) return false
    const { identity, conflict } = flowCredit(item)
    return !conflict && identity.version === 'original' && (!!identity.isrc || identity.specificTitle)
  })
  if (!track) return
  busy = true
  retryAt = Date.now() + 5500
  void lookup(track).then(row => {
    if (!enabled()) return
    records.set(track.id, row ?? null)
    if (records.size > 320) records.delete(records.keys().next().value!)
    if (row) for (const notify of listeners) notify()
  }).catch(() => { retryAt = Date.now() + 120_000 }).finally(() => { busy = false })
}
