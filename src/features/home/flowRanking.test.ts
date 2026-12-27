import { describe, expect, it } from 'vitest'
import type { Track } from '../../types/models'
import { blendFlow, flowBase, type FlowCandidate } from './flowRanking'
import { recentRecordings, uniqueFlowTail } from './flowRecency'
import { buildFlowTaste, flowVote } from './flowTaste'
import { artistShortlist, artistTrail, spreadShuffledArtists } from './flowArtists'
import { flowAcoustics } from '../recommendations/profile'
import { familiarReserve } from '../recommendations/flowReserve'
import { playingMix, shuffleMix } from './mixOrder'
import { QueueController } from '../../player/queue'
import { mixTracksToUnified } from '../../utils/unified'
import { FlowTransitions, trackMood } from './flowTransitions'
import { buildSeedMemory } from './flowSeedMemory'

function song(id: number, patch: Partial<Track> = {}): Track {
  return {
    id, title: 'Track ' + id, artistName: 'Artist ' + id, source: 'local', playCount: 0,
    skipCount: 0, externalId: null, durationSec: 180, ...patch,
  } as Track
}
function pick(id: number, patch: Partial<FlowCandidate> = {}): FlowCandidate {
  return {
    track: { id: String(id), title: 'Song ' + id, artist: 'Band ' + id, durationMs: 180_000,
      artworkUrl: null, artistAvatarUrl: null, permalinkUrl: null, streamable: true, hasHls: true, hasProgressive: false },
    group: 'sc:' + id, origins: ['local:1'], seeds: ['local:1'], affinity: 0, ...patch,
  }
}
const songs = Array.from({ length: 24 }, (_, i) => song(i + 1, { playCount: 14 }))
const likes = new Set<number>()

