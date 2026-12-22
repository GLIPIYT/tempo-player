import { useSyncExternalStore } from 'react'
import { playerController } from './controller'
import { toast } from '../components/common/Toast'
import { useT } from '../i18n'

type Tab = { name: string; count: number }
type Workspace = { active: number; lists: Tab[]; busy: boolean }
type Action = 'create' | 'switch' | 'remove' | 'discard'
const blank = (): Tab => ({ name: '', count: 0 })

// Both the vertical player and the drawer observe this small view model.
// Full queues and the playback clock stay in the audio controller.
export function createWorkspace(player: Pick<typeof playerController, 'getSnapshot' | 'changeQueueTab'>) {
  let state: Workspace = { active: 0, lists: [blank()], busy: false }
  const listeners = new Set<() => void>()
  const publish = (next: Workspace) => {
    state = next
    listeners.forEach((fn) => fn())
  }
  const change = async (action: Action) => {
    if (state.busy || (action === 'create') !== (state.lists.length === 1)) return
    const before = state
    const count = player.getSnapshot().queue.length
    publish({ ...before, busy: true })
    try {
      await player.changeQueueTab(action)
      const lists = before.lists.map((tab, i) => (i === before.active ? { ...tab, count } : tab))
      if (action === 'create') lists.push(blank())
      if (action === 'remove' || action === 'discard') lists.pop()
      publish({ active: lists.length === 1 ? 0 : 1 - before.active, lists, busy: false })
    } catch (error) {
      publish(before)
      throw error
    }
  }
  return {
    subscribe: (fn: () => void) => {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
    get: () => state,
    createQueue: () => change('create'),
    deleteQueue: () => change(state.active === 1 ? 'remove' : 'discard'),
    switchTo: (index: number) => (index !== state.active && state.lists[index] ? change('switch') : Promise.resolve()),
    renameQueue: (index: number, value: string) => {
      const name = value.trim().slice(0, 28)
      if (!name || state.busy || !state.lists[index]) return
      publish({ ...state, lists: state.lists.map((item, i) => (index === i ? { ...item, name } : item)) })
    },
  }
}
const workspace = createWorkspace(playerController)
export function useQueueWorkspace() {
  const t = useT()
  const state = useSyncExternalStore(workspace.subscribe, workspace.get, workspace.get)
  function failed(error: unknown) {
    console.warn('Queue switch failed', error)
    toast.show(t('Could not switch queue'), 'error')
  }
  return {
    ...state,
    switchTo: (index: number) => void workspace.switchTo(index).catch(failed),
    createQueue: () => void workspace.createQueue().catch(failed),
    deleteQueue: () => void workspace.deleteQueue().catch(failed),
    renameQueue: workspace.renameQueue,
  }
}
