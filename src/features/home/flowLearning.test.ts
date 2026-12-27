import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Track } from '../../types/models'
import type { ListeningEvent, RecommendationContext } from '../recommendations/types'
import { DAY, listeningSignal, skipStreaks } from '../recommendations/listeningSignals'
import { dislikeFlowTrack, getFlowTaste, learnFlowListening, prepareFlowPlaylists, resetFlowListening, restoreFlowTrack, updateFlowLike } from './flowFeedback'
import { contextLikeAdjustments, savedLikeTimes } from '../recommendations/likeSignals'
import { artistHistory } from './flowOpenness'
import { blendFlow, flowBase, type FlowCandidate } from './flowRanking'
import { collectListen, summarizeListens, type FlowListen } from './flowLearning'
import { flowVote } from './flowTaste'

const now = new Date(2026, 11, 22, 17).getTime()
const minute = 60_000
let generation = 200
function song(id: number, artistName = 'Artist ' + id, genre = '') {
  return { id, title: 'Title ' + id, source: 'local', artistName, genre,
    durationSec: 180, playCount: 0, skipCount: 0 } as Track
}
function play(track: Track, at: number, seconds = 180, extra: Partial<ListeningEvent> = {}): ListeningEvent {
  const key = 'local:' + track.id
  return {
    id: key + '/' + at, revision: 1, generation, trackKey: key, startedAt: at, finished: true,
    durationSec: 180, elapsedSec: seconds, coveredSec: seconds, startReason: 'queue', endReason: seconds >= 180 ? 'end' : 'next',
    playbackRate: 1, track: { trackKey: key, title: track.title, source: 'local', sourceId: String(track.id),
      dbId: track.id, artists: [track.artistName!], album: null, durationSec: 180,
      coverPath: null, externalUrl: null, traits: { genre: track.genre } },
    ...extra,
  }
}
const first = song(1, 'First', 'rock')
const ambient = song(2, 'Second', 'ambient')

