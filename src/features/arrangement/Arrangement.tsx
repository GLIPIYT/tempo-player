import { useEffect, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  AudioLines,
  CircleUserRound,
  Copy,
  Disc3,
  Download,
  Ellipsis,
  Eye,
  EyeOff,
  FileDown,
  FolderHeart,
  FolderOpen,
  GripVertical,
  Heart,
  ThumbsDown,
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
  Radio,
  Repeat,
  RotateCcw,
  Settings2,
  Shuffle,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Star,
  Trash2,
  Volume2,
  type LucideIcon,
} from 'lucide-react'
import { useT } from '../../i18n'
import { useSettings } from '../../state/settings'
import { useSettingTarget } from '../../components/settings/SettingsSection'
import { Segmented } from '../../components/settings/SettingsControls'
import {
  defaultLayout,
  actionLabels,
  groupNames,
  move,
  toggleEntry,
  playerGroups,
  sideGroups,
  targets,
  visible,
  type ActionId,
  type Group,
  type Target,
} from './model'
import './arrangement.css'

const icons: Record<ActionId, LucideIcon> = {
  home: House,
  library: LibraryBig,
  albums: Disc3,
  artists: MicVocal,
  playlists: ListMusic,
  likes: Heart,
  account: CircleUserRound,
  settings: Settings2,
  collapse: PanelLeftClose,
  navigation: LibraryBig,
  pinned: FolderHeart,
  personal: CircleUserRound,
  shuffle: Shuffle,
  prev: SkipBack,
  play: Play,
  next: SkipForward,
  repeat: Repeat,
  heart: Heart,
  dislike: ThumbsDown,
  speed: SlidersHorizontal,
  volume: Volume2,
  radio: Radio,
  lyrics: MicVocal,
  queue: ListMusic,
  mini: MonitorPlay,
  waveform: AudioLines,
  after: ListStart,
  add: ListEnd,
  save: ListPlus,
  player: SlidersHorizontal,
  edit: PencilLine,
  artist: MicVocal,
  album: Disc3,
  reveal: FolderOpen,
  hide: Trash2,
  up: ArrowUp,
  down: ArrowDown,
  remove: Trash2,
  cache: Download,
  copyArtist: Copy,
  title: Copy,
  external: ArrowUpRight,
  open: Music2,
  favorite: Star,
  rename: PencilLine,
  export: FileDown,
  delete: Trash2,
  copy: Copy,
  download: Download,
}

const sections = { player: 'Player', sidebar: 'Sidebar', menu: 'Context menus' }
const descriptions = {
  player: 'Drag controls here or on the player. Right-click a player control to hide it.',
  sidebar: 'Move whole blocks or individual buttons. Use the eye to hide an item.',
  menu: 'Only actions available for the selected item appear in its menu.',
}

