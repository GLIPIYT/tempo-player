import { describe, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import type { ScTrack, Track, UnifiedTrack } from '../../types/models'
import type { ListeningEvent } from '../recommendations/types'
import { createFlowMetrics, flowMetrics, flushFlowMetrics } from './flowMetrics'
import { blendFlow } from './flowRanking'
import { buildFlowTaste } from './flowTaste'
import { flowCatalogTags, warmFlowCatalog } from './flowCatalog'
import { originalPreview, originalTail, resolvePoolOriginals } from './flowOriginals'
import { mixTracksToUnified } from '../../utils/unified'
import { transientSoundCloudTrack } from '../../utils/transientTracks'

vi.mock('@tauri-apps/api/core', async importOriginal => ({
  ...await importOriginal<typeof import('@tauri-apps/api/core')>(), invoke: vi.fn(),
}))

const pick = { homeMixKey: 'mix', flowEntry: 'slot', flowPick: true, source: 'soundcloud', sourceId: '512' } as UnifiedTrack
const copy: ScTrack = {
  id: '201', title: 'северный свет', artist: 'fan', uploaderId: '20', isrc: 'GBABC0100001',
  streamable: true, hasHls: true, hasProgressive: false, durationMs: 180000,
  permalinkUrl: 'https://soundcloud.com/fan/track', artistAvatarUrl: null, artworkUrl: null,
}
const original = { ...copy, id: '202', uploaderId: '21', artist: 'Band', uploaderVerified: true,
  permalinkUrl: 'https://soundcloud.com/band/track' }
const recording = { id: 'mbid', title: original.title, artist: original.artist, isrcs: [copy.isrc],
  durationMs: original.durationMs, tags: ['ambient'], detail: '' }
const candidate = (track: ScTrack, alternates: ScTrack[] = []) => ({
  track, group: 'soundcloud:' + track.id, seeds: [], origins: [], affinity: 1, alternates,
})

describe('Local My flow metrics', () => {
  it('deduplicates rejected recordings and attributes a confirmed recovery outcome to the actual control', () => {
    const stats = createFlowMetrics(() => {})
    stats.filtered('kids', 'soundcloud:123')
    stats.filtered('kids', 'soundcloud:123')
    stats.filtered('weak', 'soundcloud:456')
    stats.stage(pick, stats.choice({} as Track, { recovery: true }))
    stats.adapted(pick.flowEntry!)
    stats.observe(pick, true)
    stats.observe(pick, true)
    stats.navigate(pick, 'skipHome')
    const event = { id: 'moved', finished: true, startReason: 'queue', endReason: 'select',
      durationSec: 180, elapsedSec: 5, coveredSec: 5,
      track: { sourceId: pick.sourceId, traits: { flowEntry: pick.flowEntry } } } as ListeningEvent
    stats.listen(event)
    stats.listen(event)
    expect(stats.snapshot()).toMatchObject({ filteredKids: 1, filteredWeak: 1, recoveryQueued: 1, recoveryPlayed: 1,
      recoverySkipped: 1, skipHome: 1, skipOther: 0, adaptAuto: 1, adaptAutoSkipped: 1 })
    expect(JSON.stringify(stats.snapshot())).not.toContain('soundcloud:')
  })

  it('distinguishes confirmed moves, changed winners and actual first outcomes per slot', () => {
    const stats = createFlowMetrics(() => {})
    stats.stage(pick, stats.choice({} as Track, { memory: .12, memoryChanged: true }))
    stats.observe(pick)
    stats.observe(pick)
    expect(stats.snapshot()).toMatchObject({ memoryChangedQueued: 1, memoryChangedPlayed: 0, adaptApplied: 0 })
    stats.adapted(pick.flowEntry!)
    stats.observe(pick, true)
    stats.observe(pick, true)
    const play = { id: 'listened', finished: true, endReason: 'end', durationSec: 180, elapsedSec: 161, coveredSec: 161,
      track: { sourceId: pick.sourceId, traits: { flowEntry: pick.flowEntry } } } as ListeningEvent
    stats.listen(play)
    stats.listen(play)
    stats.listen({ ...play, id: 'again', endReason: 'next', elapsedSec: 5, coveredSec: 5 })
    const skim = { ...play, id: 'skim', endReason: 'select' as const, elapsedSec: 5, coveredSec: 5,
      track: { ...play.track, traits: { flowEntry: 'other-slot', flowWheel: true } } }
    stats.listen(skim)
    stats.listen({ ...skim, id: 'tap', elapsedSec: 1, coveredSec: 1 })
    expect(stats.snapshot()).toMatchObject({ memoryChangedPlayed: 1, memoryBoosted: 1, memoryPositive: 1, memorySkipped: 0,
      adaptApplied: 1, adaptPlayed: 1, adaptPositive: 1, adaptSkipped: 0, wheelSkims: 1, wheelNeutral: 1 })
    expect(JSON.stringify(stats.snapshot())).not.toContain('other-slot')
  })

  it('distinguishes reserve tracks from familiar priority after queue restoration and reports current like adjustments', () => {
    const stats = createFlowMetrics(() => {})
    const restored = { ...pick, provenance: { origin: 'home' as const, recommendationId: 'flow:starter:2:512:1:reserve:known' } }
    stats.observe(restored)
    stats.observe(restored)
    expect(stats.snapshot()).toMatchObject({ reserveQueued: 1, reservePlayed: 0 })
    stats.observe(restored, true)
    stats.observe(restored, true)
    stats.observe({ ...pick, sourceId: 'other' }, true)
    expect(stats.snapshot()).toMatchObject({ scPlayed: 2, reservePlayed: 1, familiarPriorityPlayed: 0, discoveryPlayed: 0 })
    stats.observe({ ...restored, sourceId: 'other' }, true)
    expect(stats.snapshot()).toMatchObject({ scPlayed: 2, reservePlayed: 2, reserveQueued: 2 })
    const weights = new Map<string, { weight: number; pairedAt?: number }>([
      ['first', { pairedAt: 123, weight: .4 }], ['other', { weight: .9 }],
    ])
    stats.likeFeedback(weights)
    stats.likeFeedback(weights)
    expect(stats.snapshot()).toMatchObject({ pairedLikes: 1, laterSkippedLikes: 1 })
    stats.likeFeedback(new Map())
    expect(stats.snapshot()).toMatchObject({ pairedLikes: 0, laterSkippedLikes: 0 })
  })

  it('counts restored first encounters, distinct reactions and the latest interval', () => {
    const stats = createFlowMetrics(() => {})
    const entry = { ...pick, provenance: { origin: 'home' as const, recommendationId: 'flow:512:discovery' } }
    stats.observe(entry, true)
    stats.observe(entry, true)
    const skip = { id: 'exit', finished: true, endReason: 'next', durationSec: 180, elapsedSec: 4, coveredSec: 4,
      track: { provenance: entry.provenance } } as ListeningEvent
    stats.listen(skip)
    stats.listen(skip)
    stats.listen({ ...skip, id: 'good', endReason: 'end', elapsedSec: 180, coveredSec: 180 })
    stats.cadence(8)
    stats.cadence(7)
    expect(stats.snapshot()).toMatchObject({ discoveryPlayed: 1, discoveryQueued: 1, untrackedPicksPlayed: 1,
      discoverySkips: 1, discoveryPositive: 1, discoveryInterval: 7 })
  })

  it('distinguishes real audio, indirect evidence and discovery without counting repeated snapshots', () => {
    const stats = createFlowMetrics(() => {})
    const source = stats.choice({} as Track, { session: .3, linked: true, audio: 'track' })
    stats.stage(pick, stats.choice(source, { discovery: true, transition: true, redirected: true, measured: true }))
    stats.observe(pick)
    expect(stats.snapshot()).toMatchObject({ discoveryQueued: 1, discoveryPlayed: 0, soundPlayed: 0, transitionPlayed: 0 })
    stats.observe(pick, true)
    stats.observe(pick, true)
    const indirect = { ...pick, sourceId: '79', flowEntry: 'next' }
    stats.stage(indirect, stats.choice({} as Track, { session: -.1, audio: 'seed' }))
    stats.observe(indirect, true)
    const skipped = { id: 'test-play', finished: true, endReason: 'next', durationSec: 180, elapsedSec: 4, coveredSec: 4,
      track: { provenance: { origin: 'home', recommendationId: 'flow:test' } } } as ListeningEvent
    stats.listen({ ...skipped, finished: false })
    stats.listen({ ...skipped, track: { ...skipped.track, provenance: undefined } })
    expect(stats.snapshot().skipsLearning).toBe(0)
    stats.listen(skipped)
    stats.listen(skipped)
    stats.listen({ ...skipped, id: 'tap', elapsedSec: .5, coveredSec: .5 })
    stats.listen({ ...skipped, id: 'full', endReason: 'end', elapsedSec: 180, coveredSec: 180 })
    expect(stats.snapshot()).toMatchObject({ soundPlayed: 1, soundSeedPlayed: 1, discoveryPlayed: 1,
      transitionPlayed: 1, transitionChanged: 1, transitionAudioPlayed: 1,
      sessionPositivePlayed: 1, sessionNegativePlayed: 1, connectionsPlayed: 1,
      skipsLearning: 1, listensNeutral: 1, listensPositive: 1 })
    expect(JSON.stringify(stats.snapshot())).not.toContain('test-play')
  })

  it('counts accepted edits once, and only counts playback after it starts', () => {
    const stats = createFlowMetrics(() => {})
    const proposed = stats.choice({} as Track, { ranked: true, replacedId: '77' })
    stats.stage(pick, proposed)
    stats.observe({ ...pick, sourceId: '77' })
    stats.observe({ ...pick, homeMixKey: 'other' }, true)
    stats.observe({ ...pick, flowEntry: 'other' })
    expect(stats.snapshot()).toMatchObject({ originalsReplaced: 0, originalsPlayed: 0, mbRankedQueued: 0 })
    for (let i = 0; i < 50; i++) stats.observe(pick)
    expect(stats.snapshot()).toMatchObject({ originalsReplaced: 1, originalsPlayed: 0, mbRankedQueued: 1 })
    stats.observe(pick, true)
    stats.observe(pick, true)
    expect(stats.snapshot()).toMatchObject({ originalsReplaced: 1, originalsPlayed: 1, mbRankedPlayed: 1, scPlayed: 1 })
  })

  it('tracks actual score changes, catalog-assisted original picks and failures without duplicate counts', async () => {
    vi.useFakeTimers()
    const ipc = vi.mocked(invoke)
    try {
      const taste = buildFlowTaste([{ key: 'local:7', title: 'Other', artist: 'Someone', genre: null, seconds: 180, tags: ['ambient'] }], [])
      ipc.mockResolvedValueOnce([recording])
      warmFlowCatalog([copy])
      await vi.advanceTimersByTimeAsync(6000)
      warmFlowCatalog([copy])
      expect(flowCatalogTags(copy.id)).toEqual(recording.tags)
      expect(flowMetrics.snapshot()).toMatchObject({ mbChecks: 1, mbFoundTracks: 1, mbTaggedTracks: 1, mbRecoveredArtists: 1 })
      const rank = (alternates: ScTrack[]) => blendFlow([], [], resolvePoolOriginals([candidate(copy, alternates)], () => true),
        new Set(), 0, 0, taste)
      const [tagged] = mixTracksToUnified(rank([]), 'mix')
      flowMetrics.observe(tagged, true)
      expect(flowMetrics.snapshot()).toMatchObject({ mbRankedTracks: 1, mbRankedQueued: 1, mbRankedPlayed: 1 })
      const [replacement] = mixTracksToUnified(rank([original]), 'mix')
      expect(replacement.sourceId).toBe(original.id)
      expect(flowMetrics.snapshot()).toMatchObject({ originalsFound: 1, mbAssistedFound: 1, originalsReplaced: 0 })
      flowMetrics.observe(replacement)
      const preview = originalPreview([transientSoundCloudTrack(copy)], taste)
      flowMetrics.observe(mixTracksToUnified(preview, 'mix')[0])
      const tail = originalTail([pick, tagged], 0, taste, () => false)
      flowMetrics.observe(tail![0], true)
      expect(flowMetrics.snapshot()).toMatchObject({ originalsReplaced: 1, mbAssistedReplaced: 1, originalsPlayed: 1 })

      ipc.mockResolvedValueOnce([{ ...recording, tags: [] }]).mockRejectedValueOnce('MusicBrainz throttled')
      warmFlowCatalog([original])
      await vi.advanceTimersByTimeAsync(2000)
      expect(flowMetrics.snapshot()).toMatchObject({ mbRequests: 3, mbMatches: 2, mbFoundTracks: 2, mbDetailErrors: 1,
        mbErrors: 0, mbThrottled: 1 })
      await vi.advanceTimersByTimeAsync(120_000)
      ipc.mockRejectedValueOnce('MusicBrainz unavailable')
      const failed = { ...copy, id: '401' }
      warmFlowCatalog([failed])
      await vi.advanceTimersByTimeAsync(120_001)
      ipc.mockResolvedValueOnce([])
      warmFlowCatalog([failed, { ...copy, id: '402' }])
      await vi.advanceTimersByTimeAsync(10)
      expect(flowMetrics.snapshot()).toMatchObject({ mbChecks: 4, mbCheckedTracks: 4, mbMatches: 2, mbMisses: 1, mbErrors: 1, mbNetworkErrors: 1 })
      ipc.mockResolvedValue(undefined)
      flushFlowMetrics()
      flushFlowMetrics()
      const lines = ipc.mock.calls.filter(([name]) => name === 'flow_metrics_log')
      expect(lines).toHaveLength(1)
      expect(lines[0][1]).toMatchObject({ snapshot: { seq: 1, mbCheckedTracks: 4, originalsReplaced: 1 } })
      expect(JSON.stringify(lines)).not.toContain(original.title)
      expect(JSON.stringify(lines)).not.toContain('soundcloud.com')
    } finally { vi.useRealTimers(); ipc.mockReset() }
  })
})
