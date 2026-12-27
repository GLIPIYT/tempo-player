import type { ScTrack, Track, UnifiedTrack } from '../../types/models'
import { canPlaySoundCloudTrack } from '../../soundcloud/playability'
import { transientSoundCloudTrack } from '../../utils/transientTracks'
import { normalizeRecordingText, recordingIdentity } from '../recommendations/identity'
import { flowKey, flowVote, type FlowTaste } from './flowTaste'
import type { StarterPlan } from './flowStarter'
import { beforeCatalog } from './flowCatalog'
import { flowMetrics } from './flowMetrics'
import { eligibleForFlow } from './flowEligibility'
import { flowVariation } from './flowVariation'
import { ARTIST_GAP, ArtistWindow } from './flowArtists'
import { FlowCopies, possibleRepost } from './flowCopies'
import { FlowDiscovery } from './flowDiscovery'
import type { FlowLanguage } from './flowLanguage'
import { FlowSlot, FlowTransitions, type FlowAudioRead, type FlowMood } from './flowTransitions'

export interface FlowCandidate {
  track: ScTrack
  alternates?: readonly ScTrack[]
  replacedId?: string
  group: string
  seeds: string[]
  origins: string[]
  reserve?: boolean
  languageScore?: number
  affinity: number
  sound?: number
  seedSound?: number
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
  const like = liked.has(track.id) ? .45 * (feedback?.likeWeight(sourceKey(track)) ?? 1) : 0
  return Math.min(1, Math.log1p(plays) / Math.log(21)) * completion + like
}

