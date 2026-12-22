import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import { recommendationService } from '../features/recommendations/service'
import { useFlowTaste } from '../features/home/flowFeedback'
import type { TopTrackItem } from '../types/models'

/** Home and radio share the app store; library updates never reset the rail. */
export function useSoundCloudRecommendations(topTracks: TopTrackItem[] | null) {
  const snapshot = useSyncExternalStore(recommendationService.subscribe, recommendationService.getSnapshot)
  const feedback = useFlowTaste()
  const tracks = useMemo(() => feedback.blocked.size
    ? snapshot.tracks.filter(track => !feedback.isBlocked(track))
    : snapshot.tracks, [snapshot.tracks, feedback])
  // The shared service trims an exact prefix. Account for hidden uploads
  // without deleting them from the separate radio candidate pool.
  const trimPassed = useCallback((keys: string[]) => {
    if (tracks === snapshot.tracks) return recommendationService.trimPassed(keys)
    const last = snapshot.tracks.findIndex(track => 'soundcloud:' + track.id === keys.at(-1))
    if (last >= 0) recommendationService.trimPassed(snapshot.tracks.slice(0, last + 1).map(track => 'soundcloud:' + track.id))
  }, [tracks, snapshot.tracks])
  useEffect(() => { if (topTracks !== null) void recommendationService.refreshContext() }, [topTracks])
  return {
    ...snapshot,
    tracks,
    activate: recommendationService.activate,
    retry: recommendationService.retry,
    loadMore: recommendationService.loadMore,
    recordImpression: recommendationService.recordImpression,
    reportVisibleIds: recommendationService.reportVisibleIds,
    trimPassed,
  }
}
