import type { FlowInput } from '../../features/home/flowTaste'
import { dislikeFlowTrack, restoreFlowTrack } from '../../features/home/flowFeedback'
import { likesStore } from '../../utils/likesStore'
import { toast } from './Toast'

export function dislikeInFlow(track: FlowInput, t: (key: string) => string) {
  const fail = () => toast.show(t('Could not save your rating'), 'error')
  try {
    const key = dislikeFlowTrack(track)
    likesStore.noteFlowDislike(track)
    toast.show(t('Hidden from My flow'), 'info', 5000, {
      label: t('Undo'),
      run: () => { try { restoreFlowTrack(key) } catch { fail() } },
    })
  } catch { fail() }
}
