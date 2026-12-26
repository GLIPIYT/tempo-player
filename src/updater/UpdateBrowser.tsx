import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import {
  Bell, BellRing, Check, ChevronDown, ChevronUp, CircleCheck, EyeOff, FlaskConical, Image,
  ListFilter, Search, Settings, Settings2, X, type LucideIcon,
} from 'lucide-react'
import { SettingsSwitch } from '../components/settings/SettingsControls'
import type { Lang } from '../i18n'
import ReleaseNotes from './ReleaseNotes'
import ReleaseTypeBadge from './ReleaseTypeBadge'
import ReleaseWave from './ReleaseWave'
import { releaseContent, releaseTitle } from './releaseContent'
import { matchesReleaseType, type ReleaseTypeFilter } from './releaseFilter'
import { releaseType } from './releaseType'
import { compareVersions, isPrerelease, latestStableRelease } from './version'
import type { ReleaseInfo } from './service'
import type { UpdatePreferences } from './updatePreferences'
import './updateBrowser.css'

const filters = {
  all: 'All versions', beta: 'Beta releases', major: 'Major releases', average: 'New features',
  minor: 'Improvements', bugfix: 'Fixes',
} as const
const badges = { average: 'New features', major: 'Major update', minor: 'Improvements', bugfix: 'Fixes' }

interface Props {
  releases: ReleaseInfo[]
  currentVersion?: string
  initialVersion: string
  installedVersion?: string
  autoOffer?: boolean
  onDismiss: () => void
  t: (key: string) => string
  language: Lang
  icon: { src: string; filter?: string }
  readPreferences: () => UpdatePreferences
  savePreferences: (preferences: UpdatePreferences) => void
  renderActions: (release: ReleaseInfo, onBusyChange: (busy: boolean) => void) => ReactNode
  children?: ReactNode
  onLinkClick?: (event: MouseEvent) => void
}

function Option({ icon: Icon, label, active, change }: {
  icon: LucideIcon; label: string; active: boolean; change: () => void
}) {
  return <div className="pref">
    <button className="pref-name" tabIndex={-1} onClick={change}><Icon size={16} />{label}</button>
    <SettingsSwitch label={label} checked={active} onClick={change} />
  </div>
}

function releaseItems(releases: ReleaseInfo[], current: string | undefined, lang: Lang) {
  const versions = new Map(releases.map(release => [release.version, release]))
  if (current && !versions.has(current)) {
    versions.set(current, {
      version: current, tag: 'v' + current, name: '', notes: '', publishedAt: '',
      assetName: null, assetUrl: null, assetSize: null,
    })
  }
  const latest = latestStableRelease(releases)?.version
  return [...versions.values()].sort((a, b) => compareVersions(b.version, a.version)).map(release => ({
    release, title: releaseTitle(release, lang), beta: isPrerelease(release),
    latest: release.version === latest, kind: releaseType(release, releases),
  }))
}

type Item = ReturnType<typeof releaseItems>[number]
interface DetailsProps extends Pick<Props, 't' | 'language' | 'onLinkClick'> {
  item: Item
  setLanguage: (language: Lang) => void
  children: ReactNode
}

