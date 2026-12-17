import { describe, expect, it } from 'vitest'
import type { Track } from '../../types/models'
import { blendFlow, flowBase, type FlowCandidate } from './flowRanking'
import { recentRecordings } from './flowRecency'
import { buildFlowTaste, flowVote } from './flowTaste'
import { flowAcoustics } from '../recommendations/profile'
import { playingMix, shuffleMix } from './mixOrder'
import { QueueController } from '../../player/queue'
import { mixTracksToUnified } from '../../utils/unified'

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
