import { lyricBounds } from './lyricPosition'
import { WebviewWindow } from '@tauri-apps/api/webviewWindow'
import { LogicalPosition, LogicalSize, currentMonitor, primaryMonitor } from '@tauri-apps/api/window'

export const MINI_LYRICS_LABEL = 'mini-lyrics'
export const MINI_LYRICS_EVENT = 'mini-player:lyrics'
export const MINI_LYRICS_READY = 'mini-player:lyrics-ready'
export const MINI_SHAPE_EVENT = 'mini-player:shape'
export type MiniLyricsPayload = { text: string; size: number; opacity: number; lineId: string; position: number }
export type MiniLyricsPrefs = { enabled: boolean; position: number; size: number }
type Geometry = { x: number; y: number; width: number; height: number }

let win: WebviewWindow | null = null
let latest: MiniLyricsPayload | null = null
let prefs: MiniLyricsPrefs | null = null
let miniHeight = 0
let ready = false
let visible = false
let lastGeometry: Geometry | null = null
let lastPayloadKey = ''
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
    lastPayloadKey = ''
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
      lastPayloadKey = ''
    }
    return
  }
  if (!latest?.text.trim()) {
    if (win && visible) {
      if (ready) await win.emitTo(MINI_LYRICS_LABEL, MINI_LYRICS_EVENT, null)
      await win.hide()
      visible = false
      lastPayloadKey = ''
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
  const payloadKey = `${latest.lineId}|${latest.text}|${latest.size}|${latest.opacity}|${prefs.position}`
  if (payloadKey !== lastPayloadKey) {
    await target.emitTo(MINI_LYRICS_LABEL, MINI_LYRICS_EVENT, latest)
    lastPayloadKey = payloadKey
  }
  if (!visible) {
    await target.setIgnoreCursorEvents(true)
    await target.setAlwaysOnTop(true)
    await target.show()
    visible = true
  }
}
