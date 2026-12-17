import type { ScTrack } from '../../types/models'
import { normalizeRecordingText, recordingIdentity } from '../recommendations/identity'

const norm = (value: string) => normalizeRecordingText(value).replace(/ё/g, 'е')
const owner = (track: ScTrack) => (track.uploaderName || track.artist).trim()
const suffix = /^(?:slowed|sped up|speed up|remix|reverb|live|instrumental|cover|кавер|ремикс|замедлено|ускорено)(?:$|[^\p{L}])/iu
const generic = /^(?:intro|outro|untitled|song|track|demo|интро|аутро|без названия)(?:\s*\d+)?$/iu

// Keep display names intact. A credit in the title may identify a repost
// even if the uploader put their own username into the metadata field.
export function flowCredit(track: ScTrack) {
  const uploader = owner(track)
  const title = track.title.replace(/\s*[–—]\s*/gu, ' - ').trim()
  const split = title.match(/^(.{1,90}?)\s+-\s+(.+)$/u)
  const prefix = split && !suffix.test(split[2]) ? split[1].trim() : ''
  const metadata = track.metadataArtist?.trim() || ''
  const conflict = !!(metadata && prefix && norm(metadata) !== norm(prefix) && norm(metadata) !== norm(uploader))
  const artist = prefix || metadata || uploader
  const identity = recordingIdentity({ ...track, title, metadataArtist: artist })
  const name = norm(artist)
  const suspect = !track.uploaderVerified && !conflict && !!name && !!uploader && name !== norm(uploader)
    && !['unknown', 'various artists', 'неизвестный исполнитель'].includes(name)
    && (identity.specificTitle || !!identity.isrc || (identity.title.length >= 3 && !generic.test(identity.title)))
  const explicitArtist = !!(prefix || metadata || track.uploaderVerified)
  return { artist, name, title: prefix && split ? split[2].trim() : title, identity, suspect, conflict, explicitArtist }
}

export function soundCloudSongLink(url?: string | null) {
  if (!url) return
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' || !['soundcloud.com', 'www.soundcloud.com'].includes(parsed.hostname)
      || parsed.username || parsed.password || parsed.port || !/^\/[^/]+\/[^/]+\/?$/u.test(parsed.pathname)
      || parsed.searchParams.has('secret_token')) return
    return parsed.origin + parsed.pathname
  } catch { return }
}

/** Match the recording before evaluating the account. A title, search rank,
 * follower count or verified badge alone is never sufficient. */
export function originalConfidence(source: ScTrack, candidate: ScTrack) {
  if (source.id === candidate.id || !candidate.uploaderId || candidate.uploaderId === source.uploaderId
    || !soundCloudSongLink(candidate.permalinkUrl)) return 0
  const from = flowCredit(source)
  if (!from.suspect || norm(owner(candidate)) !== from.name) return 0
  const to = flowCredit(candidate)
  if (to.conflict || to.name !== from.name || (candidate.metadataArtist && norm(candidate.metadataArtist) !== from.name)) return 0
  const a = from.identity, b = to.identity
  if (a.title !== b.title || a.version !== b.version || !a.durationSec || !b.durationSec) return 0
  if (a.isrc && b.isrc && a.isrc !== b.isrc) return 0
  const sameCode = !!a.isrc && a.isrc === b.isrc
  if (!sameCode && (generic.test(a.title) || a.title.length < 3)) return 0
  if (Math.abs(a.durationSec - b.durationSec) > Math.min(3, Math.max(1.5, a.durationSec * .01))) return 0
  if (candidate.uploaderVerified === true) return sameCode ? 4 : 3
  // An unverified name match needs corroboration from release metadata.
  return sameCode && candidate.metadataArtist ? 2 : 1
}

export function chooseOriginal(source: ScTrack, tracks: readonly ScTrack[]) {
  let best: ScTrack | undefined
  let level = 1
  let ambiguous = false
  for (const track of tracks) {
    const score = originalConfidence(source, track)
    if (score > level) {
      best = track
      level = score
      ambiguous = false
    } else if (best && score === level && track.uploaderId !== best.uploaderId) ambiguous = true
  }
  return ambiguous ? undefined : best
}
