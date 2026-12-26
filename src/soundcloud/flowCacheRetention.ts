import { useEffect, useRef } from 'react'
import { api } from '../api/client'
import { invalidateExpiredFlowFiles } from '../player/controller'
import { bumpLibraryVersion } from '../utils/libraryVersion'

// Only the backend knows which downloads actually created new files. Renew
// the active track even during a long pause and start its TTL when leaving.
export function useFlowCacheRetention(enabled: boolean, playingId: string | null): void {
  const currentId = enabled ? playingId : null
  const previous = useRef<string | null>(null)
  useEffect(() => {
    const sweep = async (previousId: string | null) => {
      try {
        if (await api.scSweepFlowCache(enabled, currentId, previousId)) {
          invalidateExpiredFlowFiles()
          bumpLibraryVersion()
        }
      } catch (error) {
        console.warn('[tempo flow] cache cleanup failed', error)
      }
    }
    void sweep(previous.current)
    previous.current = currentId
    if (!enabled) return
    const timer = window.setInterval(() => { void sweep(null) }, 30_000)
    return () => window.clearInterval(timer)
  }, [enabled, currentId])
}
