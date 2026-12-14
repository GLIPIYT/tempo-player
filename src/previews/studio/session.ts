import { useEffect, useMemo, useReducer, useState } from 'react'
import showcase from '../../../docs/design/changelog-1.5.0/user-showcase.json'
import { tracks, type Song } from '../collection/catalog'
import { useSelection } from '../collection/controls'
import { applyTheme } from '../../theme/engine'
import { defaults, type Layout, type Target, type Key } from './layout'
import { initialQueues, queueReducer } from './queues'

export type { Song }
export type Mode = 'horizontal' | 'floating' | 'vertical'
export type Page = 'music' | 'layout' | 'mini' | 'lyrics'
export type Collection = { kind: Exclude<Target, 'song'>; title: string; image: string; items: Song[] }
export type Menu = { x: number; y: number; target: Collection | Song }
type Editor = { kind: 'edit' | 'player' | 'save'; song: Song }
export const playlists: Collection[] = showcase.playlists.map((p, index) => ({
  kind: 'playlist',
  title: p.name,
  image: p.coverPath,
  items: tracks.filter((_, n) => (n + index) % (index + 2) === 0 || (n === 0 && index < 3)),
}))
export const avatar = '/docs/design/changelog-1.5.0/figures/avatar.jpg'
export const modeNames = { horizontal: 'Горизонтальный', floating: 'Плавающий', vertical: 'Вертикальный' }
export const pages: Record<Page, string> = {
  music: 'Музыка',
  layout: 'Расположение',
  mini: 'Мини-плеер',
  lyrics: 'Лирика',
}
export type Preferences = { title?: string; file?: string; speed?: number; gain?: number }
const lineup = [85, 471, 222, 8219, 251, 89, 93, 407, 8362, 1042]
export const samples = [
  ...lineup.map((id) => tracks.find((t) => t.id === id)!),
  ...tracks.filter((t) => !lineup.includes(t.id)),
]
const layoutKey = 'tempo.preview.studio.layout.v1'
function readLayout(): Layout {
  try {
    const saved = JSON.parse(localStorage.getItem(layoutKey) ?? 'null')
    return saved && Object.keys(defaults).every((group) => Array.isArray(saved[group])) ? saved : defaults
  } catch {
    return defaults
  }
}

export function useSession() {
  const [mode, setMode] = useState<Mode>('floating')
  const [page, setPage] = useState<Page>('music')
  const [area, setArea] = useState<Key>('library')
  const [collection, open] = useState<Collection | null>(null)
  const [menu, setMenu] = useState<Menu | null>(null)
  const [editor, edit] = useState<Editor | null>(null)
  const [layout, arrange] = useState(readLayout)
  const [list, setList] = useState(playlists)
  const [prefs, setPrefs] = useState<Record<number, Preferences>>({})
  const [light, setLight] = useState(false)
  const [wall, setWall] = useState(true)
  const [collapsed, collapse] = useState(false)
  const [width, setWidth] = useState(314)
  const [drawer, setDrawer] = useState(false)
  const [fold, setFold] = useState(false)
  const [wave, setWave] = useState(true)
  const [volume, setVolume] = useState(58)
  const [notice, notify] = useState('')
  const [queues, send] = useReducer(queueReducer, samples.slice(0, 23), initialQueues)
  const q = queues.lists[queues.active]
  const song: Song | undefined = q.items[q.index]
  const likes = useSelection([85, 222, 8362, 8219, 1042, 471])
  const stars = useSelection(['CUPSIZE', 'Валентин Стрыкало', 'дота'])
  const speed = prefs[song?.id]?.speed ?? 1
  const [vinyl, setVinyl] = useState({
    enabled: true,
    ring: true,
    kind: 0,
    height: 65,
    smooth: 54,
    theme: true,
    gradient: true,
    first: '#f69078',
    second: '#a892ff',
    companion: true,
  })
  const [overlay, setOverlay] = useState({
    enabled: true,
    lines: true,
    size: 23,
    opacity: 95,
    position: 1,
    expanded: false,
    synced: true,
  })
  useEffect(() => applyTheme({ kind: 'preset', presetId: light ? 'lilac-light' : 'aurora-gradient' }), [light])
  useEffect(() => {
    try {
      localStorage.setItem(layoutKey, JSON.stringify(layout))
    } catch {
      /* Leave the editor usable when browser storage is unavailable. */
    }
  }, [layout])
  useEffect(() => {
    if (!notice) return
    const id = window.setTimeout(() => notify(''), 2250)
    return () => clearTimeout(id)
  }, [notice])
  useEffect(() => {
    if (!q.playing) return
    const timer = window.setInterval(() => send({ type: 'tick', seconds: 0.5 * speed }), 500)
    return () => clearInterval(timer)
  }, [queues.active, q.index, q.playing, speed])
  const title = (t: Song) => prefs[t.id]?.title || t.title
  const start = (items: Song[], index = 0) => {
    if (items.length) send({ type: 'start', items, index })
  }
  const play = (items: Song[], item: Song) =>
    song?.id === item.id ? send({ type: 'toggle' }) : start(items, items.indexOf(item))
  const navigate = (next: Key, group: Collection | null = null) => {
    setPage('music')
    setArea(next)
    open(group)
  }
  const groups = useMemo(() => {
    const groupBy = (kind: 'artist' | 'album') => {
      const byName = new Map<string, Collection>()
      for (const track of samples) {
        const name = kind === 'artist' ? track.artist : track.album
        if (!name) continue
        const avatar = kind === 'artist' && showcase.artists.find((a) => a.name === name)
        const entry: Collection = byName.get(name) ?? {
          kind,
          title: name,
          image: avatar ? avatar.imagePath : track.image,
          items: [],
        }
        entry.items.push(track)
        byName.set(name, entry)
      }
      return Array.from(byName.values())
    }
    return { artists: groupBy('artist'), albums: groupBy('album'), playlists: list }
  }, [list])
  function related(t: Song, kind: 'artist' | 'album') {
    const key = kind === 'artist' ? 'artists' : 'albums'
    navigate(
      key,
      groups[key].find((group) => group.title === t[kind])
    )
  }
  function changeMode(next: Mode) {
    setDrawer(false)
    setMode(next)
  }
  const showQueue = mode === 'vertical' ? !fold : drawer
  function go(next: Page) {
    setPage(next)
    if (next !== 'music') setDrawer(false)
  }
  function toggleQueue() {
    if (mode === 'vertical') return setFold(!fold)
    setDrawer(!drawer)
  }
  function updateTrack(id: number, patch: Preferences) {
    setPrefs((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }))
  }
  return {
    mode,
    changeMode,
    page,
    go,
    area,
    collection,
    navigate,
    groups,
    related,
    menu,
    setMenu,
    editor,
    edit,
    layout,
    arrange,
    light,
    setLight,
    wall,
    setWall,
    collapsed,
    collapse,
    width,
    setWidth,
    fold,
    setFold,
    showQueue,
    toggleQueue,
    wave,
    setWave,
    queues,
    q,
    song,
    send,
    prefs,
    updateTrack,
    speed,
    title,
    start,
    play,
    likes,
    stars,
    volume,
    setVolume,
    notice,
    notify,
    vinyl,
    setVinyl,
    overlay,
    setOverlay,
    list,
    setList,
  }
}
export type Studio = ReturnType<typeof useSession>
export type Props = { s: Studio }
