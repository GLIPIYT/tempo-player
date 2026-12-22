import {
  AudioLines, Captions, ChevronDown, Cloud, EyeOff, FolderOpen, Globe, HardDrive,
  Image, Info, LayoutDashboard, LibraryBig, Music2, Palette, Plug, Power, RefreshCw,
  Search, SlidersHorizontal, Volume2, X,
} from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import { searchSettings, type SettingHit } from './settingsSearch'
import { useT } from '../../i18n'

export const SETTINGS_NAV = [
  {
    id: 'general', label: 'General', Icon: SlidersHorizontal, sections: [
      { id: 'startup', label: 'Startup and system', Icon: Power },
      { id: 'audio', label: 'Sound', Icon: Volume2 },
      { id: 'processing', label: 'Additional processing', Icon: AudioLines },
      { id: 'integrations', label: 'Integrations', Icon: Plug },
      { id: 'soundcloud', label: 'SoundCloud', Icon: Cloud },
    ],
  },
  {
    id: 'appearance', label: 'Appearance', Icon: Palette, sections: [
      { id: 'themes', label: 'Themes and fonts', Icon: Palette },
      { id: 'wallpaper', label: 'Background image', Icon: Image },
      { id: 'player', label: 'Player', Icon: Music2 },
      { id: 'arrangement', label: 'Arrangement', Icon: LayoutDashboard },
      { id: 'lyrics', label: 'Lyrics', Icon: Captions },
      { id: 'visualizers', label: 'Visualizers', Icon: AudioLines },
    ],
  },
  {
    id: 'library', label: 'Library', Icon: LibraryBig, sections: [
      { id: 'folders', label: 'Music folders', Icon: FolderOpen },
      { id: 'hidden', label: 'Hidden tracks', Icon: EyeOff },
    ],
  },
  {
    id: 'storage', label: 'Storage', Icon: HardDrive, sections: [
      { id: 'music-cache', label: 'SoundCloud cache', Icon: HardDrive },
      { id: 'covers-cache', label: 'Cover cache', Icon: Image },
    ],
  },
  {
    id: 'about', label: 'About', Icon: Info, sections: [
      { id: 'updates', label: 'Updates', Icon: RefreshCw },
      { id: 'service-status', label: 'Connectivity', Icon: Globe },
      { id: 'application', label: 'About Tempo', Icon: Info },
    ],
  },
] as const

export type SettingsArea = (typeof SETTINGS_NAV)[number]['id']
export type SettingsSectionId = (typeof SETTINGS_NAV)[number]['sections'][number]['id']

export function SettingsNavigation({ area, expanded, section, onArea, onSection, onSearchChange }: {
  area: SettingsArea
  expanded: boolean
  section: SettingsSectionId | null
  onArea: (area: SettingsArea) => void
  onSection: (section: SettingsSectionId, focusHeading: boolean, match?: SettingHit) => void
  onSearchChange: () => void
}) {
  const t = useT()
  const [query, setQuery] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const hits = useMemo(() => searchSettings(query, t, SETTINGS_NAV), [query, t])
  const cursor = useRef<{ section: SettingsSectionId; index: number } | null>(null)
  const change = (text: string) => {
    cursor.current = null
    setQuery(text)
    onSearchChange()
  }
  const clear = () => { change(''); input.current?.focus() }
  const visit = (id: SettingsSectionId, keyboard: boolean) => {
    const matches = hits?.get(id)
    if (!matches?.length) {
      cursor.current = null
      onSection(id, keyboard)
      return
    }
    const index = cursor.current?.section === id ? (cursor.current.index + 1) % matches.length : 0
    cursor.current = { section: id, index }
    onSection(id, keyboard, matches[index])
  }
  return <>
    <div className="settings-search">
      <Search size={14} aria-hidden="true" />
      <input ref={input} type="text" value={query} autoComplete="off" spellCheck={false}
        placeholder={t('Search')} aria-label={t('Search settings')}
        onChange={event => change(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Escape' && query) { event.stopPropagation(); clear() }
          if (event.key === 'Enter' && hits?.size && !event.nativeEvent.isComposing) {
            const first = hits.keys().next().value
            if (first) visit(first, true)
          }
        }} />
      {query && <button type="button" aria-label={t('Clear search')} onClick={clear}><X size={14} /></button>}
    </div>
    {hits?.size === 0 && <span className="settings-no-matches" role="status">{t('No matches')}</span>}
    <nav className="set-nav" aria-label={t('Settings')}>
      {SETTINGS_NAV.map(({ id, label, Icon, sections }) => {
        const count = sections.reduce((sum, item) => sum + (hits?.get(item.id)?.length ?? 0), 0)
        const first = hits && sections.find(item => hits.has(item.id))
        const open = !!count || (area === id && expanded && !hits?.size)
        return (
          <div key={id} className="set-nav-group">
            <button type="button" className={area === id ? 'set-nav-item is-active' : 'set-nav-item'}
              data-match={count > 0 || undefined}
              onClick={() => {
                if (first) visit(first.id, false)
                else { if (hits) change(''); onArea(id) }
              }} aria-expanded={open}
              aria-controls={`settings-nav-${id}`}>
              <Icon size={16} aria-hidden="true" />
              <span>{t(label)}</span>
              {count > 0 && <b className="settings-hits">{count}</b>}
              <ChevronDown className="set-nav-arrow" size={14} aria-hidden="true" />
            </button>
            <div className="set-nav-children" id={`settings-nav-${id}`} data-expanded={open} aria-hidden={!open}
              ref={element => { if (element) element.inert = !open }}>
              <div className="set-nav-children-clip">
                <div className="set-nav-links">
                  {sections.map((item) => (
                    <button key={item.id} type="button" className="set-nav-child"
                      data-match={hits?.has(item.id) || undefined}
                      title={hits?.get(item.id)?.map(hit => hit.label).join(' · ')}
                      aria-current={section === item.id ? 'location' : undefined}
                      aria-controls={`settings-section-${item.id}`}
                      onClick={event => visit(item.id, event.detail === 0)}>
                      <span>{t(item.label)}</span>
                      {hits?.has(item.id) && <b className="settings-hits">{hits.get(item.id)?.length}</b>}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )
      })}
    </nav>
  </>
}
