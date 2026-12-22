import { describe, expect, it, vi } from 'vitest'
import { buildFlowTime, timeWeight } from './flowTime'
import { buildFlowTaste, type FlowVote } from './flowTaste'
import { getFlowTaste, learnFlowListening, resetFlowListening } from './flowFeedback'
import type { ListeningEvent } from '../recommendations/types'
import type { Track } from '../../types/models'

const row: FlowVote = { key: 'local:1', title: 'Song', artist: 'Band', genre: 'Jazz', seconds: 180, bpm: 100 }
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime()

describe('Flow time preferences', () => {
  it('is continuous at midnight and hour boundaries', () => {
    expect(timeWeight(1439, 1)).toBeCloseTo(timeWeight(59, 61), 6)
    expect(timeWeight(0, 60)).toBeGreaterThan(timeWeight(0, 180))
    expect(timeWeight(0, 240)).toBe(0)
  })

  it('learns across days and limits repeated contributions within a day', () => {
    const event = { key: row.key, row, at: at(10, 23), value: .4 }
    const once = buildFlowTime([event]).score(row, at(11, 0))
    const spam = buildFlowTime(Array.from({ length: 100 }, () => event)).score(row, at(11, 0))
    const days = buildFlowTime([event, { ...event, at: at(9, 23) }]).score(row, at(11, 0))
    expect(once).toBeGreaterThan(0)
    expect(spam).toBeCloseTo(once)
    expect(days).toBeGreaterThan(once)
    expect(buildFlowTime([event]).score(row, at(11, 12))).toBe(0)
  })

  it('uses skips negatively and returns zero without history', () => {
    expect(buildFlowTime([]).score(row, at(11, 0))).toBe(0)
    expect(buildFlowTime([{ key: row.key, row, at: at(10, 23), value: -.4 }]).score(row, at(11, 0))).toBeLessThan(0)
  })

  it('keeps opposite morning and evening habits from the same day when restoring history', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(at(11, 8))
      const event: ListeningEvent = {
        id: 'one', revision: 1, generation: 30, finished: true, trackKey: row.key,
        startReason: 'queue', endReason: 'end', playbackRate: 1, startedAt: at(10, 8),
        durationSec: 180, elapsedSec: 180, coveredSec: 178,
        track: { trackKey: row.key, source: 'local', sourceId: '1', dbId: 1, title: 'Song',
          artists: ['Band'], durationSec: 180, album: null, coverPath: null, externalUrl: null },
      }
      const other = { id: 2, source: 'local', title: 'Another', artistName: 'Band', durationSec: 160 } as Track
      learnFlowListening([{ ...event, id: 'two', startedAt: at(10, 21), endReason: 'next', elapsedSec: 5, coveredSec: 5 }, event])
      expect(getFlowTaste().timeScore(other)).toBeGreaterThan(0)
      vi.setSystemTime(at(11, 21))
      expect(getFlowTaste().timeScore(other)).toBeLessThan(0)
      resetFlowListening()
      learnFlowListening([event])
      vi.setSystemTime(at(12, 8))
      expect(getFlowTaste().timeScore(other)).toBe(0)
    } finally { vi.useRealTimers() }
  })

  it('refreshes a cached track after the hour changes and preserves exclusions', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(at(11, 0))
      const track = { id: 1, source: 'local', title: 'Song', artistName: 'Band', genre: 'Jazz', durationSec: 180 } as Track
      const events = [{ key: row.key, row, at: at(10, 23), value: .4 }]
      const taste = buildFlowTaste([], [], [], [], events)
      expect(taste.score(track)).toBeGreaterThan(0)
      vi.setSystemTime(at(11, 12))
      expect(taste.score(track)).toBe(0)
      vi.setSystemTime(at(12, 0))
      expect(taste.score(track)).toBeGreaterThan(0)
      expect(buildFlowTaste([], [row], [], [], events).isBlocked(track)).toBe(true)
    } finally { vi.useRealTimers() }
  })
})
