import { spaceFlowPicks } from './flowSpacing'
import { flowArtistKey, spreadShuffledArtists } from '../features/home/flowArtists'
import type { RepeatMode, UnifiedTrack } from '../types/models'

export function withPlaylistOrigin(track: UnifiedTrack, playlistId?: number): UnifiedTrack {
  return playlistId === undefined ? track : { ...track, listeningPlaylistId: playlistId }
}

const isFlowPick = (track: UnifiedTrack) => track.homeMixKey === 'mix' && track.source === 'soundcloud' && (track.flowPick ?? (track.dbId == null))

function shuffleInto(target: UnifiedTrack[], head?: UnifiedTrack): UnifiedTrack[] {
  const arr = target.slice()
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    const tmp = arr[i]
    arr[i] = arr[j]
    arr[j] = tmp
  }
  if (head?.homeMixKey !== 'mix') return arr
  const spaced = spaceFlowPicks(arr, isFlowPick, !isFlowPick(head), head.flowSpacing)
  return spreadShuffledArtists(spaced, isFlowPick, [flowArtistKey(head)], item => item.homeMixKey === 'mix')
}

export class QueueController {
  private base: UnifiedTrack[] = []
  private items: UnifiedTrack[] = []
  private index = -1
  private shuffled = false
  private published: UnifiedTrack[] | null = null

  getItems(): UnifiedTrack[] {
    return this.items.slice()
  }

  // Playback position and the cursor can change without altering the list.
  snapshotItems(): UnifiedTrack[] {
    return this.published ??= this.items.slice()
  }

  invalidateSnapshot(): void {
    this.published = null
  }

  select(index: number): boolean {
    if (!Number.isInteger(index) || index < 0 || index >= this.items.length) return false
    this.index = index
    return true
  }

  getIndex(): number {
    return this.index
  }

  replaceLocalTrack(updated: UnifiedTrack): boolean {
    if (updated.source !== 'local' || updated.dbId == null) return false
    const replacements = new Map<UnifiedTrack, UnifiedTrack>()
    let changed = false
    const replace = (track: UnifiedTrack): UnifiedTrack => {
      if (track.source !== 'local' || track.dbId !== updated.dbId) return track
      const cached = replacements.get(track)
      if (cached) return cached
      const replacement: UnifiedTrack = {
        ...updated,
        auto: track.auto,
        resolving: track.resolving,
        provenance: track.provenance,
        selectionReason: track.selectionReason,
        listeningPlaylistId: track.listeningPlaylistId,
        homeMixKey: track.homeMixKey,
        flowEntry: track.flowEntry, flowSpacing: track.flowSpacing, flowPick: track.flowPick, flowArtist: track.flowArtist,
      }
      replacements.set(track, replacement)
      changed = true
      return replacement
    }
    this.base = this.base.map(replace)
    this.items = this.items.map(replace)
    if (changed) this.invalidateSnapshot()
    return changed
  }

  setQueue(items: UnifiedTrack[], startIndex = 0): void {
    this.invalidateSnapshot()
    this.base = items.slice()
    if (items.length === 0) {
      this.items = []
      this.index = -1
      return
    }
    if (this.shuffled) {
      const clamped = Math.min(Math.max(startIndex, 0), items.length - 1)
      if (items.every(item => item.homeMixRank != null)) {
        this.items = items.slice().sort((a, b) => a.homeMixRank! - b.homeMixRank!)
        this.index = this.items.indexOf(items[clamped])
        return
      }
      const head = items[clamped]
      const rest = items.filter((_, i) => i !== clamped)
      this.items = [head, ...shuffleInto(rest, head)]
      this.index = 0
      return
    }
    this.items = items.slice()
    this.index = Math.min(Math.max(startIndex, 0), items.length - 1)
  }

  current(): UnifiedTrack | null {
    if (this.index < 0 || this.index >= this.items.length) return null
    return this.items[this.index]
  }

  next(repeat: RepeatMode): UnifiedTrack | null {
    if (this.items.length === 0) return null
    if (this.index < this.items.length - 1) {
      this.index += 1
      return this.items[this.index]
    }
    if (repeat === 'all') {
      this.index = 0
      return this.items[0]
    }
    return null
  }

  previous(repeat: RepeatMode): UnifiedTrack | null {
    if (this.items.length === 0) return null
    if (this.index > 0) {
      this.index -= 1
      return this.items[this.index]
    }
    if (repeat === 'all') {
      this.index = this.items.length - 1
      return this.items[this.index]
    }
    return null
  }

  peekNext(repeat: RepeatMode): UnifiedTrack | null {
    if (this.items.length === 0) return null
    if (this.index < this.items.length - 1) return this.items[this.index + 1]
    if (repeat === 'all') return this.items[0]
    return null
  }

