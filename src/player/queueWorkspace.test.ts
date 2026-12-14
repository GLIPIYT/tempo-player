import { expect, it, vi } from 'vitest'
import type { PlayerSnapshot } from './controller'
import { createWorkspace } from './queueWorkspace'

vi.mock('./controller', () => ({ playerController: {} }))
vi.mock('../components/common/Toast', () => ({ toast: { show: vi.fn() } }))
vi.mock('../i18n', () => ({ useT: () => (s: string) => s }))

function setup() {
  const changeQueueTab = vi.fn(async (_action: string) => {})
  const player = { changeQueueTab, getSnapshot: () => ({ queue: [{}, {}] }) as PlayerSnapshot }
  return { changeQueueTab, workspace: createWorkspace(player) }
}

it('limits the workspace to two queues and deletes the inactive one without interrupting playback', async () => {
  const { workspace: w, changeQueueTab } = setup()
  w.renameQueue(0, ' Playlist ')
  await Promise.all([w.createQueue(), w.createQueue()])
  await w.createQueue()
  expect(w.get()).toMatchObject({
    active: 1,
    lists: [
      { name: 'Playlist', count: 2 },
      { name: '', count: 0 },
    ],
  })
  w.renameQueue(1, 'Night')
  await w.switchTo(0)
  expect(w.get().lists[1].name).toBe('Night')
  await w.deleteQueue()
  expect(changeQueueTab.mock.calls.map(([action]) => action)).toEqual(['create', 'switch', 'discard'])
  expect(w.get()).toMatchObject({ active: 0, lists: [{ name: 'Playlist' }], busy: false })
})

it('restores tab state if the audio engine rejects the command', async () => {
  const { workspace: w, changeQueueTab } = setup()
  await w.createQueue()
  const before = w.get()
  changeQueueTab.mockRejectedValueOnce(new Error('locked'))
  await expect(w.switchTo(0)).rejects.toThrow('locked')
  expect(w.get()).toBe(before)
  await w.deleteQueue()
  expect(changeQueueTab).toHaveBeenLastCalledWith('remove')
  expect(w.get().active).toBe(0)
})
