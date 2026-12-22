import {
  AudioLines,
  CircleUserRound,
  Disc3,
  Files,
  FolderHeart,
  Heart,
  House,
  LibraryBig,
  ListEnd,
  ListMusic,
  ListPlus,
  ListStart,
  MicVocal,
  MonitorPlay,
  Music2,
  PanelLeftClose,
  PencilLine,
  Play,
  Repeat,
  Search,
  Settings2,
  Shuffle,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Star,
  Volume2,
  type LucideIcon,
} from 'lucide-react'

export const labels = {
  home: 'Главная',
  library: 'Библиотека',
  albums: 'Альбомы',
  artists: 'Исполнители',
  playlists: 'Плейлисты',
  favorites: 'Избранное',
  likes: 'Лайки',
  account: 'Профиль',
  settings: 'Настройки',
  collapse: 'Свернуть панель',
  navigation: 'Навигация',
  pinned: 'Закреплённые плейлисты',
  personal: 'Профиль и настройки',
  play: 'Воспроизвести',
  prev: 'Предыдущий трек',
  next: 'Следующий трек',
  shuffle: 'Перемешать',
  repeat: 'Повтор трека',
  heart: 'Лайк',
  speed: 'Скорость',
  volume: 'Громкость',
  lyrics: 'Текст песни',
  queue: 'Очередь',
  mini: 'Мини-плеер',
  wave: 'Волновой индикатор',
  player: 'Настройки трека',
  edit: 'Изменить трек',
  add: 'Добавить в очередь',
  after: 'Играть следующим',
  save: 'Добавить в плейлист',
  artist: 'Перейти к исполнителю',
  album: 'Перейти к альбому',
  open: 'Открыть',
  all: 'Воспроизвести все',
  star: 'В избранное',
  search: 'Найти трек',
  file: 'Заменить файл',
}
export type Key = keyof typeof labels
export const icons: Record<Key, LucideIcon> = {
  home: House,
  library: LibraryBig,
  albums: Disc3,
  artists: MicVocal,
  playlists: ListMusic,
  favorites: Star,
  likes: Heart,
  account: CircleUserRound,
  settings: Settings2,
  collapse: PanelLeftClose,
  navigation: LibraryBig,
  pinned: FolderHeart,
  personal: CircleUserRound,
  play: Play,
  prev: SkipBack,
  next: SkipForward,
  shuffle: Shuffle,
  repeat: Repeat,
  heart: Heart,
  speed: SlidersHorizontal,
  volume: Volume2,
  lyrics: MicVocal,
  queue: ListMusic,
  mini: MonitorPlay,
  wave: AudioLines,
  player: SlidersHorizontal,
  edit: PencilLine,
  add: ListEnd,
  after: ListStart,
  save: ListPlus,
  artist: MicVocal,
  album: Disc3,
  open: Music2,
  all: Play,
  star: Star,
  search: Search,
  file: Files,
}
export const groupNames = {
  left: 'У трека',
  transport: 'Воспроизведение',
  right: 'Инструменты',
  blocks: 'Блоки',
  navigation: 'Навигация',
  personal: 'Профиль и настройки',
  song: 'Трек',
  playlist: 'Плейлист',
  album: 'Альбом',
  artist: 'Исполнитель',
}
export type Group = keyof typeof groupNames
export type Target = 'song' | 'playlist' | 'album' | 'artist'
export const playerGroups: Group[] = ['left', 'transport', 'right']
export const sideGroups: Group[] = ['navigation', 'personal']
export const targets: Target[] = ['song', 'playlist', 'album', 'artist']
export type Entry = { key: Key; hidden: boolean }
export type Layout = Record<Group, Entry[]>

const entries = (...keys: Key[]) => keys.map((key) => ({ key, hidden: false }))
export const defaults: Layout = {
  left: entries('heart'),
  transport: entries('shuffle', 'prev', 'play', 'next', 'repeat'),
  right: [
    ...entries('speed', 'volume', 'lyrics', 'queue'),
    { key: 'mini', hidden: true },
    { key: 'wave', hidden: true },
  ],
  blocks: entries('navigation', 'pinned', 'personal'),
  navigation: entries('home', 'library', 'albums', 'artists', 'playlists', 'likes'),
  personal: entries('account', 'settings', 'collapse'),
  song: entries('heart', 'play', 'after', 'add', 'save', 'player', 'artist', 'album', 'edit'),
  playlist: entries('open', 'all', 'shuffle', 'add', 'star'),
  album: entries('open', 'all', 'add', 'artist', 'star'),
  artist: entries('open', 'all', 'star', 'shuffle', 'add'),
}
export const visible = (layout: Layout, group: Group) => layout[group].filter((e) => !e.hidden).map((e) => e.key)

export function move(layout: Layout, from: Group, key: Key, to: Group, at: number) {
  if (from !== to && ![playerGroups, sideGroups].some((list) => list.includes(from) && list.includes(to))) return layout
  const source = [...layout[from]]
  const index = source.findIndex((item) => item.key === key)
  if (index < 0) return layout
  const [entry] = source.splice(index, 1)
  const dest = from === to ? source : [...layout[to]]
  dest.splice(Math.max(0, at), 0, entry)
  return { ...layout, [from]: source, [to]: dest }
}

export function toggleEntry(layout: Layout, group: Group, key: Key) {
  return { ...layout, [group]: layout[group].map((e) => (e.key === key ? { ...e, hidden: !e.hidden } : e)) }
}
