import { describe, expect, it } from 'vitest'
import { ListeningAccumulator } from '../../player/listeningSession'
import { QueueController } from '../../player/queue'
import type { UnifiedTrack } from '../../types/models'
import { listeningSignal, skipStreaks } from '../recommendations/listeningSignals'
import { recommendationTrack, type ListeningEvent } from '../recommendations/types'
import { chooseFlowSwap, matchesPair, skipPairs } from './flowAdaptive'
import { collectListen, type FlowListen } from './flowLearning'
import { buildSeedMemory } from './flowSeedMemory'
import { buildFlowTaste, flowVote } from './flowTaste'
import { FlowSlot } from './flowTransitions'

function song(i: number): UnifiedTrack {
  const seed = i === 8 || i < 2 ? 'shared' : 'other'
  return {
    homeMixKey: 'mix', flowEntry: 'slot' + i, flowSpacing: 0, flowPick: true, flowArtist: 'artist' + i,
    title: 'Title ' + i, artists: ['Artist ' + i], durationSec: 180, source: 'soundcloud', sourceId: String(i),
    dbId: null, album: null, coverPath: null, playable: true, localPath: null, externalUrl: null, gainDb: null,
    provenance: { origin: 'home', recommendationId: 'flow:' + i, seedIds: ['soundcloud:' + seed] },
  }
}

function skip(i: number, wheel = false): ListeningEvent {
  const track = recommendationTrack(song(i))
  track.traits = { flowEntry: 'slot' + i, flowWheel: wheel }
  return { track, id: 'play' + i, revision: 1, generation: 1, trackKey: track.trackKey, startedAt: i * 10_000,
    finished: true, durationSec: 180, elapsedSec: 5, coveredSec: 5, startReason: 'queue', playbackRate: 1,
    endReason: wheel ? 'select' : 'next' }
}

const pair = { previous: 'slot0', skipped: 'slot1', end: 15_000 }
const queue = () => Array.from({ length: 10 }, (_, i) => song(i))
const silent = () => 0

describe('Live Flow adaptation', () => {
  it('only pairs consecutive negative sessions once, including local entries', () => {
    const accept = skipPairs()
    const first = skip(0)
    first.track.provenance = undefined
    first.track.source = 'local'
    first.trackKey = first.track.trackKey = 'local:42'
    expect(accept(first)).toBeUndefined()
    expect(accept(first)).toBeUndefined()
    expect(accept({ ...skip(1), finished: false })).toBeUndefined()
    expect(accept(skip(1))).toEqual(pair)
    expect(accept(skip(2))).toBeUndefined()
    expect(accept({ ...skip(3), generation: 2 })).toBeUndefined()
    expect(accept({ ...skip(4), generation: 2, startedAt: 300_000 })).toBeUndefined()
  })

  it('breaks a streak on quick browsing, an actual listen or a different context', () => {
    const outside = skip(1)
    outside.track.traits = undefined
    for (const other of [skip(1, true), outside, { ...skip(1), elapsedSec: 1, coveredSec: 1 },
      { ...skip(1), elapsedSec: 155, coveredSec: 155 }]) {
      const accept = skipPairs()
      accept(skip(0))
      expect(accept(other)).toBeUndefined()
      expect(accept(skip(2))).toBeUndefined()
    }
    const accept = skipPairs()
    accept(skip(0))
    expect(accept({ ...skip(1), trackKey: skip(0).trackKey })).toBeUndefined()
  })

  it('records the actual wheel gesture without mutating earlier checkpoints', () => {
    const session = new ListeningAccumulator()
    session.begin(song(0), 'queue')
    const checkpoint = session.checkpoint()
    expect(session.finish('select', true)?.track.traits).toMatchObject({ flowEntry: 'slot0', flowWheel: true })
    expect(checkpoint?.track.traits?.flowWheel).toBeUndefined()
    session.begin({ ...song(1), homeMixKey: 'hour' }, 'manual')
    expect(session.finish('select', true)?.track.traits?.flowWheel).toBeUndefined()
  })

  it('keeps quick wheel skips weak and out of suppression without weakening Next or longer listens', () => {
    const skim = skip(0, true)
    expect(listeningSignal(skim)).toBeCloseTo(listeningSignal(skip(0)) / 4)
    expect(listeningSignal({ ...skip(0), startReason: 'manual', endReason: 'select' })).toBe(listeningSignal(skip(0)))
    expect(listeningSignal({ ...skim, elapsedSec: 12 })).toBe(listeningSignal(skip(0)))
    expect(skipStreaks([skim], key => key, 100_000).size).toBe(0)
    const history = new Map<string, FlowListen>()
    collectListen(history, skim, 100_000)
    const weight = buildSeedMemory([...history.values()], 100_000)(['soundcloud:shared'])
    expect(weight).toBeLessThan(0)
    expect(weight).toBeGreaterThan(-.01)
  })

  it('moves a different source forward beyond the five covers and leaves user entries in place', () => {
    const tracks = queue()
    tracks.splice(5, 0, { ...song(20), homeMixKey: undefined, flowEntry: undefined })
    const swap = chooseFlowSwap(tracks, 2, pair, buildFlowTaste([], []), silent)
    expect(swap).toEqual({ first: 'slot8', second: 'slot9' })
    const ctl = new QueueController()
    ctl.setQueue(tracks, 2)
    const before = ctl.snapshotItems()
    expect(ctl.swapFlowTail('slot7', 'slot9')).toBe(false)
    expect(ctl.swapFlowTail(swap!.first, swap!.second)).toBe(true)
    expect(ctl.current()).toBe(before[2])
    expect(ctl.snapshotItems()).toEqual([...before.slice(0, 9), before[10], before[9]])
    expect(before[9].flowEntry).toBe('slot8')
  })

  it('preserves spacing, artist gaps and explicit favourites, and ignores stale feedback', () => {
    const tracks = queue()
    const taste = buildFlowTaste([], [])
    expect(matchesPair(tracks, 3, pair)).toBe(false)
    expect(chooseFlowSwap(tracks, 2, pair, buildFlowTaste([flowVote(tracks[1])], []), silent)).toBeUndefined()
    tracks[9].flowPick = false
    expect(chooseFlowSwap(tracks, 2, pair, taste, silent)).toBeUndefined()
    tracks[9].flowPick = true
    tracks[9].flowArtist = tracks[7].flowArtist
    expect(chooseFlowSwap(tracks, 2, pair, taste, silent)).toBeUndefined()
  })

  it('measures a seed changing the winner only within the winning tier', () => {
    const choice = new FlowSlot<string>()
    choice.consider('one', 1, .5, .05)
    choice.consider('two', 1, .4, .05, .2)
    expect(choice.best).toBe('two')
    expect(choice.memoryChanged()).toBe(true)
    choice.consider('three', 2, .1, 0)
    expect(choice.best).toBe('three')
    expect(choice.memoryChanged()).toBe(false)
  })
})
