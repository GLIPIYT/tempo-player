import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../../api/client'
import { rememberSoundCloudTrack } from '../../soundcloud/cacheMetadata'
import type { HomePageData, ScTrack, Track, UnifiedTrack } from '../../types/models'
import { getFlowTaste, recentFlowStreams, rememberFlowPass, resetFlowListening, learnFlowListening, FLOW_HISTORY_LIMIT } from './flowFeedback'
import type { ListeningEvent } from '../recommendations/types'
import { flowWindow, libraryBatch, libraryPool, makeFlowBatch, sampleFlowLibrary } from './flowBatch'
import { recommendationService } from '../recommendations/service'
import { buildFlowTaste, flowVote } from './flowTaste'
import * as starter from './flowStarter'

const sets = vi.hoisted(() => new Map<string, { tracks: ScTrack[] }>())
vi.mock('./flowPlaylistCache', () => ({ cachedFlowSets: () => sets, directStream: () => true }))
vi.mock('./flowStarter', () => ({ starterFlow: async () => undefined }))
vi.mock('../recommendations/service', () => ({
  recommendationLanguagePreference: () => null,
  recommendationService: {
    manualFlowKeys: () => [], flowRecordingGroup: (key: string) => key,
    getFlowCandidates: () => [], getSnapshot: () => ({ retryAt: Infinity }),
    flowAudioScore: () => Object.assign(() => 0, { viaSeeds: () => 0, transition: () => undefined }), warmLibraryAudio: () => {},
  },
}))

function song(id: number): Track {
  return { id, title: 'Song ' + id, artistName: 'Artist ' + id, source: 'local',
    durationSec: 180, playCount: 0, skipCount: 0, fileSize: 1 } as Track
}
function stream(id: number): ScTrack {
  return { id: String(id), artist: 'Band ' + id, title: 'Recording ' + id, durationMs: 180000,
    streamable: true, hasHls: true, hasProgressive: false, artworkUrl: null, artistAvatarUrl: null, permalinkUrl: null }
}
const tracks = [song(1), song(2)]
const data = { total: 2, mixLibrary: tracks, played: [], topTracks: [], likedTracks: [tracks[0]] } as unknown as HomePageData

