import { DAY } from '../recommendations/listeningSignals'
import type { FlowListen } from './flowLearning'

const WEEK = 7 * DAY

/**
 * Learns whether recommendations from a SoundCloud seed branch tend to work.
 * Each distinct recording contributes at most once, regardless of replay count.
 */
export function buildSeedMemory(listens: readonly FlowListen[], now: number) {
  const recordings = new Map<string, { score: number; sources: Set<string> }>()

  for (const item of listens) {
    if (!item.value || item.exposure == null || item.key !== item.row.key || !item.key.startsWith('soundcloud:')) continue
    const age = now - item.at
    if (age < 0 || age > 35 * DAY) continue
    const recording = item.row.group || item.key
    const sources = [...new Set((item.row.seedIds ?? []).filter(source =>
      source.startsWith('soundcloud:') && source !== item.key && source !== recording))]
    if (!sources.length) continue

    const fade = Math.exp(-age / WEEK)
    const raw = item.value > 0 ? Math.min(.22, item.value * .18) : Math.max(-.06, item.value * .08)
    const score = raw * fade
    const previous = recordings.get(recording)
    if (!previous) {
      recordings.set(recording, { score, sources: new Set(sources) })
    } else {
      // Replays never add mass. Keep the strongest evidence for this recording
      // and merge seed labels so a repost cannot multiply its vote.
      if (score > 0) previous.score = Math.max(previous.score, score)
      else if (previous.score < 0) previous.score = Math.min(previous.score, score)
      for (const source of sources) previous.sources.add(source)
    }
  }

  const memory = new Map<string, number>()
  for (const { score, sources } of recordings.values()) {
    const share = score / sources.size
    for (const source of sources) memory.set(source, (memory.get(source) ?? 0) + share)
  }

  return (seeds: readonly string[]) => {
    const unique = [...new Set(seeds.filter(seed => seed.startsWith('soundcloud:')))]
    if (!unique.length) return 0
    const sum = unique.reduce((total, seed) => total + (memory.get(seed) ?? 0), 0) / Math.sqrt(unique.length)
    // Keep this long-term prior useful but quieter than immediate feedback.
    return Math.max(-.22, Math.min(.28, sum / (1 + Math.abs(sum) * 1.5)))
  }
}