function Details({ item, t, language, setLanguage, children, onLinkClick }: DetailsProps) {
  const { release, kind, beta, title } = item
  const [poster, setPoster] = useState(false)
  const { banner, plain, sections } = useMemo(() => releaseContent(release.notes), [release.notes])
  const active = sections[language] ? language : sections.ru ? 'ru' : sections.en ? 'en' : undefined
  const markdown = [plain, active && sections[active]].filter(Boolean).join('\n\n')
  const [version, suffix] = release.version.split(/-(.*)/)
  const betaNumber = suffix?.match(/^beta\.?(\d*)$/i)
  const betaLabel = !suffix || betaNumber ? [t('Beta'), betaNumber?.[1]].filter(Boolean).join(' ') : suffix
  return <section className="detail" data-kind={kind} aria-label={t('Release notes')}>
    <div className="headline">
      <ReleaseWave beta={beta} />
      <div className="tagline">
        {beta && <span className="beta"><FlaskConical size={13} />{betaLabel}</span>}
        {kind && <ReleaseTypeBadge type={kind} label={t(badges[kind])} />}
      </div>
      <h2>Tempo {version}</h2>
      {title && <p title={title}>{title}</p>}
    </div>
    <div className="notes-bar"><strong>{t("What's new")}</strong>
      {banner && <button className="poster-toggle" onClick={() => setPoster(!poster)} aria-expanded={poster}>
        <Image size={14} />{t(poster ? 'Hide banner' : 'Banner')}{poster ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
      </button>}
      {sections.ru && sections.en && <div className="lang" role="group" aria-label={t('Release notes language')}>
        {(['ru', 'en'] as const).map(code =>
          <button key={code} aria-pressed={active === code} onClick={() => setLanguage(code)}>{code.toUpperCase()}</button>)}
      </div>}
    </div>
    <article key={active} lang={active} tabIndex={0} onClickCapture={onLinkClick}>
      {poster && banner && <ReleaseNotes markdown={banner} />}
      {markdown ? <ReleaseNotes markdown={markdown} /> : !banner && t('No release notes.')}
    </article>
    {children}
  </section>
}

/** Shared by the real update dialog and the non-installing design preview. */
export default function UpdateBrowser(props: Props) {
  const { t, releases, currentVersion, initialVersion, installedVersion, autoOffer, onDismiss } = props
  const [language, setLanguage] = useState(props.language)
  const [prefs, setPrefs] = useState(props.readPreferences)
  const [chosen, setChosen] = useState(initialVersion)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<ReleaseTypeFilter>('all')
  const [menu, setMenu] = useState<'prefs' | 'types' | null>(null)
  const [busy, setBusy] = useState(false)
  const toolbar = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const gear = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const dialog = useRef<HTMLDivElement>(null)
  const items = useMemo(() => releaseItems(releases, currentVersion, props.language), [releases, currentVersion, props.language])
  const search = query.toLowerCase().trim().replace(/^v(?=\d)/, '')
  const visible = items.filter(({ release, beta, kind, title }) => {
    // Hiding betas concerns the catalogue. Still show an explicit beta
    // notification and the post-install notes for the version just installed.
    const announced = installedVersion === release.version || (autoOffer && initialVersion === release.version)
    if (prefs.hide && beta && !announced) return false
    if (!matchesReleaseType(beta, kind, filter)) return false
    return [release.version, title, release.name, beta ? t('Beta') : '', kind && t(badges[kind])]
      .filter(Boolean).join(' ').toLowerCase().includes(search)
  })
  const selected = visible.find(item => item.release.version === chosen) ?? visible[0]

  function changePref(key: keyof UpdatePreferences) {
    if (busy) return
    const next = { ...prefs, [key]: !prefs[key] }
    if (next.hide && filter === 'beta') setFilter('all')
    setPrefs(next)
    props.savePreferences(next)
  }

  useEffect(() => {
    const before = document.activeElement
    dialog.current?.focus({ preventScroll: true })
    return () => { if (before instanceof HTMLElement) before.focus({ preventScroll: true }) }
  }, [])
  useEffect(() => {
    const row = list.current?.querySelector('[aria-pressed=true]')
    row?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [filter, search, prefs.hide, selected?.release.version])
  useEffect(() => {
    function outside(e: PointerEvent) {
      if (!toolbar.current?.contains(e.target as Node)) setMenu(null)
    }
    function key(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        if (busy) return
        if (menu) { setMenu(null); if (menu === 'prefs') gear.current?.focus() }
        else if (document.activeElement === input.current && query) setQuery('')
        else onDismiss()
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        e.stopPropagation()
        if (!busy) { setMenu(null); input.current?.select() }
      } else if (e.key === 'Tab' && dialog.current) {
        const nodes = dialog.current.querySelectorAll<HTMLElement>('button:not(:disabled):not([tabindex="-1"]), input:enabled, a[href], [tabindex="0"]')
        const first = nodes[0], last = nodes[nodes.length - 1]
        if (e.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) {
          e.preventDefault(); last?.focus()
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault(); first?.focus()
        }
      }
    }
    window.addEventListener('keydown', key, true)
    document.addEventListener('pointerdown', outside)
    return () => { window.removeEventListener('keydown', key, true); document.removeEventListener('pointerdown', outside) }
  }, [menu, query, busy, onDismiss])

  return <div ref={dialog} tabIndex={-1} className="tempo-updates" role="dialog" aria-modal="true" aria-label={t('Updates')}>
    {props.children}
    <header>
      <img src={props.icon.src} style={{ filter: props.icon.filter }} width={30} height={30} alt="" />
      <h1>{t(installedVersion ? 'Update installed' : 'Updates')}</h1>
      {currentVersion && <span className="installed"><CircleCheck size={14} />{t('Installed')} {currentVersion}</span>}
      <button className="icon" aria-label={t('Close dialog')} disabled={busy} onClick={onDismiss}><X size={19} /></button>
    </header>
    <aside aria-label={t('Available versions')}>
      <div ref={toolbar} className="toolbar">
        <div className="search-row">
          <div className="search"><Search size={16} />
            <input ref={input} placeholder={t('Search versions')} aria-label={t('Search versions')} disabled={busy}
              onFocus={() => setMenu(null)} value={query} onChange={e => setQuery(e.target.value)} />
            {query && <button aria-label={t('Clear search')} disabled={busy} onClick={() => { setQuery(''); input.current?.focus() }}><X size={15} /></button>}
          </div>
          <button ref={gear} className="gear icon" onClick={() => setMenu(menu === 'prefs' ? null : 'prefs')} disabled={busy}
            aria-expanded={menu === 'prefs'} aria-label={t('Update settings')} title={t('Update settings')}>
            <Settings size={17} />{prefs.notify && <i />}</button>
        </div>
        {menu === 'prefs' && <section className="options pop" aria-label={t('Update settings')}>
          <div className="options-title"><Settings2 size={16} />{t('Update settings')}</div>
          <Option icon={prefs.notify ? BellRing : Bell} label={t('Notify me about beta releases')}
            active={prefs.notify} change={() => changePref('notify')} />
          <Option icon={EyeOff} label={t('Hide beta releases')} active={prefs.hide} change={() => changePref('hide')} />
        </section>}
        <button className="filter" disabled={busy} onClick={() => setMenu(menu === 'types' ? null : 'types')} aria-expanded={menu === 'types'}>
          <ListFilter size={15} />{t(filters[filter])}<ChevronDown size={14} /><span>{visible.length}</span>
        </button>
        {menu === 'types' && <div className="types pop" role="group" aria-label={t('Filter release type')}>
          {(Object.keys(filters) as ReleaseTypeFilter[]).filter(key => key !== 'beta' || !prefs.hide).map(key =>
            <button key={key} aria-pressed={key === filter} onClick={() => { setFilter(key); setMenu(null) }}>
              {t(filters[key])}{key === filter && <Check size={15} />}</button>)}
        </div>}
      </div>
      <div className="versions" ref={list}>
        {visible.map(({ release, title, kind, beta, latest }) => <button key={release.version} className="version"
          data-kind={kind} aria-pressed={release === selected?.release} disabled={busy}
          onClick={() => { setChosen(release.version); setMenu(null) }}>
          <span className="number">
            <span className="digits">{release.version}</span>
            {!beta && kind && <ReleaseTypeBadge type={kind} label={t(badges[kind])} />}
            {beta && <span className="beta">{t('Beta')}</span>}
            {release.version === currentVersion && <CircleCheck size={14} aria-label={t('Installed')} />}
          </span>
          <span className="release-name">{latest && <span className="newest">{t('Latest')}</span>}{title}</span>
        </button>)}
      </div>
    </aside>
    {selected ? <Details key={selected.release.version} item={selected} t={t} language={language} setLanguage={setLanguage}
      onLinkClick={props.onLinkClick}>
      {props.renderActions(selected.release, value => { setMenu(null); setBusy(value) })}
    </Details> : <section className="release-empty"><Search size={26} /><h2>{t('Version not found')}</h2>
      <button className="release-button" onClick={() => { setQuery(''); setFilter('all') }}>{t('Reset filters')}</button>
    </section>}
  </div>
}
