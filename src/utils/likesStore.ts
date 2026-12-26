import { api } from '../api/client'
import { toast } from '../components/common/Toast'
import { getFlowTaste, syncFlowLikes, updateFlowLike } from '../features/home/flowFeedback'
import { flowKey, type FlowInput } from '../features/home/flowTaste'
import { resolveLang } from '../i18n'
import { ru } from '../i18n/ru'
import { scheduleTrackCacheForSource } from '../soundcloud/cacheJobs'
import { getSettings } from '../state/settings'
import type { Track, UnifiedTrack } from '../types/models'
import { bumpLibraryVersion } from './libraryVersion'
import { ensureLibraryTrackId, savedTrackId } from './transientTracks'

type Listener = () => void
type SourceTrack = Track | UnifiedTrack
type RatingOperation = { desired: boolean; source?: SourceTrack; preserveDislike?: boolean; clickedAt: number }

let version = 0
let loaded = false
let loading: Promise<void> | null = null
let reloadRequested = false
// IDs represent confirmed library state. Pending clicks are kept separately.
const ids = new Set<number>()
const operations = new Map<number, RatingOperation>()
const changesDuringLoad = new Map<number, boolean>()
const listeners = new Set<Listener>()

function emit(): void {
  version += 1
  listeners.forEach((listener) => listener())
}

function confirm(trackId: number, liked: boolean): void {
  if (liked) ids.add(trackId)
  else ids.delete(trackId)
  // A list request may have read the database before this operation completed.
  if (loading) changesDuringLoad.set(trackId, liked)
}

function operationFor(trackId: number): RatingOperation | undefined {
  const id = savedTrackId(trackId)
  const direct = operations.get(trackId) ?? operations.get(id)
  if (direct) return direct
  // A temporary SoundCloud ID can acquire its library ID during an import.
  for (const [key, operation] of operations) {
    if (savedTrackId(key) === id) return operation
  }
  return undefined
}

function isLiked(trackId: number, source?: SourceTrack): boolean {
  const operation = operationFor(trackId)
  if (operation) return operation.desired
  const id = savedTrackId(trackId)
  if (ids.has(id)) return true
  // After restart a streamed copy may not yet have a local ID mapping.
  return id < 0 && !!source && getFlowTaste().liked.has(flowKey(source))
}

async function fetchIds(): Promise<void> {
  changesDuringLoad.clear()
  try {
    const list = await api.listLikedTrackIds()
    ids.clear()
    for (const id of list) ids.add(id)
    for (const [id, liked] of changesDuringLoad) {
      if (liked) ids.add(id)
      else ids.delete(id)
    }
    loaded = true
    emit()
    void syncFlowLikes(ids)
  } catch {
    // Keep the previous state. A later reload can retry.
  } finally {
    changesDuringLoad.clear()
    loading = null
    if (reloadRequested) {
      reloadRequested = false
      loading = fetchIds()
    }
  }
}

function reportFailure(): void {
  const message = 'Could not save your rating'
  toast.show(resolveLang(getSettings().lang) === 'ru' ? ru[message] : message, 'error')
}

async function applyRating(key: number, operation: RatingOperation): Promise<void> {
  let id = savedTrackId(key)
  let changed = false
  try {
    if (id <= 0) {
      const source = operation.source
      if (!source || !('id' in source)) throw new Error('Track has no library identity')
      id = await ensureLibraryTrackId(source)
      const existing = operations.get(id)
      if (existing && existing !== operation) {
        existing.desired = operation.desired
        existing.clickedAt = operation.clickedAt
        emit()
        return
      }
    }
    // Run at most one library mutation for this track at a time. Clicks during
    // the request update desired and are reconciled after it finishes.
    while (ids.has(id) !== operation.desired) {
      const target = operation.desired
      if (target) await api.likeTrack(id, operation.clickedAt)
      else await api.unlikeTrack(id)
      confirm(id, target)
      changed = true
    }
  } catch {
    reportFailure()
  } finally {
    if (operations.get(key) === operation) operations.delete(key)
    if (changed) {
      const liked = ids.has(id)
      const source = operation.source
      const savedSource = source && 'id' in source ? { ...source, id } : source
      // A newer dislike must survive an older in-flight like.
      if (liked && operation.preserveDislike) void syncFlowLikes(ids)
      else updateFlowLike(id, liked, savedSource, ids, operation.clickedAt)
      bumpLibraryVersion()
      if (liked && savedSource?.source === 'soundcloud') scheduleTrackCacheForSource(savedSource)
    }
    emit()
  }
}

export const likesStore = {
  get: () => version,
  subscribe: (listener: Listener) => {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  },
  isLiked,
  /** Ensures the liked ids are fetched once per session. */
  ensureLoaded: (): void => {
    if (loaded || loading !== null) return
    loading = fetchIds()
  },
  reload: (): void => {
    if (loading !== null) reloadRequested = true
    else loading = fetchIds()
  },
  setLiked: (trackId: number, liked: boolean): void => {
    confirm(savedTrackId(trackId), liked)
    emit()
  },
  noteFlowDislike: (track: FlowInput): void => {
    const key = flowKey(track)
    for (const operation of operations.values()) {
      if (operation.source && flowKey(operation.source) === key) operation.preserveDislike = true
    }
  },
  toggle: (trackId: number, source?: SourceTrack): void => {
    const id = savedTrackId(trackId)
    const operation = operationFor(trackId)
    if (operation) {
      operation.desired = !operation.desired
      operation.clickedAt = Date.now()
      if (operation.desired) operation.preserveDislike = false
      emit()
      return
    }
    const next: RatingOperation = { desired: !isLiked(trackId, source), source, clickedAt: Date.now() }
    operations.set(id, next)
    emit()
    void applyRating(id, next)
  },
}
