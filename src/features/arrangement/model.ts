export const actionLabels = {
  home: 'Home',
  library: 'Library',
  albums: 'Albums',
  artists: 'Artists',
  playlists: 'Playlists',
  likes: 'Likes',
  account: 'Profile',
  settings: 'Settings',
  collapse: 'Collapse sidebar',
  navigation: 'Navigation',
  pinned: 'Favorites',
  personal: 'Profile and settings',
  shuffle: 'Shuffle',
  prev: 'Previous track',
  play: 'Play',
  next: 'Next track',
  repeat: 'Repeat',
  heart: 'Like',
  dislike: 'Dislike in My flow',
  speed: 'Playback speed and equalizer',
  volume: 'Volume',
  radio: 'Radio',
  lyrics: 'Lyrics',
  queue: 'Queue',
  mini: 'Floating mini player',
  waveform: 'Waveform progress bar',
  after: 'Play next',
  add: 'Add to queue',
  save: 'Add to playlist',
  player: 'Track settings',
  edit: 'Edit track',
  artist: 'Go to artist',
  album: 'Go to album',
  reveal: 'Show in Explorer',
  hide: 'Remove from library',
  up: 'Move up',
  down: 'Move down',
  remove: 'Remove from playlist',
  cache: 'Download to cache',
  copyArtist: 'Copy artist',
  title: 'Copy title',
  external: 'Open in browser',
  open: 'Open',
  favorite: 'Add to favorites',
  rename: 'Rename',
  export: 'Export playlist (m3u8)',
  delete: 'Delete playlist',
  copy: 'Copy name',
  download: 'Save to library',
} as const
export type ActionId = keyof typeof actionLabels
export const groupNames = {
  left: 'By the track',
  transport: 'Playback controls',
  right: 'Tools',
  blocks: 'Blocks',
  navigation: 'Navigation',
  personal: 'Profile and settings',
  song: 'Track',
  playlist: 'Playlist',
  album: 'Album',
  artist: 'Artist',
}
export type Group = keyof typeof groupNames
export type Target = 'song' | 'playlist' | 'album' | 'artist'
export const playerGroups: Group[] = ['left', 'transport', 'right']
export const sideGroups: Group[] = ['navigation', 'personal']
export const targets: Target[] = ['song', 'playlist', 'album', 'artist']
export type Entry = { key: ActionId; hidden: boolean }
export type Layout = Record<Group, Entry[]>
const entries = (...keys: ActionId[]) => keys.map((key) => ({ key, hidden: false }))
const extra = (...keys: ActionId[]) => keys.map((key) => ({ key, hidden: true }))

export const defaultLayout: Layout = {
  left: entries('heart'),
  transport: entries('shuffle', 'prev', 'play', 'next', 'repeat'),
  right: [...entries('speed', 'volume', 'radio', 'lyrics', 'queue'), ...extra('mini', 'waveform')],
  blocks: entries('navigation', 'pinned', 'personal'),
  navigation: entries('home', 'library', 'albums', 'artists', 'playlists', 'likes'),
  personal: entries('account', 'settings', 'collapse'),
  song: entries(
    'heart',
    'dislike',
    'up',
    'down',
    'remove',
    'play',
    'after',
    'add',
    'save',
    'player',
    'artist',
    'album',
    'edit',
    'reveal',
    'cache',
    'copyArtist',
    'title',
    'external',
    'hide'
  ),
  playlist: entries('open', 'play', 'favorite', 'rename', 'export', 'cache', 'download', 'copy', 'external', 'delete'),
  album: entries('open', 'play', 'favorite', 'cache', 'download', 'copy', 'external'),
  artist: entries('open', 'play', 'favorite', 'cache', 'download', 'copy', 'external'),
}
export const visible = (layout: Layout, group: Group) => layout[group].filter((e) => !e.hidden).map((e) => e.key)
const families: Group[][] = [playerGroups, sideGroups, ['blocks'], ...targets.map((id): Group[] => [id])]

// Restore only known actions, once in each independent surface. New defaults
// must not resurrect items that were moved to another column.
export function normalizeLayout(value: unknown): Layout {
  if (!value || typeof value !== 'object') return defaultLayout
  const saved = value as Partial<Layout>
  const next = {} as Layout
  for (const family of families) {
    const missing = new Set(family.flatMap((group) => defaultLayout[group].map((item) => item.key)))
    for (const group of family) {
      const rows = saved[group]
      next[group] = []
      if (Array.isArray(rows)) {
        for (const row of rows) {
          if (row && missing.delete(row.key)) next[group].push({ key: row.key, hidden: row.hidden === true })
        }
      }
    }
    for (const group of family) {
      if (group === 'song' && missing.has('dislike')) {
        const heart = next.song.findIndex(row => row.key === 'heart')
        if (heart >= 0) {
          next.song.splice(heart + 1, 0, { key: 'dislike', hidden: false })
          missing.delete('dislike')
        }
      }
      next[group].push(...defaultLayout[group].filter((row) => missing.has(row.key)))
    }
  }
  return next
}

export function move(layout: Layout, from: Group, key: ActionId, to: Group, index: number): Layout {
  if (!families.some((groups) => groups.includes(from) && groups.includes(to))) return layout
  const source = [...layout[from]]
  const current = source.findIndex((row) => row.key === key)
  if (current < 0) return layout
  const [entry] = source.splice(current, 1)
  const dest = from === to ? source : [...layout[to]]
  dest.splice(Math.max(0, index), 0, entry)
  return { ...layout, [from]: source, [to]: dest }
}

export function toggleEntry(layout: Layout, group: Group, key: ActionId) {
  return { ...layout, [group]: layout[group].map((e) => (e.key === key ? { ...e, hidden: !e.hidden } : e)) }
}

export function menuAction(target: Target, id: string) {
  if (id === 'fav') return 'favorite'
  if (target === 'song' && id === 'artist') return 'copyArtist'
  if (target === 'song' && id === 'open') return 'external'
  if (target !== 'song' && id === 'save') return 'download'
  return id
}
