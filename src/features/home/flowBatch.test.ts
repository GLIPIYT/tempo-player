import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HomePageData, ScTrack, Track, UnifiedTrack } from '../../types/models'
import { getFlowTaste, recentFlowStreams, rememberFlowPass, resetFlowListening } from './flowFeedback'
import { libraryBatch, libraryPool, makeFlowBatch } from './flowBatch'

const sets = vi.hoisted(() => new Map<string, { tracks: ScTrack[] }>())
vi.mock('./flowPlaylistCache', () => ({ cachedFlowSets: () => sets, directStream: () => true }))
vi.mock('./flowStarter', () => ({ starterFlow: async () => undefined }))
vi.mock('../recommendations/service', () => ({
  recommendationLanguagePreference: () => null,
  recommendationService: {
    manualFlowKeys: () => [], flowRecordingGroup: (key: string) => key,
    getFlowCandidates: () => [], getSnapshot: () => ({ retryAt: Infinity }), flowAudioScore: () => () => 0,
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
  beforeEach(() => { resetFlowListening(); sets.clear() })

  it('does not use a small local collection as a tight online loop at any spacing', () => {
    tracks.forEach(rememberFlowPass)
    const pool = libraryPool(data, tracks)
    for (const spacing of [1, 2, 3, 5]) expect(libraryBatch(pool, [], spacing)).toEqual([])
    expect(libraryBatch(pool, [], -1)).toHaveLength(2)
  })

  it('bounds fast skip history without training dislikes and keeps the recent tail out of exhausted sets', async () => {
    const skipped = Array.from({ length: 500 }, (_, i) => stream(i + 1))
    for (const track of skipped) rememberFlowPass(track)
    expect(recentFlowStreams()).toHaveLength(320)
    expect(getFlowTaste().blocked.size).toBe(0)
    expect(getFlowTaste().score(skipped[499])).toBe(0)
    sets.set('source', { tracks: skipped.slice(350) })
    const queue = [{ source: 'soundcloud', sourceId: '351', title: 'Recording 351', artists: ['Band 351'],
      durationSec: 180, homeMixKey: 'mix' }] as UnifiedTrack[]
    const result = await makeFlowBatch(data, libraryPool(data, [], getFlowTaste(), queue), [], 0, queue)
    expect(result.length).toBeGreaterThan(0)
    expect(result.every(item => Number(item.externalId) > 351 && Number(item.externalId) <= 436)).toBe(true)
  })
})
