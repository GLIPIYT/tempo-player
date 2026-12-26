import type { UnifiedTrack } from '../../types/models'
import { possibleRepost } from './flowCopies'
import { artistExposure } from './flowOpenness'

// Count recommendation slots, not the queue length. The player trims old
// entries and mixes in the user's own library at a configurable interval.
export class FlowDiscovery {
  private readonly recent: string[][] = []
  private sinceDiscovery = 0
  private readonly artists = new Set<string>()
  afterRepost = false

  constructor(previous: readonly UnifiedTrack[], private readonly interval: number) {
    for (const entry of previous.slice(-64)) {
      if (entry.homeMixKey !== 'mix' || !entry.flowPick) continue
      this.record(entry.provenance?.seedIds ?? [], artistExposure(entry.provenance?.recommendationId) === 'new')
      if (entry.flowArtist) this.artists.add(entry.flowArtist)
    }
    const last = previous.at(-1)
    if (last) this.afterRepost = possibleRepost(last)
  }

  private record(seeds: string[], discovery: boolean) {
    this.recent.push(seeds.slice(0, 4))
    if (this.recent.length > 5) this.recent.shift()
    this.sinceDiscovery = discovery ? 0 : this.sinceDiscovery + 1
  }

  due() { return this.sinceDiscovery >= this.interval - 1 }
  // After poor reception, give familiar artists a short head start even
  // outside reserved slots. This is a preference, never a queue filter.
  preferFamiliar() {
    return !this.due() && this.sinceDiscovery < (this.interval - 6) * 2
  }
  familiarBonus() {
    return this.due() ? 0 : Math.max(0, this.interval - 6) * .2
  }
  unseen(artist: string) { return !!artist && !this.artists.has(artist) }
  add(artist: string, seeds: string[], discovery: boolean, repost: boolean) {
    this.artists.add(artist)
    this.record(seeds, discovery)
    this.afterRepost = repost
  }

  // A second independent source can rescue an otherwise overused seed.
  repetition(seeds: string[]) {
    if (!seeds.length) return 0
    let penalty = Infinity
    for (const key of seeds.slice(0, 4)) {
      let total = 0
      for (let i = this.recent.length - 1; i >= 0; i--) {
        if (this.recent[i].includes(key)) total += i === this.recent.length - 1 ? 1.8 : .55
      }
      penalty = Math.min(penalty, total)
    }
    return penalty
  }
}
