import { describe, expect, it, vi } from 'vitest'
import type { Track } from '../types/models'
import { likesStore } from './likesStore'
import { updateFlowLike } from '../features/home/flowFeedback'

const api = vi.hoisted(() => ({
  listLikedTrackIds: vi.fn(), likeTrack: vi.fn(), unlikeTrack: vi.fn(), scImportTrack: vi.fn(),
}))
vi.mock('../api/client', () => ({ api }))
vi.mock('../features/home/flowFeedback', () => ({
  syncFlowLikes: vi.fn(), updateFlowLike: vi.fn(), getFlowTaste: () => ({ liked: new Set<string>() }),
}))
vi.mock('../soundcloud/cacheJobs', () => ({ scheduleTrackCacheForSource: vi.fn() }))
vi.mock('../components/common/Toast', () => ({ toast: { show: vi.fn() } }))
vi.mock('../state/settings', () => ({ getSettings: () => ({ lang: 'en' }) }))

function deferred<T>() {
  let release!: (value: T) => void
  const promise = new Promise<T>(resolve => { release = resolve })
  return { promise, release }
}

describe('Flow ratings', () => {
  it('keeps the latest click across a slow like, stale reload and unrelated track changes', async () => {
    const request = deferred<void>()
    const reload = deferred<number[]>()
    api.listLikedTrackIds.mockReturnValueOnce(reload.promise)
    api.likeTrack.mockReturnValueOnce(request.promise)
    likesStore.reload()
    likesStore.toggle(1)
    likesStore.toggle(1)
    expect(likesStore.isLiked(1)).toBe(false)
    expect(api.unlikeTrack).not.toHaveBeenCalled()
    likesStore.toggle(2)
    await Promise.resolve()
    request.release()
    await vi.waitFor(() => expect(api.unlikeTrack).toHaveBeenCalledWith(1))
    reload.release([1])
    await reload.promise
    expect(likesStore.isLiked(1)).toBe(false)
    expect(likesStore.isLiked(2)).toBe(true)
  })

  it('does not undo a later dislike when the streamed track finishes importing', async () => {
    const request = deferred<number>()
    const track = { id: -22, source: 'soundcloud', externalId: '22', title: 'Track' } as Track
    api.scImportTrack.mockReturnValueOnce(request.promise)
    const clickedAt = Date.now() - 1500
    const clock = vi.spyOn(Date, 'now').mockReturnValue(clickedAt)
    likesStore.toggle(-22, track)
    clock.mockRestore()
    expect(likesStore.isLiked(-22)).toBe(true)
    likesStore.noteFlowDislike(track)
    request.release(42)
    await vi.waitFor(() => expect(api.likeTrack).toHaveBeenCalledWith(42, clickedAt))
    expect(updateFlowLike).not.toHaveBeenCalledWith(42, true, expect.anything(), expect.anything(), expect.any(Number))
    expect(likesStore.isLiked(42)).toBe(true)
  })
})
