import { voteTraits, type FlowVote } from './flowTaste'

export type FlowTimeEvent = { key: string; row: FlowVote; at: number; value: number; temporary?: boolean }
const LIMIT = 1200
const MAX_AGE = 60 * 86400000
const minute = (at: number) => {
  const d = new Date(at)
  return d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60
}
const day = (at: number) => {
  const d = new Date(at)
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
}
// A circular kernel keeps midnight and hour boundaries continuous.
export function timeWeight(a: number, b: number) {
  const delta = Math.abs(a - b) % 1440
  const distance = Math.min(delta, 1440 - delta)
  return distance >= 240 ? 0 : (1 + Math.cos(Math.PI * distance / 240)) / 2
}
function extractFeatures(row: FlowVote) {
  const t = voteTraits(row)
  return [
    ...t.artists.slice(0, 3).map((v, i) => [`a:${v}`, i ? .55 : 1] as const),
    ...t.genres.map(v => [`g:${v}`, 1 / Math.max(1, t.genres.length)] as const),
    ...t.tags.map(v => [`t:${v}`, 1 / Math.max(1, t.tags.length)] as const),
    ...t.versions.map(v => [`v:${v}`, .5] as const),
    ...(t.tempo == null ? [] : [[`b:${t.tempo}`, .5] as const]),
    [`k:${t.recording ?? row.group ?? row.key}`, 1] as const,
  ]
}
const featuresByRow = new WeakMap<FlowVote, ReturnType<typeof extractFeatures>>()
function features(row: FlowVote) {
  let result = featuresByRow.get(row)
  if (!result) { result = extractFeatures(row); featuresByRow.set(row, result) }
  return result
}
export function buildFlowTime(events: Iterable<FlowTimeEvent>) {
  const rows = [...events].sort((a, b) => b.at - a.at).slice(0, LIMIT)
  let bucket = -1
  let values = new Map<string, number>()
  let cache = new WeakMap<FlowVote, number>()
  function score(row: FlowVote, now = Date.now()) {
    if (!rows.length) return 0
    // Recompute the shared profile once per minute, without retaining track scores across minutes.
    const current = Math.floor(now / 60000)
    if (current !== bucket) {
      bucket = current
      cache = new WeakMap()
      values = new Map()
      const daily = new Map<string, Map<string, number>>()
      const clock = minute(now)
      for (const e of rows) {
        const age = now - e.at
        if (age < 0 || age > MAX_AGE || (e.temporary && age > 36 * 3600000)) continue
        const w = timeWeight(clock, minute(e.at)) * Math.exp(-age / (30 * 86400000)) * e.value
        if (!w) continue
        const localDay = day(e.at)
        for (const [feature, strength] of features(e.row)) {
          const perDay = daily.get(feature) ?? new Map<string, number>()
          const v = w * strength
          // One bounded contribution per feature per local day.
          const prev = perDay.get(localDay) ?? 0
          if (Math.abs(v) > Math.abs(prev)) perDay.set(localDay, v)
          daily.set(feature, perDay)
        }
      }
      for (const [key, days] of daily) {
        let sum = 0
        for (const value of days.values()) sum += value
        values.set(key, sum / (Math.abs(sum) + 2))
      }
    }
    const cached = cache.get(row)
    if (cached != null) return cached
    let total = 0, weight = 0
    for (const [key, strength] of features(row)) {
      const importance = key.startsWith('a:') ? 1 : key.startsWith('g:') ? .8 : key.startsWith('k:') ? .7 : .35
      total += (values.get(key) ?? 0) * importance * strength
      weight += importance * strength
    }
    const result = Math.max(-.4, Math.min(.4, total / Math.max(1, Math.sqrt(weight)) * .45))
    cache.set(row, result)
    return result
  }
  return { score }
}
