import { expect, it, vi } from 'vitest'

const overlay = vi.hoisted(() => ({
  setSize: vi.fn(),
  setPosition: vi.fn(),
  emitTo: vi.fn(),
  show: vi.fn(),
  hide: vi.fn(),
  close: vi.fn(async () => {}),
  setIgnoreCursorEvents: vi.fn(),
  setAlwaysOnTop: vi.fn(),
  primaryMonitor: vi.fn(async () => ({ scaleFactor: 1, position: { x: 0, y: 0 }, size: { width: 1280, height: 800 } })),
}))
vi.mock('@tauri-apps/api/window', () => ({
  LogicalPosition: class {
    constructor(
      public x: number,
      public y: number
    ) {}
  },
  LogicalSize: class {
    constructor(
      public width: number,
      public height: number
    ) {}
  },
  primaryMonitor: overlay.primaryMonitor,
  currentMonitor: async () => null,
}))
vi.mock('@tauri-apps/api/webviewWindow', () => ({
  WebviewWindow: class {
    static getByLabel = async () => null
    constructor() {
      Object.assign(this, overlay)
    }
    once(event: string, callback: () => void) {
      if (event === 'tauri://created') callback()
    }
  },
}))

import { finishMiniLyricsExit, setMiniLyricsExpanded, setMiniLyricsReady, syncMiniLyrics } from './miniLyrics'

it('waits for the transparent view, forwards only the latest line, hides in gaps and releases it on disable', async () => {
  const prefs = { enabled: true, position: 1, size: 23, opacity: 88 }
  const line = { ...prefs, lineId: 'a|1', text: 'line', motion: 'smooth' as const, textColor: '#ffffff', glow: 65 }
  await syncMiniLyrics(prefs, null)
  await syncMiniLyrics(prefs, { ...line, lineId: 'a|0', text: 'old' })
  await syncMiniLyrics(prefs, line)
  expect(overlay.show).not.toHaveBeenCalled()
  await setMiniLyricsReady()
  await syncMiniLyrics(prefs, line)
  expect(overlay.emitTo).toHaveBeenCalledExactlyOnceWith('mini-lyrics', 'mini-player:lyrics', line)
  expect(overlay.setIgnoreCursorEvents).toHaveBeenCalledWith(true)
  expect(overlay.show).toHaveBeenCalledTimes(1)
  await setMiniLyricsExpanded(116)
  expect(overlay.setPosition).toHaveBeenLastCalledWith(expect.objectContaining({ y: 116 }))
  expect(overlay.emitTo).toHaveBeenCalledTimes(1)
  await syncMiniLyrics(prefs, null)
  expect(overlay.emitTo).toHaveBeenLastCalledWith('mini-lyrics', 'mini-player:lyrics', null)
  expect(overlay.hide).not.toHaveBeenCalled()
  // A short gap must never let a late animation callback hide the next line.
  await syncMiniLyrics(prefs, { ...line, lineId: 'a|2' })
  await finishMiniLyricsExit('a|1')
  expect(overlay.hide).not.toHaveBeenCalled()
  expect(overlay.show).toHaveBeenCalledTimes(1)
  await syncMiniLyrics(prefs, null)
  await finishMiniLyricsExit('a|1')
  expect(overlay.hide).not.toHaveBeenCalled()
  await finishMiniLyricsExit('a|2')
  expect(overlay.hide).toHaveBeenCalledTimes(1)
  await syncMiniLyrics(prefs, line)
  expect(overlay.show).toHaveBeenCalledTimes(2)
  await syncMiniLyrics({ ...prefs, enabled: false }, null)
  expect(overlay.close).toHaveBeenCalledTimes(1)
})

it('drops obsolete frames while the monitor query is pending', async () => {
  const prefs = { enabled: true, position: 1, size: 23 }
  const line = { ...prefs, lineId: 'b|1', text: 'first', motion: 'smooth' as const, textColor: '#ffffff', glow: 65, opacity: 88 }
  overlay.emitTo.mockClear()
  await syncMiniLyrics(prefs, null)
  await setMiniLyricsReady()
  let release!: () => void
  const monitor = { scaleFactor: 1, position: { x: 0, y: 0 }, size: { width: 1280, height: 800 } }
  overlay.primaryMonitor.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(monitor) }))
  const first = syncMiniLyrics(prefs, line)
  await vi.waitFor(() => expect(release).toBeDefined())
  const second = syncMiniLyrics(prefs, { ...line, lineId: 'b|2', text: 'second' })
  const last = syncMiniLyrics(prefs, { ...line, lineId: 'b|3', text: 'last' })
  release()
  await Promise.all([first, second, last])
  expect(overlay.emitTo).toHaveBeenCalledExactlyOnceWith('mini-lyrics', 'mini-player:lyrics', expect.objectContaining({ text: 'last' }))
  await syncMiniLyrics({ ...prefs, enabled: false }, null)
})
