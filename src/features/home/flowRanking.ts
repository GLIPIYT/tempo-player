import type { ScTrack, Track } from '../../types/models'
import { canPlaySoundCloudTrack } from '../../soundcloud/playability'
import { transientSoundCloudTrack } from '../../utils/transientTracks'
import { normalizeRecordingText, recordingIdentity } from '../recommendations/identity'
import { flowKey, type FlowTaste } from './flowTaste'
import type { StarterPlan } from './flowStarter'
import { beforeCatalog } from './flowCatalog'
import { flowMetrics } from './flowMetrics'
import { flowVariation } from './flowVariation'
import { ARTIST_GAP, ArtistWindow } from './flowArtists'

export interface FlowCandidate {
  track: ScTrack
  alternates?: readonly ScTrack[]
  replacedId?: string
  group: string
  seeds: string[]
  origins: string[]
  affinity: number
  sound?: number
}

const norm = (value: string | null | undefined) => normalizeRecordingText(value ?? '').replace(/ё/g, 'е')
const compact = (value: string) => norm(value).replace(/[^\p{L}\p{N}]/gu, '')
export const sourceKey = flowKey
const weight = (track: Track, liked: ReadonlySet<number>, feedback?: FlowTaste) => {
  const plays = Math.max(0, track.playCount)
  // The legacy counter includes wheel taps and changing songs at 89%.
  // Prefer actual listening evidence when available.
  const skips = (feedback?.seedStrength(track) ?? 0) > 0 ? 0 : Math.max(0, track.skipCount - 1)
  const completion = (plays + 2) / (plays + skips + 2)
  return Math.min(1, Math.log1p(plays) / Math.log(21)) * completion + (liked.has(track.id) ? .45 : 0)
}

// Prioritize the hour's songs and fill sparse histories from the user's own
// library. Prefer a local copy to another upload of the same recording.
export function flowBase(hour: Track[], library: Track[], liked: ReadonlySet<number>, feedback?: FlowTaste, rotation?: string,
  previousArtists: readonly string[] = []) {
  const seen = new Set<string>()
  const songs = [...hour, ...library].filter(track => {
    const key = sourceKey(track)
    if (seen.has(key) || (track.durationSec != null && track.durationSec < 20) || feedback?.isBlocked(track)) return false
    seen.add(key)
    return true
  })
  const head = new Set(hour)
  const ranked: { song: Track; artist: string; score: number }[] = []
  const copies = new Map<string, number>()
  songs.forEach((song, i) => {
    const artist = norm(song.artistName)
    const title = norm(song.title)
    const name = title.startsWith(artist + ' - ') ? title.slice(artist.length + 3) : title
    const key = feedback?.recordingKey(song) ?? artist + '\n' + name
    const variation = rotation === undefined ? 0 : .38 * flowVariation(rotation + '/' + sourceKey(song))
    const score = (head.has(song) ? 2 : 0) + weight(song, liked, feedback) - i / 2000 + (feedback?.score(song) ?? 0) + variation
    const other = copies.get(key)
    if (artist && other != null && sameLength(ranked[other].song.durationSec, song.durationSec)) {
      ranked[other].score = Math.max(ranked[other].score, score)
      if (song.source === 'local' && ranked[other].song.source !== 'local') ranked[other].song = song
      return
    }
    copies.set(key, ranked.length)
    ranked.push({ song, artist: feedback?.artistKey(song) ?? artist, score })
  })
  const counts = new Map<string, number>()
  const result: Track[] = []
  const artists = new ArtistWindow(previousArtists)
  while (ranked.length && result.length < 24) {
    let best = -Infinity, bestTier = -1, index = 0
    for (let i = 0; i < ranked.length; i++) {
      const { score, artist } = ranked[i]
      const tier = artists.priority(artist)
      const adjusted = score - (artist ? (counts.get(artist) ?? 0) * .32 : 0)
      if (tier > bestTier || (tier === bestTier && adjusted > best)) {
        best = adjusted; bestTier = tier; index = i
      }
    }
    const { song, artist } = ranked.splice(index, 1)[0]
    result.push(song)
    artists.add(artist)
    counts.set(artist, (counts.get(artist) ?? 0) + 1)
  }
  return result
}

function recording(track: ScTrack, artists: Set<string>) {
  const prefix = norm(track.title).split(' - ')[0]
  const identity = recordingIdentity(track, artists.has(prefix) ? [prefix] : [track.artist])
  const artist = norm(identity.artist || track.artist)
  return {
    artist, title: identity.title,
    key: JSON.stringify([compact(artist), compact(identity.title), identity.version]),
    seconds: identity.durationSec,
  }
}

