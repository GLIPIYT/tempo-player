import { normalizeLyricText } from '../lyrics/lrc'
import type { LyricsLine } from '../lyrics/types'

/** Finds a useful point to start a recap track, preferring a repeated lyric hook. */
export function findRecapCue(durationSec: number, lyrics?: readonly LyricsLine[] | null): number {
  if (!Number.isFinite(durationSec) || durationSec <= 0) return 0
  const halfway = durationSec / 2
  const maxStart = durationSec - Math.min(7, durationSec * .17)
  const ordered = (lyrics ?? []).filter(line => Number.isFinite(line.timeSec) && line.timeSec >= 0
    && line.timeSec <= maxStart).sort((a, b) => a.timeSec - b.timeSec)
  const verses = ordered.filter(line => line.text.trim()).map(line => ({
    ...line, key: normalizeLyricText(line.text).normalize('NFKC').replace(/[^\p{L}\p{N} ]/gu, ''),
  }))
  const nearest = (times: number[]) => times.reduce<number | undefined>((best, time) =>
    best === undefined || Math.abs(time - halfway) < Math.abs(best - halfway) ? time : best, undefined)
  const sections = new Map<string, number[]>()
  for (let index = 0; index + 1 < verses.length; index++) {
    const line = verses[index]
    const next = verses[index + 1]
    if (line.key.length < 6 || next.key.length < 6 || next.timeSec - line.timeSec > 11) continue
    const key = `${line.key}\n${next.key}`
    const starts = sections.get(key) ?? []
    starts.push(line.timeSec)
    sections.set(key, starts)
  }
  const repeatedSections = [...sections.values()].filter(starts => starts.at(-1)! - starts[0] >= 12)
  const chorus = nearest(repeatedSections.flat())
  if (chorus !== undefined) return chorus

  const sectionStarts = ordered.flatMap((line, index) => {
    const previous = ordered[index - 1]
    if (!line.text.trim() || !previous) return []
    const silence = line.timeSec - (previous.endTimeSec ?? previous.timeSec)
    const naturalBreak = previous.explicitPause || silence >= (previous.endTimeSec === undefined ? 5 : 1.8)
    return naturalBreak && Math.abs(line.timeSec - halfway) <= durationSec * .28 ? [line.timeSec] : []
  })
  return nearest(sectionStarts) ?? nearest(verses.map(line => line.timeSec)) ?? halfway
}
