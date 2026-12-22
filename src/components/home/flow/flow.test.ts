import { describe, expect, it } from 'vitest'
import type { Track, UnifiedTrack } from '../../../types/models'
import type { HourMix } from '../../../utils/hourMixes'
import { QueueController } from '../../../player/queue'
import { arcSlots, captionChanged, wrapped } from './songs'
import { arcPose, arcTravel, closestTurn, coastTarget } from './arcMotion'
import { artworkTint } from './coverTint'
import { playingMix, shuffleMix } from '../../../features/home/mixOrder'

describe('Home flow', () => {
  it('takes one step to either neighbour when starting a fresh flow', () => {
    const preview = Array.from({ length: 28 }, (_, id) => ({ id, title: '', artist: '', image: null }))
    const queue = preview.map(song => ({ ...song, flowEntry: 'slot-' + song.id }))
    expect(arcTravel(preview, queue, 0, 27, true)).toEqual({ start: 28, end: 27 })
    expect(arcTravel(preview, queue, -.25, 27, true)).toEqual({ start: 27.75, end: 27 })
    expect(arcTravel(preview, queue, 0, 1, true)).toEqual({ start: 0, end: 1 })
    expect(arcTravel(preview, queue, 0, 0, true)).toEqual({ start: 0, end: 0 })
    expect(arcTravel(queue, queue.slice(8), 27, 19, true)).toEqual({ start: 19, end: 19 })
    // The first extra batch can land while the wheel still straddles the seam.
    const extended = [...queue, ...queue.slice(0, 3).map(song => ({ ...song, flowEntry: 'next-' + song.id }))]
    expect(arcTravel(queue, extended, 27.8, 27, true)).toEqual({ start: 27, end: 27 })
  })

  it('does not spin through an unrelated queue on return from search or a reranked preview', () => {
    const songs = Array.from({ length: 30 }, (_, id) => ({ id, title: '', artist: '', image: null }))
    const reordered = [...songs.slice(14), ...songs.slice(0, 14)]
    expect(arcTravel(songs, reordered, 0, 0, false)).toEqual({ start: 0, end: 0 })
    expect(arcTravel(songs, reordered, 0, 0, true)).toEqual({ start: 0, end: 0 })
    expect(arcTravel(songs, songs, 14, 0, true)).toEqual({ start: 0, end: 0 })
    const reranked = [songs[9], songs[7], songs[0], ...songs.slice(10)]
    expect(arcTravel(songs, reranked, 0, 0, true)).toEqual({ start: 0, end: 0 })
  })

  it('animates the caption once per selection, not again on handoff, reindex or credit correction', () => {
    const preview = { id: 'sc:21', title: 'Light', artist: 'Band', image: null }
    const first = { ...preview, flowEntry: 'a' }
    const second = { ...preview, id: 'sc:22', flowEntry: 'b' }
    const original = { ...second, id: 'sc:23', title: 'Light (official)' }
    expect(captionChanged(preview, first)).toBe(false)
    expect(captionChanged(first, second)).toBe(true)
    expect(captionChanged(second, original)).toBe(false)
    expect(captionChanged(original, { ...original, image: '/cover' })).toBe(false)
    expect(captionChanged(original, { ...original, flowEntry: 'c' })).toBe(true)
  })
  it.each([0, 1, 2, 3, 4, 10, 11, 12, 50, 300])('only mounts nearby covers once for %i songs', length => {
    const songs = Array.from({ length }, (_, id) => ({ id, title: String(id), artist: '', image: null }))
    const slots = arcSlots(songs, -1)
    expect(slots.length).toBeLessThanOrEqual(11)
    expect(new Set(slots.map(slot => slot.song.id)).size).toBe(slots.length)
    if (length) expect(slots.find(slot => !slot.offset)?.song).toBe(songs[length - 1])
  })

  it('moves smoothly through both ends of a mix and limits flick distance', () => {
    expect(closestTurn(23, 0, 24)).toBe(24)
    expect(closestTurn(0, 23, 24)).toBe(-1)
    expect(wrapped(-25, 24)).toBe(23)
    expect(coastTarget(3.2, 100, 24)).toBe(5)
    expect(coastTarget(3.2, 0, 24)).toBe(3)
    expect(arcPose(-.5, 24)['--scale']).toBe(arcPose(.5, 24)['--scale'])
    expect(arcPose(1.5, 3).opacity).toBe(0)
  })

  it('ignores transparent pixels and uses neutral light for monochrome artwork', () => {
    const blue = [0, 0, 255, 255]
    expect(artworkTint(new Uint8ClampedArray([...blue, 255, 0, 0, 0]))).toBe('rgb(86 86 240)')
    expect(artworkTint(new Uint8ClampedArray([80, 80, 80, 255]))).toBe('#c4c6cf')
  })

  const tracks = [
    { id: 7, source: 'local' },
    { id: -7, source: 'soundcloud', externalId: '7' },
    { id: 42, source: 'youtube', externalId: 'video' },
  ] as Track[]
  const mix: HourMix = { key: 'mix', kind: 'hour', tracks, title: '', description: '' }
  const queued = tracks.map(track => ({
    source: track.source, sourceId: track.externalId ?? String(track.id), homeMixKey: mix.key,
  })) as UnifiedTrack[]

  it('does not pause another mix or a normal queue that contains the same song', () => {
    for (const homeMixKey of ['other', undefined]) {
      expect(playingMix(mix, { ...queued[1], homeMixKey }, queued).active).toBe(false)
    }
    expect(playingMix(mix, null, queued).active).toBe(false)
    expect(playingMix({ ...mix, tracks: [] }, queued[0], queued).active).toBe(false)
  })

  it('respects source and actual play order, ignoring duplicates and unrelated queue additions', () => {
    const current = queued[1]
    const order = [{ ...queued[0], homeMixKey: undefined }, queued[2], queued[2], current]
    expect(playingMix(mix, current, order)).toEqual({ active: true, tracks: [tracks[2], tracks[1]], index: 1 })
  })

  it('keeps the active cover in sync after global shuffle without rewriting the original mix', () => {
    const original = [...tracks]
    expect(shuffleMix(tracks)).not.toBe(tracks)
    const queue = new QueueController()
    queue.setShuffled(true)
    queue.setQueue(queued, 1)
    queue.next('off')
    const view = playingMix(mix, queue.current(), queue.getItems())
    expect(view.tracks[0]).toBe(tracks[1])
    expect(view.index).toBe(1)
    expect(view.tracks[view.index].source).toBe(queue.current()?.source)
    expect(tracks).toEqual(original)
  })
})
