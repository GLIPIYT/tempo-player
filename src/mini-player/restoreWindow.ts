import type { WebviewWindow } from '@tauri-apps/api/webviewWindow'

type FloatingWindow = Pick<WebviewWindow,
  'isVisible' | 'isMinimized' | 'isAlwaysOnTop' | 'show' | 'unminimize' | 'setAlwaysOnTop'>

// The webview hides the pill via CSS. The native window itself must remain
// visible even then, otherwise the hover trigger is lost as well.
export async function restoreMiniWindow(win: FloatingWindow, active: () => boolean) {
  const [visible, minimized, onTop] = await Promise.all([
    win.isVisible(), win.isMinimized(), win.isAlwaysOnTop(),
  ])
  if (!visible && active()) await win.show()
  if (minimized && active()) await win.unminimize()
  if (!onTop && active()) await win.setAlwaysOnTop(true)
  return !visible || minimized || !onTop
}
