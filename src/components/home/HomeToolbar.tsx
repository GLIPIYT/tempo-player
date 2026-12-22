import { useEffect, useState } from 'react'
import { FolderPlus, UserRound } from 'lucide-react'
import { convertFileSrc } from '@tauri-apps/api/core'
import { api } from '../../api/client'
import { useSettings } from '../../state/settings'
import { useT } from '../../i18n'
import { SearchBox } from '../library/CatalogControls'
import '../common/collectionDesign.css'
import { HomeTrackRows, type RowActions } from './HomeTrackRows'
import type { Track } from '../../types/models'

interface Props extends RowActions {
  onSearch: (active: boolean) => void
  busy: boolean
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

export default function HomeToolbar({ busy, add, onSearch, ...actions }: Props) {
  const t = useT()
  const { settings: { profile } } = useSettings()
  const [query, setQuery] = useState('')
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
        <div className="home-greeting-copy">
          <h1 className="hero-title">{t(greeting())}{profile.nickname ? ', ' + profile.nickname : ''}</h1>
          <p>{t('See what we’ve picked for you')}</p>
        </div>
      </div>
      <div className="home-actions" onKeyDown={event => {
        if (event.key === 'Escape' && query) { event.stopPropagation(); change('') }
      }}>
        <button type="button" className="tool" title={t('Add folder')} aria-label={t('Add folder')}
          disabled={busy} onClick={add}><FolderPlus size={19} /></button>
        <SearchBox label={t('Search tracks')} clearLabel={t('Clear search')} value={query} onChange={change} />
      </div>
    </div>
    {query.trim() && <Results key={query.trim()} query={query.trim()} {...actions} />}
  </>
}
