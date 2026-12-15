import type { LyricMotionStyle } from '../state/settings'
import type { LyricFill } from './lyricFill'
import { lyricBounds } from './lyricPosition'
import { WebviewWindow } from '@tauri-apps/api/webviewWindow'
import { LogicalPosition, LogicalSize, currentMonitor, primaryMonitor } from '@tauri-apps/api/window'

export const MINI_LYRICS_LABEL = 'mini-lyrics'
export const MINI_LYRICS_EVENT = 'mini-player:lyrics'
export const MINI_LYRICS_READY = 'mini-player:lyrics-ready'
export const MINI_LYRICS_EXITED = 'mini-player:lyrics-exited'
export const MINI_SHAPE_EVENT = 'mini-player:shape'
export type MiniLyricsPayload = {
  text: string
  size: number
  opacity: number
  textColor: string
  glow: number
  lineId: string
  position: number
  motion: LyricMotionStyle
  fill?: LyricFill
}
export type MiniLyricsPrefs = { enabled: boolean; position: number; size: number }
type Geometry = { x: number; y: number; width: number; height: number }

let win: WebviewWindow | null = null
let latest: MiniLyricsPayload | null = null
let prefs: MiniLyricsPrefs | null = null
let miniHeight = 0
let ready = false
let visible = false
let lastGeometry: Geometry | null = null
let sent: MiniLyricsPayload | null = null
let exitingId: string | null = null
let operation = Promise.resolve()

function enqueue(work: () => Promise<void>): Promise<void> {
  operation = operation.then(work).catch((error) => console.warn('[tempo mini lyrics]', error))
  return operation
}

export function setMiniLyricsExpanded(height: number): Promise<void> {
  return enqueue(async () => {
    miniHeight = Number.isFinite(height) && height > 0 ? height : 0
    await applyLatest()
  })
}

export function setMiniLyricsReady(): Promise<void> {
  return enqueue(async () => {
    ready = true
    sent = null
    await applyLatest()
  })
}

export function syncMiniLyrics(nextPrefs: MiniLyricsPrefs, payload: MiniLyricsPayload | null): Promise<void> {
  return enqueue(async () => {
    prefs = nextPrefs
    latest = payload
    await applyLatest()
  })
}

// Only hide after the outgoing line actually finished animating. A new
// cue can arrive while the acknowledgement is travelling between windows.
export function finishMiniLyricsExit(lineId: string): Promise<void> {
  return enqueue(async () => {
    if (!win || !visible || latest?.text.trim() || lineId !== exitingId) return
    await win.hide()
    exitingId = null
    visible = false
  })
}

async function ensureWindow(): Promise<WebviewWindow> {
  if (win) return win
  // A main-window reload can leave the auxiliary webview alive.
  const existing = await WebviewWindow.getByLabel(MINI_LYRICS_LABEL)
  if (existing) {
    win = existing
    ready = true
    return existing
  }
  win = new WebviewWindow(MINI_LYRICS_LABEL, {
    url: 'mini-lyrics.html',
    title: 'Tempo Lyrics',
    width: 500,
    height: 96,
    resizable: false,
    decorations: false,
    transparent: true,
    shadow: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focus: false,
    visible: false,
  })
  await new Promise<void>((resolve, reject) => {
    void win!.once('tauri://created', () => resolve())
    void win!.once('tauri://error', (e) => {
      win = null
      reject(e)
    })
  })
  return win
}

async function geometryFor(position: number, fontSize: number): Promise<Geometry | null> {
  const monitor = (await primaryMonitor()) ?? (await currentMonitor())
  if (!monitor) return null
  const scale = monitor.scaleFactor || 1
  const area = monitor.workArea ?? { position: monitor.position, size: monitor.size }
  return lyricBounds(area, scale, position, fontSize, miniHeight)
}

async function applyLatest(): Promise<void> {
  if (!prefs?.enabled) {
    if (win) {
      await win.close().catch(() => {})
      win = null
      ready = visible = false
      lastGeometry = null
      exitingId = null
      sent = null
    }
    return
  }
  if (!latest?.text.trim()) {
    if (win && visible && ready && sent) {
      await win.emitTo(MINI_LYRICS_LABEL, MINI_LYRICS_EVENT, null)
      exitingId = sent.lineId
      sent = null
    }
    return
  }
  const target = await ensureWindow()
  if (!ready) return // retain the latest state until the webview registers its listener
  const geometry = await geometryFor(prefs.position, prefs.size)
  if (!geometry) return
  if (
    !lastGeometry ||
    geometry.x !== lastGeometry.x ||
    geometry.y !== lastGeometry.y ||
    geometry.width !== lastGeometry.width ||
    geometry.height !== lastGeometry.height
  ) {
    await target.setSize(new LogicalSize(geometry.width, geometry.height))
    await target.setPosition(new LogicalPosition(geometry.x, geometry.y))
    lastGeometry = geometry
  }
  if (latest !== sent) {
    await target.emitTo(MINI_LYRICS_LABEL, MINI_LYRICS_EVENT, latest)
    exitingId = null
    sent = latest
  }
  if (!visible) {
    await target.setIgnoreCursorEvents(true)
    await target.setAlwaysOnTop(true)
    await target.show()
    visible = true
  }
}
