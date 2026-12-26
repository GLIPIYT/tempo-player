import { useEffect, useState, type MouseEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowDownToLine, CircleCheck, History, Moon, ShieldCheck, Sun } from 'lucide-react'
import { ru } from '../../i18n/ru'
import UpdateBrowser from '../../updater/UpdateBrowser'
import type { ReleaseInfo } from '../../updater/service'
import { compareVersions } from '../../updater/version'
import { installed, releases } from './releases'
import './updates.css'

const prefKey = 'tempo.preview.updates.v1'
function loadPrefs() {
  try {
    const data = JSON.parse(localStorage.getItem(prefKey) ?? '{}')
    return { hide: data.hide === true, notify: data.notify === true }
  } catch { return { hide: false, notify: false } }
}
function DemoActions({ release, close }: { release: ReleaseInfo; close: () => void }) {
  const [progress, setProgress] = useState<number | null>(null)
  const [confirm, setConfirm] = useState(false)
  const [skipped, setSkipped] = useState(false)
  const busy = progress !== null && progress < 100
  const difference = compareVersions(release.version, installed)
  useEffect(() => {
    if (!busy) return
    const handle = window.setInterval(() => setProgress(n => Math.min(100, (n ?? 0) + 2)), 54)
    return () => window.clearInterval(handle)
  }, [busy])
  return (
    <footer className={confirm ? 'confirm' : undefined}>
      {difference === 0 ? <><div className="status"><CircleCheck size={16} />Версия установлена</div>
        <button className="release-button" onClick={close}>Готово</button></>
        : confirm ? <>
          <div className="status" role="status"><ShieldCheck size={18} />
            <span>Перед откатом Tempo сохранит настройки и библиотеку.</span>
          </div>
          <button className="skip" onClick={() => setConfirm(false)}>Отмена</button>
          <button className="release-button primary" onClick={() => { setConfirm(false); setProgress(0) }}>Подтвердить откат</button>
        </> : progress !== null ? <>
          <div className="status" role="status">{busy ? 'Загрузка · ' + progress + '%' : 'Демонстрация завершена'}</div>
          {busy && <progress max={100} value={progress} />}
          <button className="release-button" onClick={() => setProgress(null)}>{busy ? 'Отмена' : 'Готово'}</button>
        </> : <>
          {difference > 0 && <button className="skip" onClick={() => setSkipped(!skipped)}>
            {skipped ? 'Отменить пропуск' : 'Пропустить версию'}
          </button>}
          {difference > 0
            ? <button className="release-button primary" onClick={() => setProgress(0)}><ArrowDownToLine size={16} />Скачать и установить</button>
            : <button className="release-button primary" onClick={() => setConfirm(true)}><History size={16} />Откатиться на {release.version}</button>}
        </>}
    </footer>
  )
}

function openLink(event: MouseEvent) {
  const link = (event.target as Element).closest('a')
  if (!link) return
  event.preventDefault()
  event.stopPropagation()
  window.open(link.href, '_blank', 'noopener,noreferrer')
}

function Updates() {
  const [open, setOpen] = useState(true)
  const [light, setLight] = useState(false)
  const close = () => setOpen(false)
  return <main className={light ? 'preview-light' : ''}>
    <div className="preview-tools">
      <span>Макет</span><button aria-label="Сменить тему" title="Сменить тему" onClick={() => setLight(!light)}>
        {light ? <Moon size={16} /> : <Sun size={16} />}</button>
    </div>
    {!open ? <button className="preview-open" onClick={() => setOpen(true)}>Открыть обновления</button> :
      <UpdateBrowser t={key => ru[key] ?? key} language="ru" icon={{ src: '/src-tauri/icons/64x64.png' }}
        currentVersion={installed} initialVersion={releases[0].version} releases={releases}
        readPreferences={loadPrefs} savePreferences={prefs => {
          try { localStorage.setItem(prefKey, JSON.stringify(prefs)) } catch { /* Session-only preview. */ }
        }}
        onDismiss={close} onLinkClick={openLink} renderActions={item => <DemoActions release={item} close={close} />} />}
  </main>
}

createRoot(document.getElementById('root')!).render(<Updates />)
