import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { api } from '../../api/client'
import { lyricSliceAt, lyricSourceKey, lyricsService } from './lyricsService'
import { lyricTimingAt } from './timingResolver'
import { projectSourceEnds } from './analysis/matchWords'
import type { LyricsOverride } from '../../types/models'
import { VOCAL_ALGORITHM_VERSION, VOCAL_MODEL_REVISION, type VocalTimingEvidence } from './analysis/vocalContract'

vi.mock('../../api/client', () => ({ api: { getLyricsOverride: vi.fn(), getTrackLyrics: vi.fn(), fetchOnlineLyrics: vi.fn(), setTrackLyrics: vi.fn() } }))
const track = (id: string) => ({ sourceId: id, source: 'local' as const, title: id, artists: [], dbId: 1, durationSec: 40 })
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r }); return { promise, resolve } }
const pin = (text: string): LyricsOverride => ({ provider: 'manual', sourceArtist: null, sourceTitle: null, lrc: `[00:01.00]${text}`, offsetMs: 0, updatedAt: 1 })
const flush = async () => { for (let i = 0; i < 15; i++) await Promise.resolve() }

describe('shared lyrics selection', () => {
  it('combines vocal and cached ASR results, ignores unchanged publications and rejects stale source generations', () => {
    vi.mocked(api.getLyricsOverride).mockReturnValue(new Promise(() => {}))
    lyricsService.ensure(track('vocal'), false); lyricsService.setPosition(0)
    const result = { kind: 'synced' as const, lines: [
      { timeSec: 1, text: 'Stay here' }, { timeSec: 7, text: 'Next line' },
    ] }
    lyricsService.setActiveCandidate('vocal', result, 20, lyricSourceKey(result, 'manual'))
    const current = lyricsService.getCurrent()!
    const vocal: VocalTimingEvidence = { offsetMs: 0, analysis: {
      fingerprint: 'test', durationSec: 20, hopSec: .02, modelRevision: VOCAL_MODEL_REVISION,
      algorithmVersion: VOCAL_ALGORITHM_VERSION, chunks: [{ startSec: 0, endSec: 20,
        voice: Array.from({ length: 1000 }, (_, index) => index * .02 < 3 ? 240 : 10),
        energy: Array(1000).fill(180), flux: Array(1000).fill(20) }],
    } }
    expect(lyricsService.publishVocalAnalysis('vocal', current.lyricKey, current.generation, vocal)).toBe(true)
    expect(lyricsService.getCurrent()!.timing.lines[0]).toMatchObject({ endSource: 'vocal' })
    expect(lyricsService.getCurrent()!.timing.lines[0].endTimeSec).toBeCloseTo(3, 1)
    const analysis = { bpm: null, matchedEnds: [{ lineIndex: 1, endTimeSec: 9, confidence: .95 }] }
    lyricsService.publishAnalysis('vocal', current.lyricKey, current.generation, analysis)
    expect(lyricsService.getCurrent()!.timing.lines.map(line => line.endSource)).toEqual(['vocal', 'recognized'])
    const listener = vi.fn(), stop = lyricsService.subscribe(listener)
    for (let tick = 0; tick < 20; tick++) {
      lyricsService.publishVocalAnalysis('vocal', current.lyricKey, current.generation, vocal)
      lyricsService.publishAnalysis('vocal', current.lyricKey, current.generation, analysis)
    }
    expect(listener).not.toHaveBeenCalled(); stop()
    lyricsService.publishVocalAnalysis('vocal', current.lyricKey, current.generation, null)
    expect(lyricsService.getCurrent()!.timing.lines.map(line => line.endSource)).toEqual(['text', 'recognized'])
    lyricsService.setActiveCandidate('vocal', result, 20, current.sourceLyricKey, 500)
    expect(lyricsService.publishVocalAnalysis('vocal', current.lyricKey, current.generation, vocal)).toBe(false)
  })

  it('does not change a begun phrase when fresh vocal evidence arrives; replay adopts it', () => {
    vi.mocked(api.getLyricsOverride).mockReturnValue(new Promise(() => {}))
    lyricsService.ensure(track('vocal-pass'), false); lyricsService.setPosition(0)
    const result = { kind: 'synced' as const, lines: [{ timeSec: 1, text: 'Stay here' }, { timeSec: 7, text: 'Next' }] }
    lyricsService.setActiveCandidate('vocal-pass', result, 20, lyricSourceKey(result, 'manual'))
    const current = lyricsService.getCurrent()!, previousEnd = current.timing.lines[0].endTimeSec
    lyricsService.setPosition(1.5)
    const vocal: VocalTimingEvidence = { offsetMs: 0, analysis: { fingerprint: 'test', durationSec: 20, hopSec: .02,
      modelRevision: VOCAL_MODEL_REVISION, algorithmVersion: VOCAL_ALGORITHM_VERSION,
      chunks: [{ startSec: 0, endSec: 20, voice: Array.from({ length: 1000 }, (_, index) => index * .02 < 3 ? 240 : 10),
        energy: Array(1000).fill(180), flux: Array(1000).fill(20) }] } }
    lyricsService.publishVocalAnalysis(current.trackId, current.lyricKey, current.generation, vocal)
    expect(lyricsService.getCurrent()!.timing.lines[0].endTimeSec).toBe(previousEnd)
    lyricsService.setPosition(0)
    expect(lyricsService.getCurrent()!.timing.lines[0].endSource).toBe('vocal')
  })
  it('does not resolve or notify again for an unchanged analysis payload', async () => {
    vi.mocked(api.getLyricsOverride).mockResolvedValue(pin('one two'))
    lyricsService.setPosition(0)
    lyricsService.ensure(track('word-clock'), false)
    await flush()
    const current = lyricsService.getCurrent()!
    const listener = vi.fn()
    const stop = lyricsService.subscribe(listener)
    const analysis = { bpm: null, matchedEnds: [], matchedWords: [{ lineIndex: 0, confidence: 1, words: [
      { text: 'one', timeSec: 1.2, endTimeSec: 1.8 }, { text: 'two', timeSec: 2.1, endTimeSec: 2.5 },
    ] }] }
    expect(lyricsService.publishAnalysis(current.trackId, current.lyricKey, current.generation, analysis)).toBe(true)
    const timing = lyricsService.getCurrent()!.timing
    expect(timing.segments.find(segment => segment.kind === 'line')?.wordTimings?.[1]?.timeSec).toBe(2.1)
    for (let tick = 0; tick < 50; tick += 1) {
      expect(lyricsService.publishAnalysis(current.trackId, current.lyricKey, current.generation, analysis)).toBe(true)
    }
    stop()
    expect(lyricsService.getCurrent()!.timing).toBe(timing)
    expect(listener).toHaveBeenCalledTimes(1)
  })
  it('retimes the active lyrics without clearing the screen or fetching providers again', async () => {
    vi.mocked(api.getLyricsOverride).mockResolvedValue(pin('Same source'))
    lyricsService.ensure(track('offset'), false)
    await flush()
    const active = lyricsService.getCurrent()!
    const observed: (string | null)[] = []
    const stop = lyricsService.subscribe(() => observed.push(lyricsService.getCurrent()?.trackId ?? null))
    lyricsService.setActiveCandidate('offset', active.sourceResult, 40, active.sourceLyricKey, 500, active.provider)
    stop()
    expect(observed).toEqual(['offset'])
    expect(lyricsService.isLoading('offset')).toBe(false)
    expect(lyricsService.getCurrent()?.result?.kind === 'synced' && lyricsService.getCurrent()?.timing.lines[0].timeSec).toBe(1.5)
    expect(api.getLyricsOverride).toHaveBeenCalledTimes(1)
    expect(api.fetchOnlineLyrics).not.toHaveBeenCalled()
  })
  beforeEach(() => { vi.resetAllMocks(); lyricsService.invalidate() })
  it.each(['Silver rivers cross the golden mountains', 'Серебряные реки пересекают золотые горы'])(
    'bounds the full %s source key while distinguishing late canonical details', text => {
      const result = { kind: 'synced' as const, lines: Array.from({ length: 12 }, (_, i) => ({
        timeSec: i * 8, text: `${text} ${i}`,
      })) }
      const source = JSON.stringify(['embedded', result])
      expect(Buffer.byteLength(source)).toBeGreaterThan(512)
      const key = lyricSourceKey(result, 'embedded')
      expect(Buffer.byteLength(key)).toBeLessThan(512)
      expect(key).toBe(`v2:sha256:${createHash('sha256').update(source, 'utf8').digest('hex')}`)
      expect(lyricSourceKey(structuredClone(result), 'embedded')).toBe(key)
      expect(lyricSourceKey(result, 'manual')).not.toBe(key)
      const changedText = structuredClone(result); changedText.lines[11].text += '!'
      expect(lyricSourceKey(changedText, 'embedded')).not.toBe(key)
      const changedStart = structuredClone(result); changedStart.lines[11].timeSec += 0.25
      expect(lyricSourceKey(changedStart, 'embedded')).not.toBe(key)
      const changedWords = { ...result, lines: result.lines.map((line, i) => i === 11
        ? { ...line, words: [{ text: 'last', timeSec: 88.1, endTimeSec: 88.5 }] } : line) }
      expect(lyricSourceKey(changedWords, 'embedded')).not.toBe(key)
      const changedWordTime = { ...changedWords, lines: changedWords.lines.map((line, i) => i === 11
        ? { ...line, words: [{ text: 'last', timeSec: 88.1, endTimeSec: 88.6 }] } : line) }
      expect(lyricSourceKey(changedWordTime, 'embedded')).not.toBe(lyricSourceKey(changedWords, 'embedded'))
      const changedEnd = { ...result, lines: result.lines.map((line, i) => i === 11
        ? { ...line, endTimeSec: 90, endSource: 'manual' as const } : line) }
      expect(lyricSourceKey(changedEnd, 'embedded')).not.toBe(key)
      const changedEndTime = { ...changedEnd, lines: changedEnd.lines.map((line, i) => i === 11
        ? { ...line, endTimeSec: 91 } : line) }
      expect(lyricSourceKey(changedEndTime, 'embedded')).not.toBe(lyricSourceKey(changedEnd, 'embedded'))
      const changedProvenance = { ...changedEnd, lines: changedEnd.lines.map((line, i) => i === 11
        ? { ...line, endSource: 'source' as const } : line) }
      expect(lyricSourceKey(changedProvenance, 'embedded')).not.toBe(lyricSourceKey(changedEnd, 'embedded'))
    })
  it('keeps previously persisted short source keys and excludes user offset', () => {
    const result = { kind: 'synced' as const, lines: [{ timeSec: 17, text: 'chosen words' }] }
    const key = JSON.stringify(['manual', result])
    expect(lyricSourceKey(result, 'manual')).toBe(key)
    vi.mocked(api.getLyricsOverride).mockReturnValue(new Promise(() => {}))
    lyricsService.ensure(track('A'), false)
    lyricsService.setActiveCandidate('A', result, 40, key, -5000)
    const first = lyricsService.getCurrent()!
    lyricsService.setActiveCandidate('A', result, 40, lyricSourceKey(result, 'manual'), -4000)
    expect(lyricsService.getCurrent()?.sourceLyricKey).toBe(first.sourceLyricKey)
    expect(lyricsService.getCurrent()?.lyricKey).not.toBe(first.lyricKey)
  })
  it('rejects an old track fetch after B has resolved', async () => {
    const old = deferred<LyricsOverride>()
    vi.mocked(api.getLyricsOverride).mockReturnValueOnce(old.promise).mockResolvedValueOnce(pin('B'))
    lyricsService.ensure(track('A'), false); lyricsService.ensure(track('B'), false)
    await flush(); old.resolve(pin('A')); await flush()
    expect(lyricsService.getCurrent()?.trackId).toBe('B')
  })
  it('rejects a same-track response invalidated by a new fetch', async () => {
    const old = deferred<LyricsOverride>()
    vi.mocked(api.getLyricsOverride).mockReturnValueOnce(old.promise).mockResolvedValueOnce(pin('new'))
    lyricsService.ensure(track('A'), false); lyricsService.invalidate('A'); lyricsService.ensure(track('A'), false)
    await flush(); old.resolve(pin('old')); await flush()
    expect(lyricSliceAt(lyricsService.getCurrent()!.result, 1).text).toBe('new')
  })
  it('reports the shared request as pending until a late plain result arrives', async () => {
    const pending = deferred<{ plain: string | null; syncedLrc: string | null; copyright: string | null } | null>()
    vi.mocked(api.getLyricsOverride).mockResolvedValueOnce(null)
    vi.mocked(api.getTrackLyrics).mockResolvedValueOnce(null)
    vi.mocked(api.fetchOnlineLyrics).mockReturnValueOnce(pending.promise)

    lyricsService.ensure(track('A'), false)
    expect(lyricsService.isLoading?.('A')).toBe(true)

    pending.resolve({ plain: 'Fetched lyrics', syncedLrc: null, copyright: null })
    await flush()

    expect(lyricsService.isLoading?.('A')).toBe(false)
    expect(lyricsService.getCurrent()?.result).toEqual({ kind: 'plain', text: 'Fetched lyrics' })
  })
  it('does not let a late provider result replace an explicit candidate selection', async () => {
    const pending = deferred<{ plain: string | null; syncedLrc: string | null; copyright: string | null } | null>()
    vi.mocked(api.getLyricsOverride).mockResolvedValueOnce(null)
    vi.mocked(api.getTrackLyrics).mockResolvedValueOnce(null)
    vi.mocked(api.fetchOnlineLyrics).mockReturnValueOnce(pending.promise)
    const selected = { kind: 'plain' as const, text: 'Manually selected lyrics' }

    lyricsService.ensure(track('A'), false)
    expect(lyricsService.isLoading?.('A')).toBe(true)
    lyricsService.setActiveCandidate('A', selected, 40, lyricSourceKey(selected, 'manual'), 0, 'manual')

    pending.resolve({ plain: 'Late automatic lyrics', syncedLrc: null, copyright: null })
    await flush()

    expect(lyricsService.isLoading?.('A')).toBe(false)
    expect(lyricsService.getCurrent()?.result).toEqual(selected)
  })
  it('does not lead the actual start and releases the final phrase', () => {
    const result = { kind: 'synced' as const, lines: [{ timeSec: 10, endTimeSec: 12, text: 'one' }] }
    expect(lyricSliceAt(result, 9.8).text).toBeNull()
    expect(lyricSliceAt(result, 10).text).toBe('one')
    expect(lyricSliceAt(result, 12).text).toBeNull()
  })
  it('keeps every simultaneous phrase', () => {
    expect(lyricSliceAt({ kind: 'synced', lines: [{ timeSec: 1, text: 'one' }, { timeSec: 1, text: 'two' }] }, 1).text).toBe('one\ntwo')
  })
  it('an explicit selection invalidates a pending fetch and old analysis tokens', async () => {
    const pending = deferred<LyricsOverride>()
    vi.mocked(api.getLyricsOverride).mockReturnValue(pending.promise)
    lyricsService.ensure(track('A'), false)
    const result = { kind: 'synced' as const, lines: [{ timeSec: 17, text: 'chosen words' }] }
    lyricsService.setActiveCandidate('A', result, 40, lyricSourceKey(result, 'one'))
    const first = lyricsService.getCurrent()!
    lyricsService.setActiveCandidate('A', result, 40, lyricSourceKey(result, 'two'))
    expect(lyricsService.publishAnalysis('A', first.lyricKey, first.generation, { bpm: null, matchedEnds: [{ lineIndex: 0, endTimeSec: 38, confidence: 1 }] })).toBe(false)
    pending.resolve(pin('old')); await flush()
    expect(lyricsService.getCurrent()?.sourceLyricKey).toBe(lyricSourceKey(result, 'two'))
    const old = lyricsService.getCurrent()!
    lyricsService.invalidate('A'); lyricsService.ensure(track('A'), false)
    lyricsService.setActiveCandidate('A', result, 40, old.sourceLyricKey)
    expect(lyricsService.publishAnalysis('A', old.lyricKey, old.generation, { bpm: null, matchedEnds: [] })).toBe(false)
  })
  it('uses current offset once on accepted source ends, and keeps overlay and Discord identical', () => {
    vi.mocked(api.getLyricsOverride).mockReturnValue(new Promise(() => {}))
    lyricsService.ensure(track('A'), false); lyricsService.setPosition(0)
    const result = { kind: 'synced' as const, lines: [{ timeSec: 17, text: 'chosen words' }] }
    const accepted = [{ lineIndex: 0, sourceEndSec: 19, matchedMediaEndSec: 14, offsetAtMatchMs: -5000, confidence: 1 }]
    const key = lyricSourceKey(result, 'manual')
    for (const [offsetMs, start, end] of [[-5000, 12, 14], [-4000, 13, 15], [2000, 19, 21], [22000, 39, 40]]) {
      lyricsService.setActiveCandidate('A', result, 40, key, offsetMs)
      const active = lyricsService.getCurrent()!
      expect(lyricsService.publishAnalysis('A', active.lyricKey, active.generation, { bpm: null,
        matchedEnds: projectSourceEnds(accepted, offsetMs, 40) })).toBe(true)
      const timing = lyricsService.getCurrent()!.timing
      expect(timing.segments.find(segment => segment.kind === 'line')).toMatchObject({ timeSec: start, endTimeSec: end })
      for (const position of [start - .1, start, end - .1, end, end + 1]) {
        const segment = timing.segments[lyricTimingAt(timing, position).segmentIndex]
        expect(lyricSliceAt(timing, position).text).toBe(segment?.kind === 'line' ? 'chosen words' : null)
      }
      expect(lyricSliceAt(timing, end).text).toBeNull()
    }
  })
  it('preserves active editor ends/words and never borrows an inactive document', async () => {
    const saved: LyricsOverride = { ...pin('one'), offsetMs: 2000,
      editorDocument: { mode: 'synced', lines: [{ text: 'one', startMs: 1000, endMs: 4000,
        words: [{ text: 'one', startMs: 1000, endMs: 3500 }] }] } }
    vi.mocked(api.getLyricsOverride).mockResolvedValue(saved)
    lyricsService.setPosition(0); lyricsService.ensure(track('A'), false); await flush()
    expect(lyricsService.getCurrent()?.timing.lines[0]).toMatchObject({ timeSec: 3, endTimeSec: 6, endSource: 'manual', words: [{ timeSec: 3, endTimeSec: 5.5 }] })
    expect(lyricsService.getCurrent()?.sourceResult).toMatchObject({ lines: [{ timeSec: 1, endTimeSec: 4 }] })
    lyricsService.invalidate()
    vi.mocked(api.getLyricsOverride).mockResolvedValue({ ...saved, provider: 'other', lrc: '[00:10.00]different',
      editedVersion: { provider: 'manual', sourceArtist: null, sourceTitle: null, lrc: saved.lrc, offsetMs: 0, updatedAt: 1 } })
    lyricsService.ensure(track('A'), false); await flush()
    expect(lyricsService.getCurrent()?.timing.lines[0]).toMatchObject({ timeSec: 12, text: 'different', endSource: 'text' })
  })
  it('keeps begun manual timing latched when duration expands, hard-clamps shortening, and retains source ends', () => {
    vi.mocked(api.getLyricsOverride).mockReturnValue(new Promise(() => {}))
    lyricsService.ensure(track('A'), false); lyricsService.setPosition(0)
    const result = { kind: 'synced' as const, lines: [{ timeSec: 7, text: 'authored phrase', endTimeSec: 17, endSource: 'manual' as const }] }
    lyricsService.setActiveCandidate('A', result, 40, lyricSourceKey(result, 'manual'), -2000)
    const initial = lyricsService.getCurrent()!
    lyricsService.setPosition(10)
    lyricsService.setMediaDuration('A', 60)
    expect(lyricTimingAt(lyricsService.getCurrent()!.timing, 10).progress).toBe(.5)
    lyricsService.setMediaDuration('A', 12)
    const clipped = lyricsService.getCurrent()!
    expect(clipped.generation).toBe(initial.generation)
    expect(clipped.timing.lines[0]).toMatchObject({ timeSec: 5, endTimeSec: 12, endSource: 'manual' })
    expect(clipped.sourceResult).toMatchObject({ lines: [{ timeSec: 7, endTimeSec: 17, endSource: 'manual' }] })
    expect(lyricSliceAt(clipped.timing, 12).text).toBeNull()
    lyricsService.setMediaDuration('A', 40)
    expect(lyricsService.getCurrent()!.timing.lines[0].endTimeSec).toBe(12)
    lyricsService.setPosition(4)
    expect(lyricsService.getCurrent()!.timing.lines[0].endTimeSec).toBe(15)
    lyricsService.setMediaDuration('B', 1)
    expect(lyricsService.getCurrent()?.durationSec).toBe(40)
  })
  it('uses media duration learned during a pending fetch without refetching the provider', async () => {
    const pending = deferred<LyricsOverride>()
    vi.mocked(api.getLyricsOverride).mockReturnValue(pending.promise)
    lyricsService.ensure({ ...track('A'), durationSec: null }, false)
    lyricsService.setMediaDuration('A', 40)
    pending.resolve({ ...pin('final line'), lrc: '[00:39.00]This final line would otherwise extend beyond the track duration' })
    await flush()
    expect(lyricsService.getCurrent()?.durationSec).toBe(40)
    expect(lyricsService.getCurrent()?.timing.lines[0].endTimeSec).toBe(40)
    expect(api.getLyricsOverride).toHaveBeenCalledTimes(1)
  })
  it('uses a cleaned SoundCloud query once, after checking saved lyrics', async () => {
    vi.mocked(api.getLyricsOverride).mockResolvedValue(null)
    vi.mocked(api.getTrackLyrics).mockResolvedValue(null)
    vi.mocked(api.fetchOnlineLyrics).mockResolvedValue(null)
    const stream = { ...track('sc-query'), source: 'soundcloud', title: 'CUPSIZE-я люблю котят (muzada.net).mp3',
      artists: ['muzada.net'], album: 'Album' }
    lyricsService.ensure(stream, false); await flush()
    expect(api.getLyricsOverride).toHaveBeenCalledWith(1)
    expect(api.getTrackLyrics).toHaveBeenCalledWith(1)
    expect(api.fetchOnlineLyrics).toHaveBeenCalledExactlyOnceWith('CUPSIZE', 'я люблю котят', 'Album', 40)
    expect(stream.title).toBe('CUPSIZE-я люблю котят (muzada.net).mp3')
    lyricsService.ensure(stream, false); await flush()
    expect(api.fetchOnlineLyrics).toHaveBeenCalledTimes(1)
  })
  it('keeps local queries and pinned SoundCloud lyrics unchanged', async () => {
    vi.mocked(api.getLyricsOverride).mockResolvedValue(null)
    vi.mocked(api.getTrackLyrics).mockResolvedValue(null)
    vi.mocked(api.fetchOnlineLyrics).mockResolvedValue(null)
    lyricsService.ensure({ ...track('local-query'), title: 'CUPSIZE - песня', artists: ['Uploader'] }, false)
    await flush()
    expect(api.fetchOnlineLyrics).toHaveBeenCalledExactlyOnceWith('Uploader', 'CUPSIZE - песня', null, 40)
    vi.mocked(api.getLyricsOverride).mockResolvedValue(pin('Manual lyrics'))
    lyricsService.ensure({ ...track('sc-pinned'), source: 'soundcloud', title: 'CUPSIZE - песня', artists: ['Uploader'] }, false)
    await flush()
    expect(api.fetchOnlineLyrics).toHaveBeenCalledTimes(1)
    expect(lyricsService.getCurrent()?.provider).toBe('manual')
  })
})
