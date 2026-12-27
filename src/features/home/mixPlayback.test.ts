import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Track, UnifiedTrack } from '../../types/models'
import type { HourMix } from '../../utils/hourMixes'
import { selectMixTrack, startMyFlow } from './mixPlayback'

const player = vi.hoisted(() => ({
  getSnapshot: vi.fn(),
  playTracks: vi.fn(),
  playQueueIndex: vi.fn(),
  toggle: vi.fn(),
}))
vi.mock('../../player/controller', () => ({ playerController: player }))
vi.mock('../../utils/unified', () => ({
  mixTracksToUnified: (tracks: Track[], key: string) => tracks.map(item => ({ ...item, homeMixKey: key })),
}))

const tracks = [
  { id: 7, source: 'local' },
  { id: -7, source: 'soundcloud', externalId: '7' },
] as Track[]
const mix: HourMix = { key: 'hour', kind: 'hour', tracks, title: '', description: '' }
const queue = [
  { source: 'local', sourceId: '7', homeMixKey: 'other' },
  { source: 'soundcloud', sourceId: '7', homeMixKey: 'hour' },
  { source: 'local', sourceId: '7' },
  { source: 'local', sourceId: '7', homeMixKey: 'hour' },
] as UnifiedTrack[]

describe('Home mix playback', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    player.getSnapshot.mockReturnValue({ queue, currentTrack: queue[1] })
  })

  it('resumes the restored Flow entry instead of replacing its queue or jumping to the first song', () => {
    const currentTrack = { ...queue[3], homeMixKey: 'mix', flowEntry: 'restored-4' }
    const restored = { queue: [queue[0], currentTrack], currentTrack, queueIndex: 1, isPlaying: false }
    player.getSnapshot.mockReturnValue(restored)
    expect(startMyFlow({ ...mix, key: 'mix', kind: 'flow' })).toBe(true)
    player.getSnapshot.mockReturnValue({ ...restored, isPlaying: true })
    expect(startMyFlow(null)).toBe(true)
    expect(player.toggle).toHaveBeenCalledTimes(1)
    expect(player.playTracks).not.toHaveBeenCalled()
    expect(player.playQueueIndex).not.toHaveBeenCalled()
  })

  it('reuses the right entries even with manual additions and matching ids from other sources', () => {
    selectMixTrack(mix, tracks, 0)
    selectMixTrack(mix, tracks, 1)
    selectMixTrack(mix, [tracks[1], tracks[0]], 1)
    expect(player.playQueueIndex.mock.calls).toEqual([[3], [1], [3]])
    expect(player.playTracks).not.toHaveBeenCalled()
  })

  it('tags a wheel selection only for the active Flow, never the ordinary Next button', () => {
    const currentTrack = { ...queue[3], homeMixKey: 'mix', flowEntry: 'a' }
    const next = { ...queue[1], homeMixKey: 'mix', flowEntry: 'b' }
    player.getSnapshot.mockReturnValue({ queue: [currentTrack, next], currentTrack })
    const flow = { ...mix, key: 'mix', kind: 'flow' as const }
    selectMixTrack(flow, tracks, 1, true)
    selectMixTrack(flow, tracks, 1)
    expect(player.playQueueIndex.mock.calls).toEqual([[1, true], [1]])
  })

  it('starts a new queue only when the chosen mix is not loaded', () => {
    selectMixTrack({ ...mix, key: 'different' }, tracks, 1)
    expect(player.playTracks).toHaveBeenCalledWith(tracks.map(track => ({ ...track, homeMixKey: 'different' })), 1)
    expect(player.playQueueIndex).not.toHaveBeenCalled()
  })

  it('starts the preview rather than resuming a stale entry when another mix is active', () => {
    player.getSnapshot.mockReturnValue({ queue, currentTrack: queue[0] })
    selectMixTrack(mix, tracks, 0)
    expect(player.playTracks).toHaveBeenCalledWith(tracks.map(track => ({ ...track, homeMixKey: 'hour' })), 0)
    expect(player.playQueueIndex).not.toHaveBeenCalled()
  })
})