describe('My flow', () => {
  it('keeps content checks even for the last local song or a strongly endorsed remote result', () => {
    const episode = pick(10, { origins: ['a', 'b'], affinity: 2 })
    Object.assign(episode.track, { title: 'Podlodka #3 - IoC, DI и DIP', artist: 'Podlodka Podcast', durationMs: 7214000 })
    const kids = pick(11, { origins: ['a', 'b'], affinity: 2 })
    Object.assign(kids.track, { artist: 'Малышарики', genre: "Children's Music", durationMs: 57000 })
    const taste = buildFlowTaste([], [])
    expect(blendFlow([], [], [episode, kids], likes, 0, 0, taste)).toEqual([])
    expect(flowBase([song(1, { genre: 'Подкасты' })], [], likes, taste)).toEqual([])
    expect(taste.isBlocked(kids.track)).toBe(false)
    const interested = buildFlowTaste([flowVote(kids.track)], [])
    expect(blendFlow([], [], [episode, kids], likes, 0, 0, interested).map(t => t.externalId)).toEqual(['11'])
  })

  it('keeps the relevance floor with a personalized SC-only queue and still bootstraps a new listener', () => {
    const taste = buildFlowTaste([flowVote(pick(123).track)], [])
    const weak = pick(44, { affinity: .3 })
    expect(blendFlow([], [], [weak], likes, 0, 0, taste)).toEqual([])
    expect(blendFlow([song(1)], [], [weak], likes, 1, 0, taste)).toEqual([song(1)])
    const start = pick(45, { affinity: 1.25, seeds: [], origins: ['set:ru'] })
    expect(blendFlow([], [], [start], likes, 0, 0, buildFlowTaste([], []))[0].externalId).toBe('45')
  })

  it('attenuates an unrelated single parent even when its branch score is high', () => {
    const parent = { ...flowVote(pick(1).track), genre: 'metal' }
    const memory = buildSeedMemory([], Date.now(), [parent])
    const taste = buildFlowTaste([parent], [], [], [], [], undefined, memory)
    const distant = pick(2, { affinity: 2, seeds: [parent.key] })
    const close = pick(3, { affinity: 1.3, seeds: [parent.key] })
    distant.track.genre = 'ambient'
    close.track.genre = 'metal'
    expect(blendFlow([], [], [distant, close], likes, 0, 0, taste).map(t => t.externalId)).toEqual(['3'])
  })

  it('promotes supported artists during a skip streak without defeating spacing or forcing a repeat', () => {
    const old = pick(101, { affinity: 1, reserve: true })
    const fresh = pick(102, { affinity: 2, origins: ['a', 'b'] })
    const taste = buildFlowTaste([flowVote(old.track)], [], [], [], [], undefined, undefined, () => 2)
    const next = (artists: string[]) => blendFlow([], [], [fresh, old], likes, 0, 0, taste, undefined, undefined, artists)[0]
    expect(next([]).externalId).toBe('101')
    expect(next(['band101']).externalId).toBe('102')
    expect(blendFlow([], [], [fresh], likes, 0, 0, taste)).toHaveLength(1)
  })

  it('keeps the opener, eases toward the next style and preserves every eligible local song', () => {
    const tracks = [song(1, { genre: 'Ambient' }), song(2, { genre: 'Hardstyle' }), song(3, { genre: 'Chill' })]
    expect(flowBase([], tracks, likes).map(t => t.id)).toEqual([1, 3, 2])
    expect(tracks.map(t => t.id)).toEqual([1, 2, 3])
    // Mood must never override the artist gap.
    tracks[2].artistName = tracks[0].artistName
    expect(flowBase([], tracks, likes).map(t => t.id)).toEqual([1, 2, 3])
  })

  it('carries mood across refills, leaves unrelated playback behind and respects stronger evidence', () => {
    const previous = mixTracksToUnified([song(31, { genre: 'chill' })], 'mix')
    const energetic = pick(100, { affinity: 1.6 })
    energetic.track.tags = ['energetic']
    const calm = pick(101, { affinity: 1.4 })
    calm.track.tags = ['mellow']
    const choose = (tail: typeof previous) => blendFlow([], [], [energetic, calm], likes, 0,
      0, undefined, undefined, undefined, [], tail)[0].externalId
    expect(choose([])).toBe('100')
    expect(choose(previous)).toBe('101')
    expect(choose(mixTracksToUnified([song(31, { genre: 'chill' })], 'hour'))).toBe('100')
    energetic.origins = ['a', 'b']
    expect(choose(previous)).toBe('100')
  })

  it('considers the next library song when inserting a recommendation', () => {
    const tracks = [song(1), song(2, { genre: 'Ambient' })]
    const a = pick(8, { affinity: 1.6 })
    const b = pick(9, { affinity: 1.5 })
    a.track.genre = 'metal'
    b.track.genre = 'lofi'
    expect(blendFlow(tracks, [], [a, b], likes, 1)[1].externalId).toBe('9')
  })

  it('uses the cached measurements without needing likes, ignoring malformed windows', () => {
    const features = new Map([.24, .81, .29, NaN].map((energy, i) => {
      const key = 'local:' + (i + 1)
      const vector = Array(48).fill(.5)
      vector[46] = energy
      return [key, { trackKey: key, revision: 1, updatedAt: 1,
        data: { audio: { sonara: { version: 2, windowSchema: 1, windows: [vector, vector] } } } }]
    }))
    const audio = flowAcoustics(features, [])
    expect(audio.transition('local:4')).toBeUndefined()
    expect(audio.transition('local:1')?.energy).toBeCloseTo(.24)
    expect(flowBase([], [song(1), song(2), song(3)], likes, undefined, undefined, [], audio)
      .map(t => t.id)).toEqual([1, 3, 2])
  })

  it('keeps unknowns neutral, blends set labels and gradually relaxes the same-style bonus', () => {
    const trail = new FlowTransitions([])
    const row = flowVote(song(1))
    const mood = trackMood({ ...row, genre: 'indie rock' })
    trail.add(mood)
    const first = trail.score(mood)
    expect(first).toBeGreaterThan(0)
    expect(trail.score(trackMood(row))).toBe(0)
    expect(trackMood(row, undefined, ['chill', 'energy']).energy).toBeCloseTo(.565)
    trail.add(mood)
    trail.add(mood)
    expect(trail.score(mood)).toBeLessThan(first)
  })

  it('spaces a favourite across uploads, including a previous queue and recent listening', () => {
    const taste = buildFlowTaste([], [], [], [{ name: 'cupsize' }])
    const top = Array.from({ length: 15 }, (_, i) => {
      const item = pick(i + 1, { affinity: 2, origins: ['a', 'b'] })
      item.track.title = 'CUPSIZE — Track ' + i
      item.track.artist = 'Uploader ' + i
      return item
    })
    const pool = [...top, ...Array.from({ length: 30 }, (_, i) => pick(i + 100, { affinity: .7 }))]
    const ranked = blendFlow([], [], pool, likes, 0, 0, taste)
    const credits = ranked.map(taste.artistKey)
    expect(credits).toHaveLength(24)
    expect(credits[0]).toBe('cupsize')
    expect(new Set(credits.slice(0, 8)).size).toBe(8)
    expect(credits.filter(a => a === 'cupsize')).toHaveLength(2)
    const previous = mixTracksToUnified(ranked.slice(0, 1), 'mix')
    const recent = artistTrail([flowVote(song(701)), flowVote(previous[0])], previous)
    expect(recent).toEqual(['artist701', 'cupsize'])
    const more = blendFlow([], [], pool.slice(1), likes, 0, 0, taste, undefined, undefined, recent)
    expect(more.slice(0, 7).map(taste.artistKey)).not.toContain('cupsize')
    // At position 24 of the refill the previous head leaves the rolling window.
    const all = [...recent, ...more.map(taste.artistKey)]
    for (let i = 0; i + 24 <= all.length; i++) {
      expect(all.slice(i, i + 24).filter(a => a === 'cupsize').length).toBeLessThanOrEqual(2)
    }
  })

  it('keeps alternatives before the candidate cutoff and falls back for a one-artist library', () => {
    const taste = buildFlowTaste([], [])
    const top = Array.from({ length: 20 }, (_, i) => song(i + 101, { artistName: 'Solo' }))
    const library = [...top, ...songs]
    expect(artistShortlist(library, taste.artistKey, 5)).toEqual([top[0], ...songs.slice(0, 4)])
    const ranked = flowBase(top, library, likes, taste)
    expect(ranked.filter(track => track.artistName === 'Solo')).toHaveLength(2)
    expect(flowBase([], top, likes, taste)).toEqual(top)
    expect(artistShortlist(top, taste.artistKey, 4)).toEqual(top.slice(0, 4))
  })

  it('considers the next library song when inserting a recommendation', () => {
    const taste = buildFlowTaste([], [])
    const fromSameArtist = pick(1, { affinity: 2, origins: ['a', 'b'] })
    fromSameArtist.track.title = 'Artist 2 — Another song'
    const alternative = pick(5, { affinity: 1.8 })
    const mixed = blendFlow(songs.slice(0, 2), [], [fromSameArtist, alternative], likes, 1, 0, taste)
    expect(mixed[1].externalId).toBe('5')
    expect(mixed[2]).toBe(songs[1])
  })

  it('refills before appending a long run by the only artist left', () => {
    const page = Array.from({ length: 30 }, (_, i) => {
      const item = pick(i + 1)
      if (i >= 7) item.track.artist = 'Solo'
      return item
    })
    const ranked = blendFlow([], [], page, likes, 0, 0, buildFlowTaste([], []))
    expect(ranked).toHaveLength(8)
    expect(new Set(ranked.map(track => track.artistName)).size).toBe(8)
  })

  it('swaps only movable songs of the same source group after shuffle', () => {
    const rows = ['a', 'b', 'c', 'd', 'a'].map((artistName, i) => song(i + 1, { artistName }))
    const shuffled = spreadShuffledArtists(rows, item => item.id !== 2, ['a'], item => item.id !== 3)
    expect(shuffled.map(track => track.id)).toEqual([4, 2, 3, 1, 5])
  })

  it('collapses reuploads in the same batch without suppressing a remix', () => {
    const uploads = [1, 2, 3].map(id => ({
      ...pick(id), track: { ...pick(id).track, title: 'CUPSIZE — опиат' + (id === 3 ? ' (remix)' : '') },
    }))
    const result = blendFlow([], [], uploads, likes, 0, 0, buildFlowTaste([], []))
    expect(result.map(track => track.title).sort()).toEqual(['CUPSIZE — опиат', 'CUPSIZE — опиат (remix)'])
  })

  it('favours liked artists by account or credit without liking songs or overriding a dislike', () => {
    const fromAccount = { ...pick(9).track, uploaderId: '44' }
    const repost = { ...pick(10).track, title: 'CUPSIZE — опиат' }
    const taste = buildFlowTaste([], [], [], [{ name: 'cupsize', scId: '44' }])
    expect(taste.score(fromAccount)).toBeGreaterThan(taste.score(pick(11).track))
    expect(taste.score(repost)).toBeGreaterThan(0)
    expect(taste.liked.size).toBe(0)
    const blocked = buildFlowTaste([], [flowVote(repost)], [], taste.artistLikes)
    expect(blendFlow([], [], [{ ...pick(10), track: repost }], likes, 0, 0, blocked)).toEqual([])
  })

  it('uses tempo and tags as soft preferences without treating generic tags as evidence', () => {
    const seed = { ...pick(101).track, tags: ['dream pop', 'music'], bpm: 115 }
    const taste = buildFlowTaste([flowVote(seed)], [])
    const other = pick(102).track
    expect(taste.score({ ...other, tags: ['dream-pop'] })).toBeGreaterThan(taste.score(other))
    expect(taste.score({ ...other, bpm: 120 })).toBeGreaterThan(taste.score({ ...other, bpm: 165 }))
    expect(taste.score({ ...other, tags: ['music'], bpm: 0 })).toBe(taste.score(other))
  })

  it('compares cached audio to both positive and negative votes and leaves unknown audio neutral', () => {
    const features = new Map(['like', 'skip', 'a', 'b'].map((trackKey, i) => [trackKey, {
      trackKey, revision: 1, updatedAt: 1, data: { audio: { sonara: {
        version: 2, windowSchema: 1, windows: [Array(48).fill(i % 2), Array(48).fill(i % 2)],
      } } },
    }]))
    const score = flowAcoustics(features, [['like', 1], ['skip', -1]])
    expect(score('a')).toBeGreaterThan(0)
    expect(score('b')).toBeLessThan(0)
    expect(score('unknown')).toBe(0)
    expect(score.viaSeeds('unknown', ['a'])).toBeCloseTo(score('a') * .4)
    expect(score.viaSeeds('unknown', ['b'])).toBeLessThan(0)
    expect(score.viaSeeds('b', ['a'])).toBe(0)
    expect(score.viaSeeds('unknown', ['unmeasured'])).toBe(0)
    const ranked = flowBase([], [song(1), song(2)], likes, undefined, undefined, [],
      key => score(key === 'local:1' ? 'b' : 'a'))
    expect(ranked[0].id).toBe(2)
  })

  it('gives a relevant unknown artist a discovery slot across refills, excluding unrelated songs', () => {
    const taste = buildFlowTaste([flowVote(pick(101).track)], [])
    const known = pick(101, { affinity: 2, origins: ['a', 'b'] })
    const fresh = pick(202, { seeds: ['soundcloud:101'], affinity: 1 })
    const unrelated = pick(303, { affinity: 1 })
    const previous = mixTracksToUnified(songs.slice(0, 5), 'mix').map(t => ({ ...t, flowPick: true }))
    const choose = (pool: FlowCandidate[], before = previous) =>
      blendFlow([], [], pool, likes, 0, 0, taste, undefined, undefined, [], before)[0]
    expect(choose([known, unrelated]).externalId).toBe('101')
    expect(choose([known, fresh], previous.slice(0, 4)).externalId).toBe('101')
    const opened = choose([known, fresh])
    expect(opened.externalId).toBe('202')
    expect(opened.provenance?.recommendationId).toMatch(/:discovery$/)
    const played = mixTracksToUnified([opened], 'mix').map(t => ({ ...t, flowPick: true }))
    expect(choose([known, fresh], [...previous, ...played]).externalId).toBe('101')
  })

  it('labels first appearances outside promoted slots, including cold start', () => {
    const result = blendFlow([], [], [pick(401)], likes, 0, 0, buildFlowTaste([], []))
    expect(result[0].provenance?.recommendationId).toMatch(/:discovery$/)
    const preferred = buildFlowTaste([], [], [], [{ name: 'Band 401' }])
    expect(blendFlow([], [], [pick(401)], likes, 0, 0, preferred)[0].provenance?.recommendationId).toMatch(/:known$/)
  })

  it('paces ordinary new artists after negative feedback without forcing a repeat or starving a small pool', () => {
    const taste = buildFlowTaste([flowVote(pick(101).track)], [])
    const known = pick(101, { affinity: 1 })
    const newArtist = pick(202, { affinity: 2, origins: ['a', 'b'] })
    const cautious = { ...taste, discoveryInterval: 9 }
    const choose = (pool: FlowCandidate[], artists: string[] = []) =>
      blendFlow([], [], pool, likes, 0, 0, cautious, undefined, undefined, artists)[0]
    expect(blendFlow([], [], [newArtist, known], likes, 0, 0, taste)[0].externalId).toBe('202')
    expect(choose([newArtist, known]).externalId).toBe('101')
    expect(choose([newArtist, known], ['band101']).externalId).toBe('202')
    expect(choose([newArtist]).externalId).toBe('202')
  })

  it('only supplements a cautious flow with playable, distinct recordings from supported artists', () => {
    const taste = buildFlowTaste([], [], [], [{ name: 'Group' }, { name: 'Other' }])
    const features = Array.from({ length: 10 }, (_, i) => {
      const artist = i === 9 ? 'Unknown' : i >= 8 ? 'Other' : 'Group'
      const track = { ...pick(500 + i).track, artist, hasHls: i !== 3 }
      const catalog = { playable: track, recordingGroup: i === 4 ? 'sc:500' : 'sc:' + track.id }
      return { trackKey: 'soundcloud:' + track.id, updatedAt: 1, revision: 1, data: { catalog } }
    })
    const reserve = (interval: number) => familiarReserve(features, { ...taste, discoveryInterval: interval },
      [pick(500)], key => key, track => !['501', '502'].includes(track.id))
    expect(reserve(6)).toEqual([])
    expect(familiarReserve(features, { ...taste, recovery: () => 2 }, [], key => key, () => true).length).toBeGreaterThan(0)
    expect(reserve(9).map(item => item.track.id)).toEqual(['505', '506', '508'])
    const queued = blendFlow([], [], reserve(9), likes, 0, 0, taste)
    expect(queued[0].provenance?.recommendationId).toMatch(/:reserve:known$/)
    const regular = { ...reserve(9)[0], reserve: false }
    expect(blendFlow([], [], [regular], likes, 0, 0, taste)[0].provenance?.recommendationId).not.toContain(':reserve:')
  })

  it('prefers another source after a run from one seed and allows an independent confirmation', () => {
    const earlier = mixTracksToUnified(songs.slice(0, 3), 'mix').map(t => ({ ...t, flowPick: true,
      provenance: { origin: 'home' as const, seedIds: ['local:1'] } }))
    const choose = (strong: FlowCandidate) => blendFlow([], [], [strong, pick(42, { seeds: ['local:2'] })],
      likes, 0, 0, undefined, undefined, undefined, [], earlier)[0].externalId
    expect(choose(pick(41, { affinity: 1 }))).toBe('42')
    expect(choose(pick(41, { affinity: 1, seeds: ['local:1', 'local:3'] }))).toBe('41')
  })

  it('spaces suspected reposts across refills and favours a matching original over the uploader', () => {
    const first = pick(301, { affinity: 2, origins: ['a', 'b'] })
    first.track.title = 'CUPSIZE-я люблю котят (перезалив).mp3'
    const second = pick(302, { affinity: 2, origins: ['a', 'c'] })
    second.track.title = 'Другой — Чужой трек'
    const clean = pick(303)
    const result = blendFlow([], [], [first, second, clean], likes, 0)
    expect(result.map(t => t.externalId)).toEqual(['301', '303', '302'])
    const previous = mixTracksToUnified(result.slice(0, 1), 'mix')
    expect(blendFlow([], [], [second, clean], likes, 0, 0, undefined, undefined, undefined, [], previous)[0].externalId).toBe('303')
    const original = pick(304)
    Object.assign(original.track, { title: 'Я люблю котят', artist: 'CUPSIZE', uploaderVerified: true })
    expect(blendFlow([], [], [first, original], likes, 0).map(t => t.externalId)).toEqual(['304'])
  })

  it('distinguishes releases despite similar titles and deduplicates matching codes and reversed credits', () => {
    const one = pick(401)
    Object.assign(one.track, { title: 'Artist — Я люблю котят', isrc: 'GBABC0100001' })
    const dup = pick(402)
    Object.assign(dup.track, { title: 'Я люблю котят — Artist' })
    const coded = pick(403)
    Object.assign(coded.track, { title: 'Alternate title', isrc: 'GB-ABC-01-00001' })
    const remix = pick(404)
    Object.assign(remix.track, { title: 'Artist — Я люблю котят (Remix)' })
    const other = pick(405)
    Object.assign(other.track, { title: one.track.title, isrc: 'GBABC0100002' })
    const longer = pick(406)
    Object.assign(longer.track, { title: one.track.title, durationMs: 249_000 })
    const ids = blendFlow([], [], [one, dup, coded, remix, other, longer], likes, 0).map(t => t.externalId)
    expect(ids).toHaveLength(4)
    expect(ids).toEqual(expect.arrayContaining(['403', '404', '405', '406']))
  })

  it('removes a newly matched fingerprint only in the generated tail', () => {
    const [active, duplicate, next] = mixTracksToUnified(songs.slice(0, 3), 'mix')
    const group = (key: string) => key === 'local:2' ? 'local:1' : key
    expect(uniqueFlowTail([active, duplicate, next], 0, group)).toEqual([next])
    expect(uniqueFlowTail([active, duplicate], 0, group)).toEqual([])
    expect(uniqueFlowTail([active, duplicate, next], 1, group)).toBeUndefined()
    expect(uniqueFlowTail([active, duplicate, { ...next, flowEntry: undefined }], 0, group)).toBeUndefined()
  })

  it('keeps recent SoundCloud likes and alternate uploads out of future picks after queue trimming', () => {
    const liked = Array.from({ length: 18 }, (_, i) => song(i + 1, {
      source: 'soundcloud', externalId: String(i + 1), artistName: 'Artist', title: 'Song ' + i,
    }))
    const recent = recentRecordings(liked.map(flowVote), [], key => key === 'soundcloud:99' ? 'soundcloud:1' : key)
    expect(liked.filter(track => !recent(track))).toHaveLength(0)
    expect(recent(pick(99).track)).toBe(true)
    const reupload = { ...pick(100).track, title: 'Artist — Song 0', durationMs: 179_500 }
    expect(recent(reupload)).toBe(true)
    expect(recent({ ...reupload, title: 'Artist — Song 0 (remix)' })).toBe(false)
    expect(recent({ ...reupload, durationMs: 220_000 })).toBe(false)
    expect(recent(pick(101).track)).toBe(false)
  })

  it('uses the library before there is an hourly history and skips notification sounds', () => {
    const tracks = [song(1, { durationSec: 3 }), song(2), song(3), song(4, { playCount: 8 })]
    expect(flowBase([], tracks, new Set([3])).map(row => row.id)).toEqual([4, 3, 2])
    expect(flowBase([songs[0]], songs, likes)).toHaveLength(24)
    expect(flowBase([], [], likes)).toEqual([])
  })

  it('prefers the local copy of an hourly song without collapsing another version', () => {
    const cached = song(67, { source: 'soundcloud', externalId: '70', artistName: 'Artist', title: 'Artist - New song' })
    const own = song(14, { artistName: 'Artist', title: 'New song' })
    const remix = song(15, { artistName: 'Artist', title: 'New song (remix)' })
    expect(flowBase([cached], [own, remix], likes)).toEqual([own, remix])
  })

  it('inserts one pick after alternating groups of two and three without disturbing library order', () => {
    const pool = Array.from({ length: 40 }, (_, i) => pick(100 + i))
    const result = blendFlow(songs, songs, pool, likes)
    expect(result.filter(item => item.source === 'local')).toEqual(songs)
    const online = result.filter(item => item.source === 'soundcloud')
    expect(online.map(item => result.indexOf(item))).toEqual([2, 6, 9, 13, 16, 20, 23, 27, 30])
    expect(online.every(item => item.id < 0 && item.externalId)).toBe(true)
  })

  it('allows a fixed interval, carries a partial gap over batches and can play only SoundCloud', () => {
    const pool = Array.from({ length: 10 }, (_, i) => pick(100 + i))
    const result = blendFlow(songs.slice(0, 7), songs, pool, likes, 3, 1)
    expect(result.flatMap((track, i) => track.source === 'soundcloud' ? [i] : [])).toEqual([2, 6])
    const online = blendFlow(songs, songs, pool, likes, 0)
    expect(online).toHaveLength(10)
    expect(online.every(track => track.source === 'soundcloud')).toBe(true)
  })

  it('keeps recommendations apart on manual and player-wide shuffle and restores the original order', () => {
    const mix = blendFlow(songs.slice(0, 10), songs, Array.from({ length: 10 }, (_, i) => pick(100 + i)), likes)
    const slots = (tracks: { source: string }[]) => tracks.flatMap((track, i) => track.source === 'soundcloud' ? [i] : [])
    expect(slots(shuffleMix(mix, true))).toEqual([2, 6, 9, 13])
    const queue = new QueueController()
    const original = mixTracksToUnified(mix, 'mix').map(track => ({ ...track, flowSpacing: undefined }))
    queue.setShuffled(true)
    queue.setQueue(original, 1)
    expect(slots(queue.getItems())).toEqual([2, 6, 9, 13])
    expect(queue.current()).toBe(original[1])
    queue.setShuffled(false)
    expect(queue.getItems()).toEqual(original)
    queue.select(2)
    queue.setShuffled(true)
    expect(slots(queue.getItems())).toEqual([0, 3, 7, 10])
    expect(queue.current()).toBe(original[2])
  })

  it('prefers independent agreement to one inflated seed, even with repeated hits from that seed', () => {
    const base = [song(1, { playCount: 800 }), song(2)]
    const same = pick(100, { affinity: 500, origins: ['seed', 'seed'] })
    const both = pick(101, { seeds: ['local:2'], origins: ['seed', 'other'] })
    expect(blendFlow(base, base, [same, same, both], likes)[2].externalId).toBe('101')
    expect(blendFlow(base, base, [pick(102, { seeds: ['local:2'], origins: ['seed', 'seed'] })], likes)).toEqual(base)
  })

  it('chooses a matching copy on disk and respects title, duration, artist and version', () => {
    const hit = pick(100)
    hit.track.title = 'Группа — Всё ещё (Official Audio)'
    hit.track.artist = 'uploader'
    const copy = song(91, { title: 'Все еще', artistName: 'Группа' })
    const base = songs.slice(0, 2)
    expect(blendFlow(base, [copy], [hit], likes)[2]).toBe(copy)
    for (const patch of [{ title: 'Все еще (remix)' }, { durationSec: 244 }, { artistName: 'Другой' }]) {
      expect(blendFlow(base, [{ ...copy, ...patch }], [hit], likes)[2].externalId).toBe('100')
    }
    expect(blendFlow([...base, copy], [copy], [hit], likes)).toEqual([...base, copy])
  })

  it('keeps already owned IDs, reuploads, dominated skips and unplayable tracks out of discovery', () => {
    const one = pick(100)
    const duplicate = pick(101)
    duplicate.track = { ...one.track, id: '101' }
    const blocked = pick(102)
    blocked.track.streamable = false
    const skipped = song(88, { title: 'Song 103', artistName: 'Band 103', skipCount: 12, playCount: 1 })
    const result = blendFlow(songs, [skipped], [one, duplicate, blocked, pick(103)], likes)
    expect(result.length).toBe(songs.length + 1)
    const cached = song(40, { source: 'soundcloud', externalId: '100' })
    expect(blendFlow([...songs, cached], [], [one], likes)).toEqual([...songs, cached])
  })

  it('requires evidence, uses likes and listening feedback and avoids repeating the same artist', () => {
    const base = [song(1), song(2)]
    expect(blendFlow(base, [], [pick(100)], likes)).toEqual(base)
    expect(blendFlow(base, [], [pick(100, { affinity: .5 })], new Set([1]))).toHaveLength(3)
    const pool = [pick(1), pick(2), pick(3)]
    for (const item of pool) item.track.artist = 'One band'
    expect(blendFlow(songs, [], pool, likes)).toHaveLength(songs.length + 1)
    expect(blendFlow([], [], pool, likes)).toEqual([])
    expect(blendFlow(songs, [], [], likes)).toBe(songs)
  })

  it('keeps a playing suggestion in the wheel after toggling the setting or refreshing the feed', () => {
    const original = blendFlow(songs, songs, [pick(101)], likes)
    const queue = mixTracksToUnified(original, 'mix')
    const view = playingMix({ key: 'mix', kind: 'flow', title: '', description: '', tracks: songs }, queue[2], queue)
    expect(queue[2].provenance).toMatchObject({ origin: 'home', seedIds: ['local:1'], recordingGroup: 'sc:101' })
    expect(view.active).toBe(true)
    expect(view.index).toBe(2)
    expect(view.tracks[2].externalId).toBe('101')
    expect(view.tracks.length).toBe(original.length)
  })
})
