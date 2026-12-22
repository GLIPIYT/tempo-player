import { cleanUploadTitle, uploadCredit } from '../../soundcloud/uploadTitle'
import type { ScTrack } from '../../types/models'
import { normalizeRecordingText, recordingIdentity } from '../recommendations/identity'

const norm = (value: string) => normalizeRecordingText(value).replace(/ё/g, 'е')
const owner = (track: ScTrack) => (track.uploaderName?.trim() || track.artist || '').trim()
const generic = /^(?:intro|outro|untitled|song|track|demo|интро|аутро|без названия)(?:\s*\d+)?$/iu
const unknown = new Set(['unknown', 'various artists', 'неизвестный исполнитель'])
const versionStart = /^(?:slowed|sped[ -]?up|speed[ -]?up|remix|reverb|live|instrumental|cover|acoustic|edit|demo|rework|bootleg|nightcore|karaoke|bass[ -]?boosted|8d|кавер|ремикс|замедлено|ускорено|акустика|инструментал|концертная версия)(?![\p{L}\p{N}])/iu

// Translate version labels only inside brackets or after a separator. A word
// in the song's actual title must keep its original spelling.
function versionLabels(title: string) {
  const translate = (part: string) => part
    .replace(/(?<![\p{L}\p{N}])(?:концертная версия|ремикс|кавер|замедлено|ускорено|акустика|инструментал)(?![\p{L}\p{N}])/giu, word => {
      const labels: Record<string, string> = {
        'концертная версия': 'live', ремикс: 'remix', кавер: 'cover', замедлено: 'slowed',
        ускорено: 'sped up', акустика: 'acoustic', инструментал: 'instrumental',
      }
      return labels[word.toLocaleLowerCase('en-US')] ?? word
    })
  return title.replace(/[([]([^()[\]]+)[)\]]/gu, (whole, label: string) =>
    whole.replace(label, translate(label)))
    .replace(/(\s+-\s+)([^-]+)$/u, (_, dash: string, label: string) => dash + translate(label))
}

// Exact account names remain valid, with explicit official-account suffixes
// also indexed for artists who use a different display name on SoundCloud.
export function flowOwnerKeys(track: ScTrack) {
  const full = norm(owner(track))
  const short = full.replace(/\s+(?:official(?: music)?|официальный(?: аккаунт)?)$/iu, '').trim()
  return [...new Set([full, short].filter(Boolean))]
}

// A title credit can identify a repost even when metadata names the uploader.
export function flowCredit(track: ScTrack) {
  const uploader = owner(track)
  const title = cleanUploadTitle(track.title)
  const metadata = track.metadataArtist?.trim() || ''
  const split = uploadCredit(title, metadata || uploader, true)
  const possible = split?.artist ?? ''
  const rest = split?.title ?? ''
  // Verified accounts sometimes use a dash inside the actual song title.
  const trustedPrefix = !track.uploaderVerified || norm(possible) === norm(metadata)
    || flowOwnerKeys(track).includes(norm(possible))
  const prefix = possible && rest && !versionStart.test(rest) && trustedPrefix
    ? possible : ''
  const conflict = !!(metadata && prefix && norm(metadata) !== norm(prefix)
    && !flowOwnerKeys(track).includes(norm(metadata)))
  const artist = prefix || metadata || uploader
  const songTitle = prefix ? rest : title
  const identity = recordingIdentity({ ...track, title: versionLabels(songTitle), metadataArtist: artist })
  const name = norm(artist)
  const suspect = !track.uploaderVerified && !conflict && !!name && !!uploader
    && !flowOwnerKeys(track).includes(name) && !unknown.has(name)
    && (identity.specificTitle || !!identity.isrc || (identity.title.length >= 3 && !generic.test(identity.title)))
  const explicitArtist = !!(prefix || metadata || track.uploaderVerified)
  return { artist, name, title: songTitle, identity, suspect, conflict, explicitArtist }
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
  const ownerKeys = flowOwnerKeys(candidate)
  if (!from.suspect || !ownerKeys.includes(from.name)) return 0
  const to = flowCredit(candidate)
  if (to.conflict || (to.name !== from.name && !ownerKeys.includes(to.name))
    || (candidate.metadataArtist && norm(candidate.metadataArtist) !== from.name)) return 0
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
    } else if (best && score === level && track.id !== best.id) {
      // Separate uploads can be different masters even on the same account.
      // A shared ISRC and account establish that they refer to one recording.
      const a = flowCredit(best).identity.isrc, b = flowCredit(track).identity.isrc
      if (track.uploaderId !== best.uploaderId || !a || a !== b) ambiguous = true
    }
  }
  return ambiguous ? undefined : best
}
