import { type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useSettings } from '../../state/settings'
import { visible } from '../../features/arrangement/model'
import { Search, Settings, X } from 'lucide-react'
import { useNav } from '../../state/nav'
import { useT } from '../../i18n'
import { searchStore } from '../../utils/searchStore'
import { useSearchQuery } from '../../hooks/useSearchQuery'

export default function TopBar() {
  const { view, navigate } = useNav()
  const t = useT()
  const { settings: { arrangement } } = useSettings()
  const settingsVisible = visible(arrangement, 'blocks').some(group =>
    (group === 'personal' || group === 'navigation') && visible(arrangement, group).includes('settings'))
  const value = useSearchQuery()

  const goToSearch = () => {
    if (view.name !== 'search') navigate({ name: 'search' })
  }

  const onChange = (next: string) => {
    // Each search provider already debounces its own requests.
    searchStore.set(next)
    if (next.trim().length > 0) goToSearch()
  }

  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') goToSearch()
  }

  const onClear = () => {
    searchStore.set('')
  }

  return (
    <header className="topbar">
      <div className="topbar-search">
        <Search size={15} className="topbar-search-icon" />
        <input
          id="tempo-catalog-search"
          value={value}
          placeholder={t('Search tracks, albums, artists')}
          spellCheck={false}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={onKeyDown}
        />
        {value ? (
          <button className="icon-btn topbar-clear" onClick={onClear} aria-label={t('Clear search')}>
            <X size={14} />
          </button>
        ) : null}
      </div>
      {!settingsVisible && <button className="icon-btn" title={t('Settings')} aria-label={t('Settings')}
        onClick={() => navigate({name:'settings'})}><Settings size={17}/></button>}
    </header>
  )
}