  addToNext(t: UnifiedTrack): void {
    this.invalidateSnapshot()
    if (this.items.length === 0) {
      this.base.push(t)
      this.items.push(t)
      this.index = 0
      return
    }
    const cur = this.items[this.index] ?? null
    this.items.splice(this.index + 1, 0, t)
    const basePos = cur ? this.base.indexOf(cur) : -1
    if (basePos >= 0) this.base.splice(basePos + 1, 0, t)
    else this.base.push(t)
  }

  extendFlow(tracks: UnifiedTrack[], refresh: boolean): void {
    // Remove by entry reference so the original and shuffled orders agree.
    for (let i = this.items.length - 1; i >= 0; i--) {
      if (this.items[i].homeMixKey !== 'mix') continue
      if ((refresh && i > this.index) || i < this.index - 24) this.removeAt(i)
    }
    for (const track of tracks) this.append(track)
  }

  swapFlowTail(first: string, second: string): boolean {
    if (!first || !second || first === second || this.current()?.homeMixKey !== 'mix') return false
    let visible = 5, a = -1, b = -1
    for (let i = 0; i < this.items.length; i++) {
      const entry = this.items[i]
      if (entry.homeMixKey !== 'mix' || !entry.flowEntry) continue
      const protectedSlot = i <= this.index || visible-- > 0
      if (entry.flowEntry === first) {
        if (protectedSlot || a >= 0) return false
        a = i
      } else if (entry.flowEntry === second) {
        if (protectedSlot || b >= 0) return false
        b = i
      }
    }
    if (a < 0 || b < 0) return false
    const left = this.items[a], right = this.items[b]
    if (left.flowPick !== right.flowPick || left.flowSpacing !== right.flowSpacing) return false
    const x = this.base.indexOf(left), y = this.base.indexOf(right)
    if (x < 0 || y < 0) return false
    this.items[a] = right
    this.items[b] = left
    this.base[x] = right
    this.base[y] = left
    this.invalidateSnapshot()
    return true
  }

  append(t: UnifiedTrack): void {
    this.invalidateSnapshot()
    this.base.push(t)
    this.items.push(t)
    if (this.index === -1) this.index = 0
  }

  /** Points the index at the last item - used after an auto-appended pick. */
  goToLast(): void {
    if (this.items.length > 0) this.index = this.items.length - 1
  }

  move(from: number, to: number): void {
    const len = this.items.length
    if (from < 0 || from >= len || to < 0 || to >= len || from === to) return
    this.invalidateSnapshot()
    const moved = this.items[from]
    const wasCurrent = from === this.index
    this.items.splice(from, 1)
    this.items.splice(to, 0, moved)
    const basePos = this.base.indexOf(moved)
    if (basePos !== -1) {
      this.base.splice(basePos, 1)
      const pred = to > 0 ? this.items[to - 1] : null
      if (pred) {
        const predBase = this.base.indexOf(pred)
        if (predBase !== -1) this.base.splice(predBase + 1, 0, moved)
        else this.base.push(moved)
      } else {
        const succ = this.items[to + 1] ?? null
        const succBase = succ ? this.base.indexOf(succ) : -1
        if (succBase !== -1) this.base.splice(succBase, 0, moved)
        else this.base.push(moved)
      }
    }
    if (wasCurrent) {
      this.index = this.items.indexOf(moved)
    } else if (from < this.index && to >= this.index) {
      this.index -= 1
    } else if (from > this.index && to <= this.index) {
      this.index += 1
    }
  }

  removeAt(i: number): void {
    if (i < 0 || i >= this.items.length) return
    this.invalidateSnapshot()
    const removed = this.items[i]
    this.items.splice(i, 1)
    const basePos = this.base.indexOf(removed)
    if (basePos !== -1) this.base.splice(basePos, 1)
    if (i < this.index) {
      this.index -= 1
    } else if (i === this.index && this.index >= this.items.length) {
      this.index = this.items.length - 1
    }
    if (this.items.length === 0) this.index = -1
  }

  clear(): void {
    this.invalidateSnapshot()
    this.base = []
    this.items = []
    this.index = -1
  }

  setShuffled(on: boolean): void {
    if (on === this.shuffled) return
    this.invalidateSnapshot()
    this.shuffled = on
    if (this.items.length <= 1) return
    if (on) {
      const cur = this.current()
      const rest = this.items.filter((_, i) => i !== this.index)
      this.items = cur ? [cur, ...shuffleInto(rest, cur)] : shuffleInto(rest)
      this.index = cur ? 0 : this.items.length > 0 ? 0 : -1
      return
    }
    const cur = this.current()
    this.items = this.base.slice()
    const restored = cur ? this.items.indexOf(cur) : -1
    this.index = restored !== -1 ? restored : Math.min(this.index, this.items.length - 1)
  }

  isShuffled(): boolean {
    return this.shuffled
  }
}
