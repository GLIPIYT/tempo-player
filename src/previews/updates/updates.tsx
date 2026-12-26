import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ArrowDownToLine, Bell, BellRing, Check, ChevronDown, ChevronUp, CircleCheck, EyeOff, FlaskConical,
  Image, ListFilter, Moon, Search, Settings2, Settings, Sun, X, type LucideIcon,
} from 'lucide-react'
import { SettingsSwitch } from '../../components/settings/SettingsControls'
import ReleaseNotes from '../../updater/ReleaseNotes'
import type { ReleaseTypeFilter } from '../../updater/releaseFilter'
import { compareVersions } from '../../updater/version'
import { body, installed, releases, type PreviewRelease } from './releases'
import './updates.css'

const filters: Record<ReleaseTypeFilter, string> = {
  all: 'Все версии', beta: 'Бета-версии', major: 'Крупные обновления', average: 'Новые функции',
  minor: 'Небольшие обновления', bugfix: 'Исправления',
}
const badges = { average: 'Новые функции', major: 'Крупное обновление', minor: 'Улучшения', bugfix: 'Исправления' }
const prefKey = 'tempo.preview.updates.v1'
function loadPrefs() {
  try {
    const data = JSON.parse(localStorage.getItem(prefKey) ?? '{}')
    return { hide: data.hide === true, notify: data.notify === true }
  } catch { return { hide: false, notify: false } }
}
function Option({ icon: Icon, label, active, change }: {
  icon: LucideIcon; label: string; active: boolean; change: () => void
}) {
  return <div className="pref">
    <button className="pref-name" tabIndex={-1} onClick={change}><Icon size={16} />{label}</button>
    <SettingsSwitch label={label} checked={active} onClick={change} />
  </div>
}

function Pulse() {
  return <svg className="pulse" viewBox="0 0 310 96" aria-hidden="true">
    <defs>
      <linearGradient id="tint" x1="0" x2="1" y1=".3" y2=".65">
        <stop stopColor="var(--a)" stopOpacity="0" /><stop offset=".43" stopColor="var(--a)" />
        <stop offset=".73" stopColor="var(--b)" /><stop offset="1" stopColor="var(--b)" stopOpacity=".05" />
      </linearGradient>
    </defs>
    <g fill="url(#tint)">
      {Array.from({ length: 49 }, (_, i) => {
        const bell = (center: number, width: number) => Math.exp(-(((i - center) / width) ** 2))
        const size = 3 + (17 * bell(12, 4) + 32 * bell(21, 2.7) + 83 * bell(28, 4)
          + 45 * bell(35, 3) + 19 * bell(42, 3)) * (.72 + Math.sin(i * 2.12) * .28)
        return <rect key={i} x={i * 6.4} y={48 - size / 2} width="3.6" height={size} rx="1.8"
          style={{ animationDelay: -i * .27 + 's' }} />
      })}
    </g>
  </svg>
}

