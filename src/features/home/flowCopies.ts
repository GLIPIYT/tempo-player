import { getKnownSoundCloudTrack } from '../../soundcloud/cacheMetadata'
import { flowKey, flowVote, voteTraits, type FlowInput, type FlowVote } from './flowTaste'

const noisy = /(?:\.(?:mp3|wav|flac|m4a|ogg|aac)$|(?:^|[\s([{])(?:re[ -]?upload(?:ed)?|перезалив|repost|репост)(?![\p{L}\p{N}])|[([](?:www\.)?[\w.-]+\.(?:net|ru|com|org)[)\]])/iu

// This is a soft sequencing signal, never proof that two recordings match.
export function possibleRepost(track: FlowInput, known?: FlowVote) {
  const key = flowKey(track)
  if (!key.startsWith('soundcloud:')) return false
  const sc = 'durationMs' in track ? track : getKnownSoundCloudTrack(key.slice(11))
  if (sc?.uploaderVerified) return false
  const row = known ?? flowVote(sc ?? track)
  if (noisy.test(row.title)) return true
  const { artists, prefix } = voteTraits(row)
  if (!artists.length || (!prefix && !sc?.metadataArtist)) return false
  const owner = (sc?.uploaderName || sc?.artist || row.artist).normalize('NFKC').toLowerCase()
    .replace(/ё/g, 'е').replace(/\s+(?:official(?: music)?|официальный аккаунт)$/u, '')
    .replace(/[^\p{L}\p{N}]/gu, '')
  return !!owner && owner !== artists[0]
}

type Entry<T> = { value: T; seconds: number; isrc?: string; explicit: boolean }
const validCode = (code?: string | null) => {
  const value = code?.replace(/[\s-]/gu, '').toUpperCase()
  return value && /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/u.test(value) ? value : undefined
}

// Transient evidence only. A reversed "title — artist" or a long identical
// filename can keep a copy out of the rotation, never rewrite library IDs.
export class FlowCopies<T> {
  private readonly rows = new Map<string, Entry<T>[]>()

  private identity(row: FlowVote) {
    const { recording, artists, song, versions, prefix } = voteTraits(row)
    const isrc = validCode(row.isrc)
    const version = versions.join('+')
    const keys: string[] = []
    if (recording) keys.push(recording)
    if (isrc) keys.push('code:' + isrc + '/' + version)
    if (song.length >= 3 && artists[0]?.length >= 3) {
      keys.push('pair:' + [artists[0], song].sort().join('/') + '/' + version)
    }
    // Broad title-only collisions are unsafe for short names like "Home".
    if (row.key.startsWith('soundcloud:') && song.replace(/\d/gu, '').length >= 13) {
      keys.push('title:' + song + '/' + version)
    }
    return { keys, isrc, explicit: prefix }
  }

  add(row: FlowVote, value: T) {
    if (!row.seconds || row.seconds <= 0) return
    const { keys, isrc, explicit } = this.identity(row)
    const entry = { value, seconds: row.seconds, isrc, explicit }
    for (const key of keys) {
      const entries = this.rows.get(key)
      if (entries) entries.push(entry)
      else this.rows.set(key, [entry])
    }
  }

  find(row: FlowVote): T | undefined {
    const seconds = row.seconds
    if (!seconds || seconds <= 0) return
    const { keys, isrc, explicit } = this.identity(row)
    for (const key of keys) {
      const entries = this.rows.get(key)
      if (!entries) continue
      for (const other of entries) {
        if (isrc && other.isrc && isrc !== other.isrc) continue
        if (key.startsWith('pair:') && !explicit && !other.explicit) continue
        const titleOnly = key.startsWith('title:')
        if (titleOnly && explicit && other.explicit) continue
        const tolerance = titleOnly ? 1 : Math.max(3, Math.min(seconds, other.seconds) * .018)
        if (Math.abs(seconds - other.seconds) <= tolerance) return other.value
      }
    }
  }
}
