import { describe, expect, it, vi } from 'vitest'
import { restoreMiniWindow } from './restoreWindow'

function floatingWindow(visible = true, minimized = false, onTop = true) {
  return {
    isVisible: async () => visible,
    isMinimized: async () => minimized,
    isAlwaysOnTop: async () => onTop,
    show: vi.fn(async () => {}),
    unminimize: vi.fn(async () => {}),
    setAlwaysOnTop: vi.fn(async () => {}),
  }
}

describe('mini-player window recovery', () => {
  it('leaves a healthy window alone, even if the pill is parked', async () => {
    const win = floatingWindow()
    expect(await restoreMiniWindow(win, () => true)).toBe(false)
    expect(win.show).not.toHaveBeenCalled()
    expect(win.unminimize).not.toHaveBeenCalled()
    expect(win.setAlwaysOnTop).not.toHaveBeenCalled()
  })

  it('restores a hidden, minimized window that lost its topmost state', async () => {
    const win = floatingWindow(false, true, false)
    expect(await restoreMiniWindow(win, () => true)).toBe(true)
    expect(win.show).toHaveBeenCalledOnce()
    expect(win.unminimize).toHaveBeenCalledOnce()
    expect(win.setAlwaysOnTop).toHaveBeenCalledWith(true)
  })

  it('does not resurface the window if disabled during the check', async () => {
    const win = floatingWindow(false, true, false)
    let active = true
    const pending = restoreMiniWindow(win, () => active)
    active = false
    await pending
    expect(win.show).not.toHaveBeenCalled()
    expect(win.unminimize).not.toHaveBeenCalled()
    expect(win.setAlwaysOnTop).not.toHaveBeenCalled()
  })
})