describe('Listening memory in My flow', () => {
  beforeEach(async () => {
    vi.useFakeTimers()
    vi.setSystemTime(now)
    generation++
    learnFlowListening([], await prepareFlowPlaylists([]), generation)
  })
  afterEach(() => { vi.useRealTimers() })

  it('rebuilds seed preferences from listening history once and drops them on a history reset', async () => {
    const event = play(first, now - 20 * minute)
    event.trackKey = event.track.trackKey = 'soundcloud:579'
    event.track.source = 'soundcloud'
    event.track.sourceId = '579'
    event.track.provenance = { origin: 'home', recommendationId: 'flow:579:known', seedIds: ['soundcloud:23'] }
    learnFlowListening([event])
    const bonus = getFlowTaste().seedMemory(['soundcloud:23'])
    expect(bonus).toBeGreaterThan(0)
    learnFlowListening([event], await prepareFlowPlaylists([]), generation)
    expect(getFlowTaste().seedMemory(['soundcloud:23'])).toBeCloseTo(bonus)
    resetFlowListening()
    expect(getFlowTaste().seedMemory(['soundcloud:23'])).toBe(0)
    learnFlowListening([event])
    expect(getFlowTaste().seedMemory(['soundcloud:23'])).toBe(0)
  })

  it('keeps a like made just before playback but softens it even if the skip finishes before the like is saved', () => {
    const at = now - 6 * minute
    const event = play(first, at, .524, { endReason: 'select' })
    learnFlowListening([event])
    expect(listeningSignal(event)).toBe(0)
    try {
      updateFlowLike(first.id, true, first, new Set([first.id]), at - 11)
      const taste = getFlowTaste()
      expect(taste.liked.has(event.trackKey)).toBe(true)
      expect(taste.seedStrength(first)).toBeCloseTo(.4)
      expect(taste.channelVote(event.trackKey)).toBeCloseTo(.4)
      expect(new Map(taste.acousticVotes()).get(event.trackKey)).toBeCloseTo(.4)
      expect(taste.supportedArtist('first')).toBe(false)
      expect(taste.score(ambient)).toBeLessThan(taste.score(first))
      learnFlowListening([event, play(first, now - 4 * minute, 120)])
      expect(getFlowTaste().seedStrength(first)).toBe(1)
      expect(getFlowTaste().supportedArtist('first')).toBe(true)
    } finally { updateFlowLike(first.id, false, first, new Set()) }
  })

  it('pairs a late like with a short play interrupted by a long pause', () => {
    const at = now - 3 * minute
    try {
      updateFlowLike(first.id, true, first, new Set([first.id]), at + 71_000)
      learnFlowListening([play(first, at, 14, { endedAt: at + 73_000 })])
      expect(getFlowTaste().seedStrength(first)).toBeCloseTo(.4 + 14 / 180 - .05)
      expect(getFlowTaste().liked.has('local:1')).toBe(true)
    } finally { updateFlowLike(first.id, false, first, new Set()) }
  })

  it('scales a discovery like with coverage without applying the same skip twice', () => {
    const at = now - 3 * minute
    const event = play(first, at, 63)
    event.track.provenance = { origin: 'home', recommendationId: 'flow:track:discovery' }
    try {
      updateFlowLike(first.id, true, first, new Set([first.id]), at + 2_000)
      learnFlowListening([event])
      expect(getFlowTaste().seedStrength(first)).toBeCloseTo(.7)
      expect(getFlowTaste().timeScore(first)).toBe(0)
      expect(getFlowTaste().discoveryInterval).toBe(5)
      learnFlowListening([{ ...event, revision: 2, coveredSec: 117, elapsedSec: 117 }])
      expect(getFlowTaste().seedStrength(first)).toBe(1)
    } finally { updateFlowLike(first.id, false, first, new Set()) }
  })

  it('uses the saved action time after restart and ignores interrupted playback and old generations', () => {
    const at = now - 3 * minute
    const skipped = play(first, at, 4)
    const { track, trackKey } = skipped
    const context: RecommendationContext = {
      generation, sessions: [skipped], likedTrackKeys: [trackKey], manuallySavedTrackKeys: [],
      impressions: [], features: [], storedState: null,
      seedTracks: [{ track, at: now, weight: 1, evidence: 'like', confidence: 1 }],
      explicitActions: [
        { id: 'a', at: at + 100, generation, trackKey, track, action: 'like', intent: 'manual' },
        { id: 'b', at: now, generation: generation - 1, trackKey, track, action: 'like', intent: 'manual' },
      ],
    }
    expect(savedLikeTimes(context).get(trackKey)).toBe(at + 100)
    expect(contextLikeAdjustments(context, now).get(trackKey)?.weight).toBeCloseTo(.4)
    for (const endReason of ['remove', 'error', 'stop', 'exit', 'previous'] as const) {
      expect(contextLikeAdjustments({ ...context, sessions: [{ ...skipped, endReason }] }, now).size).toBe(0)
    }
    expect(contextLikeAdjustments({ ...context, sessions: [{ ...skipped, generation: generation - 1 }] }, now).size).toBe(0)
    expect(contextLikeAdjustments({ ...context, sessions: [{ ...skipped, finished: false }] }, now).size).toBe(0)
  })

  it('does not turn a later skip of an old favourite into a discovery like or stack repeated penalties', () => {
    const event = play(first, now - minute, 3)
    event.track.provenance = { origin: 'home', recommendationId: 'flow:track:discovery' }
    try {
      updateFlowLike(first.id, true, first, new Set([first.id]), now - 3 * DAY)
      learnFlowListening([event])
      const weight = getFlowTaste().seedStrength(first)
      expect(weight).toBeGreaterThan(.8)
      expect(weight).toBeLessThan(1)
      expect(getFlowTaste().discoveryInterval).toBe(7)
      learnFlowListening([play(first, now - 4 * minute, 3), event])
      expect(getFlowTaste().seedStrength(first)).toBe(weight)
      vi.setSystemTime(now + 8 * DAY)
      learnFlowListening([play(ambient, Date.now() - minute, 5)])
      expect(getFlowTaste().seedStrength(first)).toBe(1)
    } finally { updateFlowLike(first.id, false, first, new Set()) }
  })

  it('adapts related uploads within the session, then retires the shared seed signal', () => {
    const seed = ['soundcloud:123']
    const full = play(first, now - 7 * minute)
    const skip = play(ambient, now - minute, 4)
    for (const event of [full, skip]) event.track.provenance = { origin: 'home', seedIds: seed }
    learnFlowListening([full])
    expect(getFlowTaste().branchScore(seed)).toBeGreaterThan(0)
    expect(getFlowTaste().branchScore(['soundcloud:999'])).toBe(0)
    learnFlowListening([skip])
    expect(getFlowTaste().branchScore(seed)).toBeLessThan(0)
    vi.advanceTimersByTime(26 * minute)
    expect(getFlowTaste().branchScore(seed)).toBe(0)
    expect(getFlowTaste().isBlocked(ambient)).toBe(false)
  })

  it.each([[180, 4], [4, 8], [.5, 6]])('adapts discovery cadence to %s seconds heard', (time, interval) => {
    const events = [first, ambient].map((song, i) => play(song, now - (i + 1) * 4 * minute, time))
    for (const event of events) event.track.provenance = { origin: 'home', recommendationId: 'flow:' + event.id + ':discovery' }
    learnFlowListening(events)
    expect(getFlowTaste().discoveryInterval).toBe(interval)
  })

  it('recovers first encounters from older flow events without learning from search or familiar artists', () => {
    const known = play(first, now - 7 * minute)
    const again = play(song(7, 'First'), now - 5 * minute, 3)
    const fresh = play(ambient, now - 3 * minute, 4)
    const another = play(song(8, 'Second'), now - minute, 3)
    for (const event of [again, fresh, another]) {
      event.track.provenance = { origin: 'home', recommendationId: 'flow:' + event.id }
    }
    learnFlowListening([again, known, play(song(9), now - 2 * minute, 4)])
    expect(getFlowTaste().discoveryInterval).toBe(6)
    learnFlowListening([fresh, another])
    expect(getFlowTaste().discoveryInterval).toBe(7)
    expect(getFlowTaste().supportedArtist('second')).toBe(false)
    expect(getFlowTaste().supportedArtist('first')).toBe(true)
    vi.setSystemTime(now + 8 * DAY)
    learnFlowListening([play(song(10), Date.now() - minute, 3)])
    expect(getFlowTaste().discoveryInterval).toBe(6)
  })

  it('gives an explicit dislike more weight than a skip, persists it and handles undo', () => {
    let stored = ''
    vi.stubGlobal('localStorage', { setItem: (_key: string, value: string) => { stored = value } })
    const track = song(21)
    track.provenance = { origin: 'home', recommendationId: 'flow:21:discovery' }
    const skip = play(track, now - minute, 4)
    skip.track.provenance = track.provenance
    try {
      learnFlowListening([skip])
      expect(getFlowTaste().discoveryInterval).toBe(7)
      const key = dislikeFlowTrack(track)
      expect(getFlowTaste().discoveryInterval).toBe(9)
      expect(artistHistory([], now, JSON.parse(stored).dislikes, [], []).discoveryInterval).toBe(9)
      expect(getFlowTaste().isBlocked(track)).toBe(true)
      restoreFlowTrack(key)
      expect(getFlowTaste().discoveryInterval).toBe(7)
      expect(getFlowTaste().isBlocked(track)).toBe(false)
      track.provenance.recommendationId = 'flow:21:known'
      dislikeFlowTrack(track)
      expect(getFlowTaste().discoveryInterval).toBe(7)
    } finally {
      restoreFlowTrack('local:21')
      vi.unstubAllGlobals()
    }
  })

  it('lets the last few listens change direction and fades the session on idle', () => {
    const rock = song(10, 'New', 'rock'), calm = song(11, 'Other', 'ambient')
    learnFlowListening([play(first, now - 11 * minute)])
    expect(getFlowTaste().contextScore(rock)).toBeGreaterThan(getFlowTaste().contextScore(calm))
    learnFlowListening([play(ambient, now - 4 * minute), play(song(3, 'Third', 'ambient'), now - 7 * minute)])
    const taste = getFlowTaste()
    expect(taste.contextScore(calm)).toBeGreaterThan(taste.contextScore(rock))
    expect(flowBase([], [rock, calm], new Set(), taste)[0]).toBe(calm)
    const active = taste.contextScore(calm)
    vi.advanceTimersByTime(30 * minute)
    expect(taste.contextScore(calm)).toBeLessThan(active)
    vi.advanceTimersByTime(8 * DAY)
    expect(taste.contextScore(calm)).toBe(0)
  })

  it('does not count wheel taps, failures or seek-only events as taste evidence', () => {
    expect(listeningSignal(play(first, now, .8))).toBe(0)
    expect(listeningSignal(play(first, now, 3, { endReason: 'error' }))).toBe(0)
    expect(listeningSignal(play(first, now, 7, { coveredSec: 7, endReason: 'end' }))).toBe(0)
    expect(listeningSignal(play(first, now, 30, { finished: false }))).toBe(0)
    expect(listeningSignal(play(first, now, 139))).toBeGreaterThan(0)
  })

  it('carries a session from a local song into SoundCloud choices without reusing the artist', () => {
    const candidate = (id: string, genre: string): FlowCandidate => ({
      track: { id, title: 'Title ' + id, artist: 'Band ' + id, genre, durationMs: 180000,
        streamable: true, hasHls: true, hasProgressive: false, artworkUrl: null, artistAvatarUrl: null, permalinkUrl: null },
      seeds: [], origins: [], affinity: 1, group: 'sc:' + id,
    })
    const page = [candidate('201', 'rock'), candidate('202', 'ambient')]
    learnFlowListening([play(ambient, now - 4 * minute)])
    const ranked = blendFlow([], [], page, new Set(), 0, 0, getFlowTaste())
    expect(ranked[0].externalId).toBe('202')
    learnFlowListening([play(ambient, now - minute, 5)])
    expect(getFlowTaste().channelVote('local:2')).toBeLessThan(0)
    expect(getFlowTaste().isBlocked(ambient)).toBe(false)
  })

  it('keeps a successful day in memory through a burst of unrelated skips', () => {
    const skipped = Array.from({ length: 320 }, (_, i) => play(song(i + 10), now - (i + 1) * 5000, 3))
    learnFlowListening([play(first, now - DAY), ...skipped])
    expect(getFlowTaste().seedStrength(first)).toBeGreaterThan(0)
  })

  it('learns less about an entire genre during rapid scrolling while retaining the track signal', () => {
    const probe = song(25, 'Unrelated', 'rock')
    const skips = [first, song(3, 'Other', 'rock'), song(4, 'Last', 'rock')]
    const withGap = (gap: number) => skips.map((track, i) => play(track, now - 5000 - i * gap, 4))
    learnFlowListening(withGap(6000))
    const quick = getFlowTaste().contextScore(probe)
    const vote = getFlowTaste().channelVote('local:1')
    expect(quick).toBeLessThan(0)
    expect(vote).toBeLessThan(0)
    generation++
    learnFlowListening(withGap(minute), undefined, generation)
    expect(getFlowTaste().contextScore(probe)).toBeLessThan(quick)
    expect(getFlowTaste().channelVote('local:1')).toBeCloseTo(vote)
  })

  it('keeps one skip temporary even after several clicks in the same evening', () => {
    const recent = [play(first, now - 3 * minute, 5), play(first, now - minute, 4)]
    learnFlowListening(recent)
    expect(getFlowTaste().contextScore(song(21, 'New', 'rock'))).toBeLessThan(0)
    expect(getFlowTaste().seedStrength(first)).toBe(0)
    const success = play(first, now - DAY)
    learnFlowListening([success])
    expect(getFlowTaste().seedStrength(first)).toBeGreaterThan(0)
    learnFlowListening([play(first, now - 15 * minute)])
    expect(getFlowTaste().seedStrength(first)).toBeGreaterThan(.3)
  })

  it('learns repeated skip days, forgives returns, and treats reuploads as one cooldown', () => {
    const skips = [play(first, now - 2 * DAY, 5), play(first, now - DAY, 4), play(first, now - DAY - minute, 3)]
    const group = () => 'same'
    expect(skipStreaks(skips, group, now).get('same')?.days).toBe(2)
    expect(skipStreaks(skips.slice(1), group, now).get('same')?.days).toBe(1)
    expect(skipStreaks([...skips, play(ambient, now - minute)], group, now).get('same')?.days).toBe(0)
    learnFlowListening(skips)
    expect(getFlowTaste().seedStrength(first)).toBeLessThan(0)
    expect(getFlowTaste().isBlocked(first)).toBe(false)
    learnFlowListening([play(first, now - 6 * minute, 180, { startReason: 'manual' })])
    expect(getFlowTaste().seedStrength(first)).toBeGreaterThan(.3)
  })

  it('deduplicates history snapshots and replaces a revised listen instead of stacking votes', () => {
    const history = new Map<string, FlowListen>()
    const e = play(first, now - 12 * minute, 5)
    expect(collectListen(history, e, now)).toBe(true)
    expect(collectListen(history, e, now)).toBe(false)
    collectListen(history, { ...e, revision: 2, coveredSec: 178, elapsedSec: 178 }, now)
    expect(collectListen(history, e, now)).toBe(false)
    expect(history.size).toBe(1)
    expect(summarizeListens([...history.values()], now).votes[0].value).toBeGreaterThan(0)
    learnFlowListening([e])
    const taste = getFlowTaste()
    learnFlowListening([e])
    expect(getFlowTaste()).toBe(taste)
  })

  it('promotes playlist neighbours, including alternate uploads, and updates after removal', async () => {
    const groups: RecommendationContext['flowPlaylists'] = [[
      ['local:1', 'First', first.title], ['soundcloud:999', 'Uploader', 'Second — Title 2'],
    ]]
    learnFlowListening([play(first, now - 4 * minute)], await prepareFlowPlaylists(groups))
    const taste = getFlowTaste()
    const other = song(50, 'Second')
    expect(taste.contextScore(ambient)).toBeGreaterThan(taste.contextScore(other))
    expect(taste.contextScore(other)).toBeGreaterThan(0)
    expect(flowBase([], [song(6), ambient], new Set(), taste)[0]).toBe(ambient)
    learnFlowListening([], await prepareFlowPlaylists(structuredClone(groups)))
    expect(getFlowTaste()).toBe(taste)
    learnFlowListening([], await prepareFlowPlaylists([]))
    expect(getFlowTaste().contextScore(ambient)).toBe(0)
  })

  it('links artists on separate days, without learning a loop from one playlist', () => {
    function pair(day: number, playlistId?: number) {
      return [
        play(first, now - day * DAY - 8 * minute, 180, { playlistId }),
        play(ambient, now - day * DAY - 4 * minute, 180, { playlistId }),
      ]
    }
    const related = song(55, 'Second')
    learnFlowListening([...pair(10), ...pair(9, 7), play(first, now - 4 * minute)])
    expect(getFlowTaste().contextScore(related)).toBe(0)
    learnFlowListening(pair(8))
    expect(getFlowTaste().contextScore(related)).toBeGreaterThan(.3)
    resetFlowListening()
    expect(getFlowTaste().contextScore(related)).toBe(0)
    learnFlowListening([...pair(8), ...pair(10), play(first, now - 4 * minute)])
    expect(getFlowTaste().contextScore(related)).toBe(0)
    expect(getFlowTaste().channelVote(flowVote(first).key)).toBe(0)
  })
})
