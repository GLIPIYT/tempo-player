import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { FolderPlus, RefreshCw, SlidersHorizontal, UserRound } from 'lucide-react'
import { convertFileSrc } from '@tauri-apps/api/core'
import { api } from '../../api/client'
import { useSettings } from '../../state/settings'
import { useT } from '../../i18n'
import { Icon, SearchBox } from '../library/CatalogControls'
import '../common/collectionDesign.css'
import { SettingsSwitch } from '../settings/SettingsControls'
import Modal from '../common/Modal'
import { HomeTrackRows, type RowActions } from './HomeTrackRows'
import type { Track } from '../../types/models'

const viewKey = 'tempo.home.view.v1'
type HomeView = { motion: boolean; compact: boolean }

export function useHomeView() {
  const [view, set] = useState<HomeView>(() => {
    try {
      const prefs = JSON.parse(localStorage.getItem(viewKey) || '{}')
      return { motion: prefs.motion !== false, compact: prefs.compact === true }
    } catch { return { motion: true, compact: false } }
  })
  function update(patch: Partial<HomeView>) {
    const next = { ...view, ...patch }
    set(next)
    try { localStorage.setItem(viewKey, JSON.stringify(next)) } catch { /* Session-only when storage is disabled. */ }
  }
  return { view, update }
}

interface Props extends RowActions, ReturnType<typeof useHomeView> {
  onSearch: (active: boolean) => void
  busy: boolean
  scanning: boolean
  add: () => void
}

function greeting() {
  const hour = new Date().getHours()
  if (hour < 5 || hour >= 23) return 'Good night'
  if (hour < 12) return 'Good morning'
  return hour < 18 ? 'Good afternoon' : 'Good evening'
}

function Results({ query, ...actions }: { query: string } & RowActions) {
  const t = useT()
  const [data, set] = useState<{ tracks: Track[]; error?: string }>()
  useEffect(() => {
    let cancelled = false
    const handle = window.setTimeout(() => {
      void api.searchAll(query).then(result => {
        if (!cancelled) set({ tracks: result.tracks })
      }).catch(error => {
        if (!cancelled) set({ tracks: [], error: String(error) })
      })
    }, 180)
    return () => { cancelled = true; window.clearTimeout(handle) }
  }, [query])
  if (!data) return <p className="muted">{t('Loading…')}</p>
  if (data.error) return <p className="error-line">{data.error}</p>
  return data.tracks.length ? <HomeTrackRows tracks={data.tracks} {...actions} /> : <p>{t('No tracks found')}</p>
}

export default function HomeToolbar({ view, update, busy, add, scanning, onSearch, ...actions }: Props) {
  const t = useT()
  const { settings: { profile } } = useSettings()
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const change = (value: string) => {
    setQuery(value)
    onSearch(!!value.trim())
  }
  return <>
    <div className="hero">
      <div className="home-greeting">
        <span className="home-avatar" aria-hidden="true">
          {profile.avatarPath ? <img src={convertFileSrc(profile.avatarPath)} alt="" draggable={false} /> : <UserRound size={22} />}
        </span>
        <h1 className="hero-title">{t(greeting())}{profile.nickname ? ', ' + profile.nickname : ''}</h1>
      </div>
      <div className="home-actions" onKeyDown={event => {
        if (event.key === 'Escape' && query) { event.stopPropagation(); change('') }
      }}>
        <SearchBox label={t('Search tracks')} clearLabel={t('Clear search')} value={query} onChange={change} />
        <Icon label={t('Home appearance')} onClick={() => setOpen(true)}><SlidersHorizontal size={17} /></Icon>
      </div>
    </div>
    {open && createPortal(
      <Modal open onClose={() => setOpen(false)} title={t('Home appearance')} className="home-options">
        <div className="set-row"><span>{t('Background motion')}</span>
          <SettingsSwitch label={t('Background motion')} checked={view.motion} onClick={() => update({ motion: !view.motion })} />
        </div>
        <div className="set-row"><span>{t('Compact covers')}</span>
          <SettingsSwitch label={t('Compact covers')} checked={view.compact} onClick={() => update({ compact: !view.compact })} />
        </div>
        <div className="home-folder-actions">
          <button className="btn btn-ghost" disabled={busy} onClick={() => { setOpen(false); add() }}>
            <FolderPlus size={15} />{t('Add folder')}
          </button>
          <button className="btn btn-ghost" disabled={busy || scanning} onClick={() => { setOpen(false); void api.rescanLibrary() }}>
            <RefreshCw size={15} className={scanning ? 'spin' : undefined} />{t('Rescan')}
          </button>
        </div>
      </Modal>, document.body)}
    {query.trim() && <Results key={query.trim()} query={query.trim()} {...actions} />}
  </>
}
