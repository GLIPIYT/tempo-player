import { useEffect, useRef, useState } from 'react'
import { playerController } from '../../player/controller'
import type { UnifiedTrack } from '../../types/models'
import { recommendationService } from '../recommendations/service'
import type { ListeningEvent } from '../recommendations/types'
import { chooseFlowSwap, matchesPair, skipPairs, type FlowSwap, type SkipPair } from './flowAdaptive'
import type { FlowTaste } from './flowTaste'
import { flowMetrics } from './flowMetrics'

// Feedback and the cursor travel through separate IPC channels. Match both
// skipped slots to the actual prefix before touching any part of the tail.
export function useAdaptiveFlow(queue: UnifiedTrack[], index: number, taste: FlowTaste, mode: number) {
  const [pair, setPair] = useState<SkipPair>()
  const handled = useRef<SkipPair>()
  const pending = useRef<FlowSwap & { left: number; right: number }>()
  useEffect(() => {
    const accept = skipPairs()
    let expiry: ReturnType<typeof setTimeout> | undefined
    const onEvent = (e: Event) => {
      const request = accept((e as CustomEvent<ListeningEvent>).detail)
      if (request && Date.now() - request.end <= 30_000) {
        flowMetrics.count('adaptPairs')
        setPair(request)
        clearTimeout(expiry)
        expiry = setTimeout(() => {
          pending.current = undefined
          setPair(undefined)
        }, 30_000)
      }
    }
    window.addEventListener('tempo:listening-feedback', onEvent)
    return () => {
      clearTimeout(expiry)
      window.removeEventListener('tempo:listening-feedback', onEvent)
    }
  }, [])

  const ready = pair && matchesPair(queue, index, pair)
  const needMore = !!ready && queue.slice(index + 1).filter(t => t.homeMixKey === 'mix' && t.flowEntry).length < 8
  useEffect(() => {
    const proposed = pending.current
    if (proposed) {
      const a = queue[proposed.left]?.flowEntry
      const b = queue[proposed.right]?.flowEntry
      if (a === proposed.second && b === proposed.first) {
        flowMetrics.adapted(proposed.second)
        pending.current = undefined
      } else if (a !== proposed.first || b !== proposed.second || index >= proposed.left) pending.current = undefined
    }
    if (!pair || handled.current === pair || Date.now() - pair.end > 30_000) return
    if (!ready) {
      const skipped = queue.findIndex(track => track.flowEntry === pair.skipped)
      if (skipped >= 0 && index > skipped + 1) {
        handled.current = pair
        flowMetrics.count('adaptMovedOn')
      }
      return
    }
    if (needMore) return
    const snapshot = playerController.getSnapshot()
    if (snapshot.queue !== queue || snapshot.queueIndex !== index
      || queue.slice(index + 1).some(t => t.homeMixKey === 'mix' && t.flowEntry && t.flowSpacing !== mode)) return
    handled.current = pair
    const swap = chooseFlowSwap(queue, index, pair, taste, recommendationService.flowAudioScore(taste.acousticVotes()))
    if (!swap) { flowMetrics.count('adaptKept'); return }
    pending.current = { ...swap, left: queue.findIndex(t => t.flowEntry === swap.first),
      right: queue.findIndex(t => t.flowEntry === swap.second) }
    flowMetrics.count('adaptProposed')
    playerController.swapFlowTail(swap.first, swap.second)
  }, [queue, index, pair, ready, needMore, taste, mode])
  return needMore
}