describe('Flow rotation', () => {
  beforeEach(() => { vi.restoreAllMocks(); resetFlowListening(); sets.clear() })

  it('tries curated sources instead of lowering the floor when a large streaming pool is weak', async () => {
    const taste = buildFlowTaste([flowVote(stream(99))], [])
    const weak = Array.from({ length: 14 }, (_, i) => ({
      track: stream(i + 100), group: 'sc:' + (i + 100), affinity: .1, seeds: [], origins: [], alternates: [],
    }))
    vi.spyOn(recommendationService, 'getFlowCandidates').mockReturnValueOnce(weak)
    const fallback = vi.spyOn(starter, 'starterFlow').mockResolvedValueOnce({
      candidates: [{ track: stream(500), group: 'sc:500', affinity: 1.5, seeds: [], origins: ['set:ru'] }],
      seedIds: [], pending: Promise.resolve([]), extras: () => [],
      plan: { position: 0, previousArtist: '', picks: new Map(), moods: new Map(), slots: ['playlist'] },
    })
    const result = await makeFlowBatch(data, libraryPool(data, [], taste, [], 'all'), [], 0)
    expect(fallback).toHaveBeenCalledOnce()
    expect(result.map(track => track.externalId)).toEqual(['500'])
  })

  it('keeps the initial wheel intact and only commits a short refill as taste changes', () => {
    const planned = Array.from({ length: 30 }, (_, i) => song(i + 1))
    expect(flowWindow(planned, true)).toEqual(planned.slice(0, 12))
    expect(flowWindow(planned, false)).toEqual(planned.slice(0, 6))
    expect(flowWindow(tracks, false)).toBe(tracks)
    expect(planned).toHaveLength(30)
  })

  it('looks beyond a full page by one artist even with a populated library', async () => {
    const candidate = (track: ScTrack) => ({ track, group: 'sc:' + track.id, affinity: 1, seeds: [], origins: [], alternates: [] })
    const page = Array.from({ length: 40 }, (_, i) => candidate({ ...stream(i + 100), artist: 'Solo' }))
    vi.spyOn(recommendationService, 'getFlowCandidates').mockReturnValueOnce(page)
    const expand = vi.spyOn(starter, 'starterFlow').mockResolvedValueOnce({
      candidates: Array.from({ length: 10 }, (_, i) => candidate(stream(i + 500))),
      seedIds: [], pending: Promise.resolve([]), extras: () => [],
      plan: { position: 0, previousArtist: '', picks: new Map(), moods: new Map(), slots: Array(8).fill('personal') },
    })
    const pool = libraryPool(data, [])
    expect(pool.sparse).toBe(false)
    const result = await makeFlowBatch(data, pool, [], 0)
    expect(expand).toHaveBeenCalledOnce()
    expect(new Set(result.map(track => track.artistName)).size).toBe(8)
  })

  it('finds older music beyond a full page of recent tracks without copying the entire library', async () => {
    const songs = Array.from({ length: 1541 }, (_, i) => song(i + 1))
    const home = { ...data, total: songs.length, mixLibrary: songs.slice(0, 300) }
    const page = vi.spyOn(api, 'libraryTracks').mockImplementation(async (_, limit, offset) => songs.slice(offset, offset + limit))
    home.mixLibrary.forEach(rememberFlowPass)
    const sampled = await sampleFlowLibrary(home, 'start')
    expect(page).toHaveBeenCalledTimes(2)
    expect(home.mixLibrary).toHaveLength(300)
    expect(sampled.mixLibrary).toHaveLength(428)
    expect(new Set(sampled.mixLibrary.map(song => song.id)).size).toBe(428)
    const first = libraryBatch(libraryPool(sampled, tracks), [], 1)
    expect(first).toHaveLength(24)
    expect(first.every(song => song.id > 300)).toBe(true)
    expect(await sampleFlowLibrary(data, 'start')).toBe(data)
    expect(page).toHaveBeenCalledTimes(2)
  })

  it('does not use a small local collection as a tight online loop at any spacing', () => {
    tracks.forEach(rememberFlowPass)
    const pool = libraryPool(data, tracks)
    for (const spacing of [1, 2, 3, 5]) expect(libraryBatch(pool, [], spacing)).toEqual([])
    expect(libraryBatch(pool, [], -1)).toHaveLength(2)
  })

  it('bounds fast skip history without training dislikes and keeps the recent tail out of exhausted sets', async () => {
    const skipped = Array.from({ length: FLOW_HISTORY_LIMIT + 50 }, (_, i) => stream(i + 1))
    for (const track of skipped) rememberFlowPass(track)
    expect(recentFlowStreams()).toHaveLength(FLOW_HISTORY_LIMIT)
    expect(getFlowTaste().blocked.size).toBe(0)
    expect(getFlowTaste().score(skipped[499])).toBe(0)
    const offset = skipped.length - 150
    sets.set('source', { tracks: skipped.slice(offset) })
    const queue = [{ source: 'soundcloud', sourceId: String(offset + 1), title: 'Recording ' + (offset + 1), artists: ['Band ' + (offset + 1)],
      durationSec: 180, homeMixKey: 'mix' }] as UnifiedTrack[]
    const result = await makeFlowBatch(data, libraryPool(data, [], getFlowTaste(), queue), [], 0, queue)
    expect(result.length).toBeGreaterThan(0)
    expect(result.every(item => Number(item.externalId) > offset + 1 && Number(item.externalId) <= skipped.length - 64)).toBe(true)
  })

  it('does not reopen yesterday’s favourites on a daily restart, even after 24 hours', () => {
    const songs = Array.from({ length: 80 }, (_, i) => song(i + 1))
    const yesterday = songs.slice(0, 40)
    const events: ListeningEvent[] = yesterday.map((track, i) => ({
      id: String(i), revision: 1, generation: 100, finished: true, trackKey: 'local:' + track.id,
      startReason: 'queue', endReason: i % 2 ? 'next' : 'end', playbackRate: 1,
      startedAt: Date.now() - (24.1 + i * .15) * 3600000, durationSec: 180,
      elapsedSec: i % 2 ? .4 : 180, coveredSec: i % 2 ? .4 : 180,
      track: { trackKey: 'local:' + track.id, source: 'local', sourceId: String(track.id),
        dbId: track.id, title: track.title, artists: [track.artistName!], durationSec: 180,
        album: null, coverPath: null, externalUrl: null },
    }))
    learnFlowListening(events)
    const source = { ...data, total: songs.length, likedTracks: yesterday, mixLibrary: songs }
    const pool = libraryPool(source, yesterday)
    const next = libraryBatch(pool, [], 1)
    expect(next).toHaveLength(24)
    expect(next.every(track => track.id > 40)).toBe(true)
    expect(libraryBatch(libraryPool(source, yesterday), [], 1)).toEqual(next)
    expect(pool.recent({ ...stream(999), artist: 'Artist 1', title: 'Song 1' })).toBe(true)
    expect(pool.recent({ ...stream(999), artist: 'Artist 1', title: 'Song 1 (Remix)' })).toBe(false)
    learnFlowListening([{ ...events[0], generation: 101, startedAt: Date.now() - 8 * 86400000 }])
    expect(recentFlowStreams()).toHaveLength(0)
  })

  it('keeps already skipped tracks out when starting another preview with no new votes', () => {
    const first = libraryBatch(libraryPool(data, tracks), [], 1)
    rememberFlowPass(first[0])
    const next = libraryBatch(libraryPool(data, tracks), [], 1)
    expect(next).toEqual([first[1]])
    expect(getFlowTaste().blocked.size).toBe(0)
  })

  it('recognizes the catalog credit even if the queue only stored the uploader', () => {
    const upload = { ...stream(67777), artist: 'Uploader', title: 'The song' }
    rememberSoundCloudTrack({ ...upload, metadataArtist: 'The band' })
    rememberFlowPass(upload)
    const pool = libraryPool(data, tracks)
    const original = { ...stream(67778), artist: 'The band', title: 'The song' }
    expect(pool.recent(original)).toBe(true)
    expect(pool.recent({ ...original, title: 'The song (slowed)' })).toBe(false)
    expect(pool.recent({ ...original, artist: 'Another band' })).toBe(false)
  })
})