function Details({ release, close, language, setLanguage }: {
  release: PreviewRelease; close: () => void; language: 'ru' | 'en'; setLanguage: (lang: 'ru' | 'en') => void
}) {
  const [poster, setPoster] = useState(false)
  const [progress, setProgress] = useState<number | null>(null)
  const [skipped, setSkipped] = useState(false)
  const busy = progress !== null && progress < 100
  const difference = compareVersions(release.version, installed)
  const [version, beta] = release.version.split('-')
  useEffect(() => {
    if (!busy) return
    const handle = window.setInterval(() => setProgress(n => Math.min(100, (n ?? 0) + 2)), 54)
    return () => window.clearInterval(handle)
  }, [busy])
  function openLink(event: MouseEvent) {
    // The production renderer uses a Tauri opener. Preview links are regular browser links.
    const link = (event.target as Element).closest('a')
    if (!link) return
    event.preventDefault()
    event.stopPropagation()
    window.open(link.href, '_blank', 'noopener,noreferrer')
  }
  return <section className="detail" aria-label="Описание версии">
    <div className="headline">
      <Pulse />
      <div className="tagline">
        {beta && <span className="beta"><FlaskConical size={13} />{beta === 'beta2' ? 'Бета 2' : 'Бета'}</span>}
        <span>{badges[release.kind]}</span>
      </div>
      <h2>Tempo {version}</h2>
      <p>{release.name}</p>
    </div>
    <div className="notes-bar"><strong>Что нового</strong>
      {release.poster && <button className="poster-toggle" onClick={() => setPoster(!poster)} aria-expanded={poster}>
        <Image size={14} />{poster ? 'Скрыть баннер' : 'Баннер'}{poster ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
      </button>}
      <div className="lang" role="group" aria-label="Язык описания">{(['ru', 'en'] as const).map(code =>
        <button key={code} aria-pressed={language === code} onClick={() => setLanguage(code)}>{code.toUpperCase()}</button>)}</div>
    </div>
    <article key={language} tabIndex={0} onClickCapture={openLink}>
      {poster && release.poster && <img className="poster" src={release.poster} alt={release.name} />}
      <ReleaseNotes markdown={body(release, language)} />
    </article>
    <footer>
      {difference === 0 ? <><div className="status"><CircleCheck size={16} />Версия установлена</div>
        <button className="btn" onClick={close}>Готово</button></>
        : progress !== null ? <>
          <div className="status" role="status">{busy ? 'Загрузка · ' + progress + '%' : 'Демонстрация завершена'}</div>
          {busy && <progress max={100} value={progress} />}
          <button className="btn" onClick={() => setProgress(null)}>{busy ? 'Отмена' : 'Готово'}</button>
        </> : <>
          {difference > 0 && <button className="skip" onClick={() => setSkipped(!skipped)}>
            {skipped ? 'Отменить пропуск' : 'Пропустить версию'}
          </button>}
          <button className="btn primary" onClick={() => setProgress(0)}><ArrowDownToLine size={16} />
            {difference > 0 ? 'Скачать и установить' : 'Вернуться на ' + version}
          </button>
        </>}
    </footer>
  </section>
}

function Updates() {
  const [open, setOpen] = useState(true)
  const [light, setLight] = useState(false)
  const [language, setLanguage] = useState<'ru' | 'en'>('ru')
  const [prefs, setPrefs] = useState(loadPrefs)
  const [chosen, setChosen] = useState(releases[0].version)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<ReleaseTypeFilter>('all')
  const [menu, setMenu] = useState<'prefs' | 'types' | null>(null)
  const toolbar = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const gear = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const search = query.toLowerCase().trim().replace(/^v(?=\d)/, '')
  const visible = releases.filter(r => !(prefs.hide && r.prerelease)
    && (filter === 'all' || (filter === 'beta' ? r.prerelease : r.kind === filter))
    && (r.version + ' ' + r.name + (r.prerelease ? ' бета' : '')).toLowerCase().includes(search))
  const selected = visible.find(item => item.version === chosen) ?? visible[0]
  function close() { setMenu(null); setOpen(false) }
  function changePref(key: keyof typeof prefs) {
    const next = { ...prefs, [key]: !prefs[key] }
    if (next.hide && filter === 'beta') setFilter('all')
    setPrefs(next)
    try { localStorage.setItem(prefKey, JSON.stringify(next)) } catch { /* Session-only preview. */ }
  }
  useEffect(() => { if (list.current) list.current.scrollTop = 0 }, [filter, search, prefs.hide])
  useEffect(() => {
    function outside(e: PointerEvent) {
      if (!toolbar.current?.contains(e.target as Node)) setMenu(null)
    }
    function key(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        if (menu) { setMenu(null); if (menu === 'prefs') gear.current?.focus() }
        else if (document.activeElement === input.current && query) setQuery('')
        else close()
      } else if (open && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault(); setMenu(null); input.current?.select()
      }
    }
    document.addEventListener('keydown', key)
    document.addEventListener('pointerdown', outside)
    return () => { document.removeEventListener('keydown', key); document.removeEventListener('pointerdown', outside) }
  }, [menu, query, open])

  return <main className={light ? 'light' : ''}>
    <div className="preview-tools">
      <span>Макет</span><button aria-label="Сменить тему" title="Сменить тему" onClick={() => setLight(!light)}>
        {light ? <Moon size={16} /> : <Sun size={16} />}</button>
    </div>
    {!open ? <button className="btn primary" onClick={() => setOpen(true)}>Открыть обновления</button> :
      <div className="updates" role="dialog" aria-labelledby="heading">
        <header><img src="/src-tauri/icons/64x64.png" width={30} height={30} alt="" />
          <h1 id="heading">Обновления</h1>
          <span className="installed"><CircleCheck size={14} />Установлена {installed}</span>
          <button className="icon" aria-label="Закрыть" onClick={close}><X size={19} /></button>
        </header>
        <aside>
          <div ref={toolbar} className="toolbar">
            <div className="search-row">
              <div className="search"><Search size={16} />
                <input ref={input} placeholder="Поиск версий" aria-label="Поиск версий"
                  onFocus={() => setMenu(null)} value={query} onChange={e => setQuery(e.target.value)} />
                {query && <button aria-label="Очистить поиск" onClick={() => { setQuery(''); input.current?.focus() }}><X size={15} /></button>}
              </div>
              <button ref={gear} className="gear icon" onClick={() => setMenu(menu === 'prefs' ? null : 'prefs')}
                aria-expanded={menu === 'prefs'} aria-label="Настройки обновлений" title="Настройки обновлений">
                <Settings size={17} />{prefs.notify && <i />}</button>
            </div>
            {menu === 'prefs' && <section className="options pop" aria-label="Настройки обновлений">
              <div className="options-title"><Settings2 size={16} />Настройки обновлений</div>
              <Option icon={prefs.notify ? BellRing : Bell} label="Уведомлять о бета-версиях"
                active={prefs.notify} change={() => changePref('notify')} />
              <Option icon={EyeOff} label="Скрыть бета-версии" active={prefs.hide} change={() => changePref('hide')} />
            </section>}
            <button className="filter" onClick={() => setMenu(menu === 'types' ? null : 'types')} aria-expanded={menu === 'types'}>
              <ListFilter size={15} />{filters[filter]}<ChevronDown size={14} /><span>{visible.length}</span>
            </button>
            {menu === 'types' && <div className="types pop">
              {(Object.keys(filters) as ReleaseTypeFilter[]).filter(key => key !== 'beta' || !prefs.hide).map(key =>
                <button key={key} aria-pressed={key === filter} onClick={() => { setFilter(key); setMenu(null) }}>
                  {filters[key]}{key === filter && <Check size={15} />}</button>)}
            </div>}
          </div>
          <div className="versions" ref={list} aria-label="Доступные версии">
            {visible.map(item => <button key={item.version} className="version" aria-pressed={item === selected}
              onClick={() => { setChosen(item.version); setMenu(null) }}>
              <span className="number">{item.version}
                {item.prerelease && <span className="beta">Бета</span>}
                {item.version === installed && <CircleCheck size={14} aria-label="Установлена" />}
              </span><span className="name">{item.name}</span>
            </button>)}
          </div>
        </aside>
        {selected ? <Details key={selected.version} release={selected} close={close} language={language} setLanguage={setLanguage} /> :
          <section className="empty"><Search size={26} /><h2>Версия не найдена</h2>
            <button className="btn" onClick={() => { setQuery(''); setFilter('all') }}>Сбросить фильтры</button>
          </section>}
      </div>}
  </main>
}

createRoot(document.getElementById('root')!).render(<Updates />)