export default function Arrangement() {
  const {
    settings: { arrangement: layout },
    update,
  } = useSettings()
  const [section, select] = useState<keyof typeof sections>('player')
  const hit = useSettingTarget()
  useEffect(() => {
    if (hit?.field === 'Sidebar') select('sidebar')
    if (hit?.field === 'Player') select('player')
    if (hit?.field === 'Context menus') select('menu')
  }, [hit])
  const [target, pick] = useState<Target>('song')
  const t = useT()
  const groups: Group[] =
    section === 'player' ? playerGroups : section === 'sidebar' ? ['blocks', ...sideGroups] : [target]
  const save = (arrangement: typeof layout) => update({ arrangement })
  const reset = () => {
    const next = { ...layout }
    groups.forEach((group) => {
      next[group] = defaultLayout[group]
    })
    save(next)
  }
  // Use pointer capture so native file drops in the Tauri window do not intercept ordering.
  useEffect(() => {
    const player = section === 'player'
    document.documentElement.classList.toggle('editing-player', player)
    const rowSelector = player ? '[data-arrange-item]' : '.arrange-row'
    const hide = (e: MouseEvent) => {
      const row = (e.target as Element).closest<HTMLElement>('.playerbar [data-arrange-item]')
      if (!player || !row) return
      e.preventDefault()
      update({ arrangement: toggleEntry(layout, row.dataset.group as Group, row.dataset.arrangeItem as ActionId) })
    }
    let cleanup = () => {}
    const start = (e: PointerEvent) => {
      if (e.button !== 0 || !e.isPrimary) return
      const el = e.target as Element
      const row = el.closest<HTMLElement>(rowSelector)
      if (!row || el.closest('.arrange-row button,input,.pb-speed-menu,.pb-vol-pop')) return
      const from = row.dataset.group as Group,
        key = row.dataset.arrangeItem as ActionId
      if (!from || !key) return
      let dragging = false,
        dest: HTMLElement | null = null
      const mark = (next: HTMLElement | null) => {
        if (dest === next) return
        dest?.removeAttribute('data-placement')
        dest = next
        dest?.setAttribute('data-placement', 'over')
      }
      const slide = (p: PointerEvent) => {
        if (p.pointerId !== e.pointerId) return
        if (!dragging && Math.hypot(p.clientX - e.clientX, p.clientY - e.clientY) < 5) return
        if (!dragging) {
          dragging = true
          row.dataset.dragging = 'true'
          row.setPointerCapture(p.pointerId)
        }
        const hit = document.elementFromPoint(p.clientX, p.clientY)
        const target = hit?.closest<HTMLElement>('[data-arrange-item],[data-arrange-drop]') ?? null
        mark(target === row ? null : target)
      }
      const preventClick = (click: MouseEvent) => {
        click.preventDefault()
        click.stopPropagation()
      }
      const stop = (p: PointerEvent) => {
        if (p.pointerId !== e.pointerId) return
        const to = dest?.dataset.group as Group | undefined
        const item = dest?.dataset.arrangeItem
        cleanup()
        if (!dragging || p.type !== 'pointerup') return
        window.addEventListener('click', preventClick, { capture: true, once: true })
        setTimeout(() => window.removeEventListener('click', preventClick, true), 0)
        if (to)
          update({
            arrangement: move(
              layout,
              from,
              key,
              to,
              item ? layout[to].findIndex((x) => x.key === item) : layout[to].length
            ),
          })
      }
      cleanup = () => {
        mark(null)
        delete row.dataset.dragging
        window.removeEventListener('pointermove', slide)
        window.removeEventListener('pointerup', stop)
        window.removeEventListener('pointercancel', stop)
        window.removeEventListener('blur', cleanup)
      }
      window.addEventListener('pointermove', slide)
      window.addEventListener('pointerup', stop)
      window.addEventListener('pointercancel', stop)
      window.addEventListener('blur', cleanup)
    }
    window.addEventListener('pointerdown', start)
    window.addEventListener('contextmenu', hide)
    return () => {
      cleanup()
      window.removeEventListener('pointerdown', start)
      window.removeEventListener('contextmenu', hide)
      document.documentElement.classList.remove('editing-player')
    }
  }, [layout, section, update])
  return (
    <div className="arrange">
      <div className="arrange-top">
        <Segmented
          value={section}
          options={Object.entries(sections).map(([v, label]) => ({
            value: v as keyof typeof sections,
            label: t(label),
          }))}
          onChange={select}
        />
        <button className="btn" onClick={reset}>
          <RotateCcw size={14} />
          {t('Reset section')}
        </button>
      </div>
      <div className="set-note">{t(descriptions[section])}</div>
      {section === 'menu' && (
        <Segmented
          value={target}
          options={targets.map((value) => ({ value, label: t(groupNames[value]) }))}
          onChange={pick}
        />
      )}
      <div className="arrange-columns">
        {groups.map((group) => (
          <section key={group} data-arrange-drop="" data-group={group}>
            <h4>
              {t(groupNames[group])}
              <small>{visible(layout, group).length}</small>
            </h4>
            {layout[group].map(({ key, hidden }, i) => {
              const Icon = icons[key]
              const label = t(actionLabels[key])
              return (
                <div key={key} className="arrange-row" data-arrange-item={key} data-group={group} data-hidden={hidden}>
                  <GripVertical size={14} />
                  <Icon size={15} />
                  <span title={label}>{label}</span>
                  <div>
                    {[-1, 1].map((d) => (
                      <button
                        key={d}
                        disabled={!layout[group][i + d]}
                        className="icon-btn"
                        title={t(d < 0 ? 'Move up' : 'Move down')}
                        onClick={() => save(move(layout, group, key, group, i + d))}
                      >
                        {d < 0 ? <ArrowUp size={13} /> : <ArrowDown size={13} />}
                      </button>
                    ))}
                  </div>
                  <button
                    className="icon-btn"
                    aria-label={t(hidden ? 'Show' : 'Hide') + ' · ' + label}
                    onClick={() => save(toggleEntry(layout, group, key))}
                  >
                    {hidden ? <EyeOff size={15} /> : <Eye size={15} />}
                  </button>
                </div>
              )
            })}
            {!layout[group].length && <div className="arrange-empty">{t('Drop a button here')}</div>}
          </section>
        ))}
        {section === 'menu' && (
          <div className="arrange-example">
            <h4>
              <Ellipsis size={15} />
              {t('Menu preview')}
            </h4>
            {visible(layout, target).map((key) => {
              const Icon = icons[key]
              return (
                <div key={key}>
                  <Icon size={14} />
                  {t(actionLabels[key])}
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