// Prioritize the hour's songs and fill sparse histories from the user's own
// library. Prefer a local copy to another upload of the same recording.
export function flowBase(hour: Track[], library: Track[], liked: ReadonlySet<number>, feedback?: FlowTaste, rotation?: string,
  previousArtists: readonly string[] = [], sound?: ((key: string) => number) & { transition?: FlowAudioRead },
  previous: readonly UnifiedTrack[] = [], language?: FlowLanguage) {
  const seen = new Set<string>()
  const songs = [...hour, ...library].filter(track => {
    const key = sourceKey(track)
    if (seen.has(key) || !eligibleForFlow(track, feedback)) return false
    seen.add(key)
    return true
  })
  const head = new Set(hour)
  const transitions = new FlowTransitions(previous, sound?.transition)
  const recovery = feedback?.recovery() ?? 0
  const ranked: { song: Track; artist: string; score: number; mood: FlowMood; supported: boolean }[] = []
  const copies = new FlowCopies<number>()
  const eligible = language ? songs.filter(song => !language.skip(song)) : songs
  // Keep tiny offline collections usable even when every track is outside the preference.
  const source = eligible.length ? eligible : songs
  source.forEach((song, i) => {
    const artist = norm(song.artistName)
    const row = feedback?.rowFor(song) ?? flowVote(song)
    const variation = rotation === undefined ? 0 : .38 * flowVariation(rotation + '/' + sourceKey(song))
    const audio = sound?.(row.key) ?? 0
    const impact = feedback?.sessionImpact(song)
    if (audio) flowMetrics.mark('soundScored', row.key)
    if (feedback) flowMetrics.choice(song, { audio: audio ? 'track' : undefined,
      session: impact?.session, linked: (impact?.links ?? 0) > .01 })
    const score = (head.has(song) ? 2 : 0) + weight(song, liked, feedback) - i / 2000
      + (feedback?.score(song) ?? 0) + variation + audio + (language?.score(song) ?? 0)
    const other = copies.find(row)
    if (other != null) {
      ranked[other].score = Math.max(ranked[other].score, score)
      if (song.source === 'local' && ranked[other].song.source !== 'local') {
        ranked[other].song = song
        ranked[other].mood = transitions.describe(row)
      }
      return
    }
    copies.add(row, ranked.length)
    const credit = feedback?.artistKey(song) ?? artist
    const supported = !!recovery && !!feedback?.supportedArtist(credit) && feedback.score(song) >= -.15
    ranked.push({ song, artist: credit, score, mood: transitions.describe(row), supported })
  })
  const counts = new Map<string, number>()
  const result: Track[] = []
  const artists = new ArtistWindow(previousArtists)
  while (ranked.length && result.length < 24) {
    const choice = new FlowSlot<number>()
    for (let i = 0; i < ranked.length; i++) {
      const { score, artist, mood } = ranked[i]
      const tier = artists.priority(artist)
      if (tier < choice.tier) continue
      const bonus = ranked[i].supported && result.length < recovery * 2 ? recovery * .55 : 0
      const adjusted = score + bonus - (artist ? (counts.get(artist) ?? 0) * .32 : 0)
      choice.consider(i, tier, adjusted, transitions.score(mood))
    }
    const { song, artist, mood, supported } = ranked.splice(choice.best ?? 0, 1)[0]
    flowMetrics.choice(song, { ...choice.impact(mood), recovery: supported && result.length < recovery * 2 })
    transitions.add(mood)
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
  previousArtists: readonly string[] = [], previous: readonly UnifiedTrack[] = [], read?: FlowAudioRead) {
  const pure = spacing === 0
  if (pure) base = []
  else if (base.some(track => !eligibleForFlow(track, feedback))) base = base.filter(track => eligibleForFlow(track, feedback))
  if (!candidates.length || (!pure && !base.length)) return base
  const byId = new Map<string, Track>()
  const byRecording = new Map<string, Track[]>()
  const artists = new Set<string>()
  const artistTaste = new Map<string, number>()
  const genreTaste = new Map<string, number>()
  const artistKey = (track: Track | undefined) => track ? feedback?.artistKey(track) ?? norm(track.artistName) : ''
  const taste = new Map<string, number>()
  const inFlow = new Set(base.map(sourceKey))
  const baseCopies = new FlowCopies<boolean>()
  const transitions = new FlowTransitions(previous, read, starter?.moods)
  const baseMoods = base.map(track => {
    const row = feedback?.rowFor(track) ?? flowVote(track)
    baseCopies.add(row, true)
    return transitions.describe(row)
  })
  for (const track of [...base, ...library]) {
    const id = sourceKey(track)
    if (byId.has(id) || !eligibleForFlow(track, feedback)) continue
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
    const rows = byRecording.get(key) ?? []
    rows.push(track)
    byRecording.set(key, rows)
  }

  type Pick = { artist: string; key: string; score: number; track: Track; origin: string; id: string; reserve?: boolean
    seeds: string[]; memory: number; newArtist: boolean; familiar: boolean; discovery: boolean; repost: boolean; quality: number; mood: FlowMood }
  const pool = new Map<string, Pick>()
  const recovery = feedback?.recovery() ?? 0
  // Only a bootstrap profile has no personal relevance to check yet.
  const bootstrap = pure && !feedback?.positiveCount && ![...taste.values()].some(value => value >= .55)
  const floor = bootstrap ? 0 : .78
  const groups = new Map<string, string>()
  const copies = new FlowCopies<string>()
  candidates.forEach((item, index) => {
    const sc = item.track
    if (!eligibleForFlow(sc, feedback, item.group)) return
    if (!canPlaySoundCloudTrack(sc) || sc.durationMs < 20_000 || !sc.title.trim()) return
    const { key: catalogKey, artist, seconds } = identities[index]
    const row = feedback?.rowFor(sc) ?? flowVote(sc)
    const key = groups.get(item.group) ?? copies.find(row) ?? row.key
    const owned = byRecording.get(catalogKey)?.filter(track => artist && sameLength(track.durationSec, seconds))
    if (inFlow.has(row.key) || baseCopies.find(row) || owned?.some(track => inFlow.has(sourceKey(track)))) return
    const local = owned?.find(track => track.source === 'local') ?? byId.get('soundcloud:' + sc.id) ?? owned?.[0]
    if (local && local.skipCount >= 3 && local.skipCount > local.playCount * 2 && !liked.has(local.id)
      && (feedback?.seedStrength(local) ?? 0) <= 0) return

    const confirmations = new Set(item.origins).size
    const seed = Math.max(0, ...item.seeds.map(id => feedback?.blocked.has(id) ? 0
      : Math.max(taste.get(id) ?? 0, starter ? feedback?.channelVote(id) ?? 0 : 0)))
    const credit = feedback?.artistKey(sc) ?? artist
    const familiarArtist = artistTaste.get(credit) ?? 0
    const supported = familiarArtist > 0 || !!feedback?.supportedArtist(credit, sc.uploaderId)
    const genre = genreTaste.get(norm(sc.genre)) ?? 0
    // Existing taste affinity includes completion, language, tempo and audio
    // evidence when available. Bound it so a second independent seed matters.
    const tasteScore = feedback?.score(sc) ?? 0
    // Measure a real change in relevance, not just a successful lookup.
    const raw = beforeCatalog(sc)
    const ranked = !!(raw && feedback && Math.abs(feedback.score(raw) - tasteScore) > 1e-6)
    if (ranked) flowMetrics.mark('mbRankedTracks', sc.id)
    const repost = possibleRepost(sc, row)
    const fit = feedback?.seedMemory.sourceFit?.(item.seeds, row, read)
    const scale = fit == null || confirmations >= 2 ? 1 : Math.min(1, .2 + fit * 2)
    if (scale < 1) flowMetrics.filtered('parent', row.key)
    const rawBranch = feedback?.branchScore(item.seeds) ?? 0
    const branch = rawBranch > 0 ? rawBranch * scale : rawBranch
    const backed = item.seeds.some(id => (feedback?.channelVote(id) ?? 0) > .18)
    const audio = item.sound ?? 0
    if (audio) flowMetrics.mark('soundScored', row.key)
    const relevance = (Math.min(2, Math.max(0, item.affinity)) * .65 + seed * 1.4) * scale
      + tasteScore + audio + (item.seedSound ?? 0) + branch + (item.languageScore ?? 0)
      + familiarArtist * .85 + genre * .38 + (local ? 1 + weight(local, liked, feedback) : 0)
      + (confirmations >= 2 ? 3 + Math.min(2, confirmations - 2) * .4 : 0)
    const confidence = relevance + (supported ? .25 : backed ? .16 * scale : 0)
    if (!Number.isFinite(confidence) || confidence < floor) {
      flowMetrics.filtered('weak', row.key)
      return
    }
    const score = relevance - (repost ? .85 : 0)
    groups.set(item.group, key)
    const other = pool.get(key)
    const quality = sc.uploaderVerified || item.replacedId ? 2 : repost ? 0 : 1
    if (other) {
      const keep = other.quality > quality || (other.quality === quality && other.score >= score)
      if (other.id !== sc.id) flowMetrics.mark('duplicatesExcluded', 'soundcloud:' + (keep ? sc.id : other.id))
      if (keep) return
    } else copies.add(row, key)
    // An owned copy is useful evidence in every mode. In streaming-only
    // mode an exact match must still point to the SoundCloud recording.
    const copy = spacing == null ? local : byId.get('soundcloud:' + sc.id)
    const track = copy ? (spacing == null ? copy : { ...copy }) : transientSoundCloudTrack(sc)
    if (!copy || spacing != null) {
      const impact = feedback?.sessionImpact(sc)
      flowMetrics.choice(track, { replacedId: item.replacedId, ranked, session: (impact?.session ?? 0) + branch,
        linked: (impact?.links ?? 0) > .01 || branch > .01,
        audio: audio ? 'track' : item.seedSound ? 'seed' : undefined })
      track.provenance = {
        origin: 'home', placement: 'home', selection: 'queue', recordingGroup: item.group,
        recordingKey: item.group, recommendationId: 'flow:' + sc.id + ':' + track.addedAt,
        seedTrackKey: item.seeds[0], seedIds: item.seeds,
      }
    }
    // Eligibility for a promoted slot is stricter than first exposure.
    // A prior skip alone must not make an artist a preferred fallback.
    const familiar = supported && !repost && tasteScore >= -.15 && branch >= -.35 && audio >= -.25
    const newArtist = !!feedback && !!credit && !local && !artistTaste.has(credit) && !supported
      && !feedback.knownArtist(credit) && !previousArtists.includes(credit)
    const discovery = newArtist && !!feedback?.positiveCount && !repost && tasteScore >= -.1 && branch >= -.1 && audio >= -.05
      && (audio > .08 || branch > .05 || seed > .2 || tasteScore > .18 || genre > .12
        || backed)
    const memory = feedback?.seedMemory(item.seeds, row, read) ?? 0
    if (feedback && feedback.seedMemory(item.seeds) > Math.max(0, memory) + .001) flowMetrics.filtered('memory', row.key)
    pool.set(key, { artist: credit, key, score, track, id: sc.id, origin: item.origins[0], reserve: item.reserve,
      seeds: item.seeds, memory,
      newArtist, familiar, discovery, repost, quality, mood: transitions.describe(row) })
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
  const discovery = new FlowDiscovery(previous, feedback?.discoveryInterval ?? 6)
  const baseArtists = base.map(artistKey)
  let gap = (spacing ?? 2) - preceding
  const limit = starter?.slots.length ?? 24
  let usedPicks = 0
  for (let i = 0; i <= base.length || (pure && result.length < limit); i++) {
    if (i > 0 && !pure) {
      result.push(base[i - 1])
      transitions.add(baseMoods[i - 1])
      trail.add(baseArtists[i - 1])
      discovery.afterRepost = possibleRepost(base[i - 1])
      gap--
    }
    if (gap > 0) continue
    if (!pool.size) {
      if (!pure) result.push(...base.slice(i))
      break
    }
    const upcoming = baseArtists.slice(i, i + ARTIST_GAP - 1)
    const slot = starter?.slots[result.length]
    const recovering = usedPicks < recovery * 2
    const explore = discovery.due() && !recovering
    const preferFamiliar = discovery.preferFamiliar() || recovering
    const familiarBonus = discovery.familiarBonus() + (recovering ? recovery * .4 : 0)
    const choice = new FlowSlot<Pick>()
    let deferred: string | undefined
    for (const pick of pool.values()) {
      if (spacing == null && used.has(pick.artist)) continue
      const direction = starter?.picks.get(pick.id)
      const next = upcoming.indexOf(pick.artist)
      const artistTier = trail.priority(pick.artist, next < 0 ? undefined : next + 1)
      const channelMatch = slot && (slot === 'personal' ? !direction : !!direction)
      const consecutive = discovery.afterRepost && pick.repost
      if (consecutive) deferred ??= pick.id
      const novelty = explore && pick.discovery && discovery.unseen(pick.artist)
      const familiar = pick.familiar && artistTier > ARTIST_GAP
      // Avoid consecutive unconfirmed uploads even across two refills. Keep
      // artist spacing ahead of exploration and fall back for a sparse pool.
      const tier = artistTier * 4 + Number(!!channelMatch) + Number(novelty) * 2
        + (preferFamiliar && familiar ? 6 : 0)
        + (!consecutive && artistTier >= ARTIST_GAP ? 12 : 0)
      if (tier < choice.tier) continue
      const bonus = !direction ? 0 : slot === 'explore'
        ? direction.discovery * 2 + Math.min(0, direction.preference) : direction.preference * 1.6
      const score = pick.score + bonus + (familiar ? familiarBonus : 0)
        - (used.has(pick.artist) ? 2 : 0) - discovery.repetition(pick.seeds)
        - (usedSeeds.get(direction?.channel ?? pick.origin) ?? 0) * .65
      choice.consider(pick, tier, score, transitions.score(pick.mood, baseMoods[i]), pick.memory)
    }
    const best = choice.best
    if (!best) { if (pure) break; continue }
    // Let the next refill seek more artists before committing a long
    // same-artist tail. Always leave a playable batch for a small pool.
    if (pure && result.length >= ARTIST_GAP && trail.priority(best.artist) < ARTIST_GAP) break
    if (deferred && !best.repost) flowMetrics.mark('repostDeferred', deferred)
    pool.delete(best.key)
    const promoted = best.familiar && !upcoming.includes(best.artist) && trail.priority(best.artist) > ARTIST_GAP
    flowMetrics.choice(best.track, { ...choice.impact(best.mood), memory: best.memory, memoryChanged: choice.memoryChanged(),
      recovery: recovering && promoted })
    usedPicks++
    transitions.add(best.mood)
    if (starter && best.track.provenance) {
      best.track.provenance.recommendationId = 'flow:starter:' + (starter.position + result.length) + ':' + best.id + ':' + best.track.addedAt
    }
    const opened = best.newArtist && discovery.unseen(best.artist)
    if (best.track.provenance?.recommendationId?.startsWith('flow:')) {
      if (best.reserve) best.track.provenance.recommendationId += ':reserve'
      best.track.provenance.recommendationId += opened ? ':discovery' : ':known'
      flowMetrics.choice(best.track, { discovery: opened, familiar: preferFamiliar && promoted })
    }
    discovery.add(best.artist, best.seeds, opened, best.repost)
    result.push(best.track)
    trail.add(best.artist)
    used.add(best.artist)
    const origin = starter?.picks.get(best.id)?.channel ?? best.origin
    usedSeeds.set(origin, (usedSeeds.get(origin) ?? 0) + 1)
    gap = spacing ?? (used.size % 2 ? 3 : 2)
  }
  return result
}