function libraryRecording(track: Track) {
  const artist = track.artistName ?? ''
  return recording({
    id: String(track.id), title: track.title, artist, metadataArtist: artist,
    durationMs: (track.durationSec ?? 0) * 1000, artworkUrl: null, artistAvatarUrl: null,
    permalinkUrl: null, streamable: false, hasProgressive: false, hasHls: false,
  }, new Set())
}

function sameLength(a: number | null, b: number | null) {
  return a != null && b != null && Math.abs(a - b) <= Math.max(3, Math.min(a, b) * .018)
}

export function blendFlow(base: Track[], library: Track[], candidates: FlowCandidate[], liked: ReadonlySet<number>,
  spacing?: number, preceding = 0, feedback?: FlowTaste, starter?: StarterPlan, rotation?: string,
  previousArtists: readonly string[] = []) {
  const pure = spacing === 0
  if (pure) base = []
  else if (feedback?.blocked.size) base = base.filter(track => !feedback.isBlocked(track))
  if (!candidates.length || (!pure && !base.length)) return base
  const byId = new Map<string, Track>()
  const byRecording = new Map<string, Track[]>()
  const artists = new Set<string>()
  const artistTaste = new Map<string, number>()
  const genreTaste = new Map<string, number>()
  const artistKey = (track: Track | undefined) => track ? feedback?.artistKey(track) ?? norm(track.artistName) : ''
  const taste = new Map<string, number>()
  const inFlow = new Set(base.map(sourceKey))
  const baseRecordings = new Set<string>()
  for (const track of [...base, ...library]) {
    const id = sourceKey(track)
    if (byId.has(id) || feedback?.isBlocked(track)) continue
    byId.set(id, track)
    const artist = norm(track.artistName)
    const genre = norm(track.genre)
    const strength = weight(track, liked, feedback)
    taste.set(id, strength)
    if (artist) {
      artists.add(artist)
    }
    const credit = artistKey(track)
    if (credit) artistTaste.set(credit, Math.max(artistTaste.get(credit) ?? 0, strength))
    if (genre) genreTaste.set(genre, Math.max(genreTaste.get(genre) ?? 0, strength))
  }
  // Restrict expensive version parsing to titles present in this batch.
  const identities = candidates.map(item => recording(item.track, artists))
  const titles = new Set(identities.map(item => compact(item.title)))
  for (const track of byId.values()) {
    const title = norm(track.title).split(' - ').at(-1) ?? ''
    if (!titles.has(compact(title)) && !/[([]| - /u.test(norm(track.title))) continue
    const { key } = libraryRecording(track)
    if (inFlow.has(sourceKey(track))) {
      baseRecordings.add(key)
      if (feedback) baseRecordings.add(feedback.recordingKey(track) ?? key)
    }
    const rows = byRecording.get(key) ?? []
    rows.push(track)
    byRecording.set(key, rows)
  }

  type Pick = { artist: string; key: string; score: number; track: Track; origin: string; id: string }
  const pool = new Map<string, Pick>()
  const groups = new Set<string>()
  candidates.forEach((item, index) => {
    const sc = item.track
    if (feedback?.isBlocked(sc, item.group)) return
    if (!canPlaySoundCloudTrack(sc) || sc.durationMs < 20_000 || !sc.title.trim()) return
    const { key: catalogKey, artist, seconds } = identities[index]
    const key = feedback?.recordingKey(sc) ?? catalogKey
    if (inFlow.has('soundcloud:' + sc.id) || baseRecordings.has(key) || baseRecordings.has(catalogKey) || groups.has(item.group)) return
    const copies = byRecording.get(catalogKey)?.filter(track => artist && sameLength(track.durationSec, seconds))
    const local = copies?.find(track => track.source === 'local') ?? byId.get('soundcloud:' + sc.id) ?? copies?.[0]
    if (local && local.skipCount >= 3 && local.skipCount > local.playCount * 2 && !liked.has(local.id)
      && (feedback?.seedStrength(local) ?? 0) <= 0) return

    const confirmations = new Set(item.origins).size
    const seed = Math.max(0, ...item.seeds.map(id => feedback?.blocked.has(id) ? 0
      : Math.max(taste.get(id) ?? 0, starter ? feedback?.channelVote(id) ?? 0 : 0)))
    const credit = feedback?.artistKey(sc) ?? artist
    const familiarArtist = artistTaste.get(credit) ?? 0
    const genre = genreTaste.get(norm(sc.genre)) ?? 0
    // Existing taste affinity includes completion, language, tempo and audio
    // evidence when available. Bound it so a second independent seed matters.
    const tasteScore = feedback?.score(sc) ?? 0
    // Measure a real change in relevance, not just a successful lookup.
    const raw = beforeCatalog(sc)
    const ranked = !!(raw && feedback && Math.abs(feedback.score(raw) - tasteScore) > 1e-6)
    if (ranked) flowMetrics.mark('mbRankedTracks', sc.id)
    const score = Math.min(2, Math.max(0, item.affinity)) * .65 + seed * 1.4
      + tasteScore + (item.sound ?? 0)
      + familiarArtist * .85 + genre * .38 + (local ? 1 + weight(local, liked, feedback) : 0)
      + (confirmations >= 2 ? 3 + Math.min(2, confirmations - 2) * .4 : 0)
    if (!pure && score < .78) return
    groups.add(item.group)
    if ((pool.get(key)?.score ?? -Infinity) >= score) return
    // An owned copy is useful evidence in every mode. In streaming-only
    // mode an exact match must still point to the SoundCloud recording.
    const copy = spacing == null ? local : byId.get('soundcloud:' + sc.id)
    const track = copy ? (spacing == null ? copy : { ...copy }) : transientSoundCloudTrack(sc)
    if (!copy || spacing != null) {
      flowMetrics.choice(track, { replacedId: item.replacedId, ranked })
      track.provenance = {
        origin: 'home', placement: 'home', selection: 'queue', recordingGroup: item.group,
        recordingKey: item.group, recommendationId: 'flow:' + sc.id + ':' + track.addedAt,
        seedTrackKey: item.seeds[0], seedIds: item.seeds,
      }
    }
    pool.set(key, { artist: credit, key, score, track, id: sc.id, origin: item.origins[0] })
  })

  // Keep the relevance threshold and the best version of each recording
  // independent of variation.
  if (rotation !== undefined) for (const pick of pool.values()) {
    pick.score += .5 * flowVariation(rotation + '/' + pick.id)
  }
  const result: Track[] = []
  const used = new Set<string>()
  const usedSeeds = new Map<string, number>()
  const trail = new ArtistWindow(previousArtists.length || !starter?.previousArtist ? previousArtists : [starter.previousArtist])
  const baseArtists = base.map(artistKey)
  let gap = (spacing ?? 2) - preceding
  const limit = starter?.slots.length ?? 24
  for (let i = 0; i <= base.length || (pure && result.length < limit); i++) {
    if (i > 0 && !pure) {
      result.push(base[i - 1])
      trail.add(baseArtists[i - 1])
      gap--
    }
    if (gap > 0) continue
    if (!pool.size) {
      if (!pure) result.push(...base.slice(i))
      break
    }
    const upcoming = baseArtists.slice(i, i + ARTIST_GAP - 1)
    const slot = starter?.slots[result.length]
    let best: Pick | undefined, top = -Infinity, bestTier = -1
    for (const pick of pool.values()) {
      if (spacing == null && used.has(pick.artist)) continue
      const direction = starter?.picks.get(pick.id)
      const next = upcoming.indexOf(pick.artist)
      const artistTier = trail.priority(pick.artist, next < 0 ? undefined : next + 1)
      const channelMatch = slot && (slot === 'personal' ? !direction : !!direction)
      const tier = artistTier * 2 + Number(!!channelMatch)
      if (tier < bestTier) continue
      const bonus = !direction ? 0 : slot === 'explore'
        ? direction.discovery * 2 + Math.min(0, direction.preference) : direction.preference * 1.6
      const score = pick.score + bonus - (used.has(pick.artist) ? 2 : 0)
        - (usedSeeds.get(direction?.channel ?? pick.origin) ?? 0) * .65
      if (tier > bestTier || score > top) { top = score; best = pick; bestTier = tier }
    }
    if (!best) { if (pure) break; continue }
    // Let the next refill seek more artists before committing a long
    // same-artist tail. Always leave a playable batch for a small pool.
    if (pure && result.length >= ARTIST_GAP && trail.priority(best.artist) < ARTIST_GAP) break
    pool.delete(best.key)
    if (starter && best.track.provenance) {
      best.track.provenance.recommendationId = 'flow:starter:' + (starter.position + result.length) + ':' + best.id + ':' + best.track.addedAt
    }
    result.push(best.track)
    trail.add(best.artist)
    used.add(best.artist)
    const origin = starter?.picks.get(best.id)?.channel ?? best.origin
    usedSeeds.set(origin, (usedSeeds.get(origin) ?? 0) + 1)
    gap = spacing ?? (used.size % 2 ? 3 : 2)
  }
  return result
}
