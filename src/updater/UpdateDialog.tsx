import { DevProfile } from '../dev-performance/DevProfile'
import { memo, useEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { CircleCheck, Download, History, PackageCheck, ShieldCheck } from 'lucide-react'
import { resolveLang, useT } from '../i18n'
import { resolveBrandIcon } from '../theme/brandIcon'
import UpdateBrowser from './UpdateBrowser'
import { readUpdatePreferences, writeUpdatePreferences } from './updatePreferences'
import { getSettings } from '../state/settings'
import { collectRollbackSettings } from './rollback'
import {
  downloadUpdate,
  discardUpdate,
  formatBytes,
  installUpdate,
  installUpdateWithPendingMarker,
  onDownloadProgress,
  skipVersion,
  skippedVersions,
  unskipVersion,
  type ReleaseInfo,
} from './service'
import { compareVersions } from './version'

interface Props {
  releases: ReleaseInfo[]
  initialVersion: string
  currentVersion?: string
  installedVersion?: string
  autoOffer?: boolean
  onDismiss: () => void
}

type Phase = 'offer' | 'confirm-rollback' | 'downloading' | 'installing' | 'failed'

const CONFETTI_COLORS = ['#ff6b6b', '#ffd166', '#06d6a0', '#48bfe3', '#c77dff']

const ConfettiBurst = memo(function ConfettiBurst({ active }: { active: boolean }) {
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    if (!active || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return

    const start = window.setTimeout(() => setVisible(true), 30)
    const stop = window.setTimeout(() => setVisible(false), 4730)
    return () => {
      window.clearTimeout(start)
      window.clearTimeout(stop)
    }
  }, [active])

  if (!visible) return null
  return (
    <div className="update-confetti is-active" aria-hidden="true">
      {Array.from({ length: 80 }, (_, index) => (
        <i
          key={index}
          style={{
            '--confetti-x': `${(index * 37 + 11) % 100}%`,
            '--confetti-delay': `${(index % 13) * 65}ms`,
            '--confetti-duration': `${2400 + index % 7 * 180}ms`,
            '--confetti-drift': `${(index * 23 % 150) - 75}px`,
            '--confetti-turn': `${index % 2 ? -840 : 720}deg`,
            width: `${5 + index % 5}px`, height: `${8 + index % 7}px`,
            '--confetti-color': CONFETTI_COLORS[index % CONFETTI_COLORS.length],
          } as CSSProperties}
        />
      ))}
    </div>
  )
})

// Remount for every selection. An installer token always belongs to exactly
// one release and survives a retry only while that same release is selected.
function InstallActions({ release, currentVersion, onDismiss, lock }: {
  release: ReleaseInfo
  currentVersion?: string
  onDismiss: () => void
  lock: (busy: boolean) => void
}) {
  const t = useT()
  const [skipped, setSkipped] = useState(() => skippedVersions().includes(release.version))
  const [phase, setPhase] = useState<Phase>('offer')
  const [progress, setProgress] = useState<{ downloaded: number; total: number } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const downloadedToken = useRef<string | null>(null)
  const mounted = useRef(false)
  const progressUnlisten = useRef<(() => void) | null>(null)
  const installerLaunchAttempted = useRef(false)
  const operationRunning = useRef(false)

  const isCurrent = !!currentVersion && compareVersions(currentVersion, release.version) === 0
  const rollback = !!currentVersion && compareVersions(currentVersion, release.version) > 0
  const busy = phase === 'downloading' || phase === 'installing'
  const percent = progress && progress.total > 0
    ? Math.min(100, Math.round((progress.downloaded / progress.total) * 100))
    : null

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      progressUnlisten.current?.()
      progressUnlisten.current = null
      const token = downloadedToken.current
      downloadedToken.current = null
      if (token && !installerLaunchAttempted.current) {
        void discardUpdate(token).catch(() => {})
      }
    }
  }, [])

  const begin = async () => {
    if (operationRunning.current || busy || !release.assetUrl || isCurrent || !currentVersion) return
    if (rollback && phase === 'offer') {
      setPhase('confirm-rollback')
      return
    }
    operationRunning.current = true
    lock(true)
    setError(null)
    let stop: (() => void) | null = null
    let token = downloadedToken.current
    try {
      if (!token) {
        setProgress({ downloaded: 0, total: release.assetSize ?? 0 })
        // Lock closing and version selection before async listener setup begins.
        setPhase('downloading')
        stop = await onDownloadProgress((p) => {
          if (!mounted.current || p.version !== release.version) return
          setProgress({ downloaded: p.downloaded, total: p.total })
        })
        progressUnlisten.current = stop
        if (!mounted.current) return
        token = await downloadUpdate(release.version, rollback)
        downloadedToken.current = token
        if (!mounted.current) {
          downloadedToken.current = null
          await discardUpdate(token).catch(() => {})
          return
        }
      }

      if (!token) throw new Error(t('This release has no Windows installer attached.'))
      const installerToken = token
      const preferences = rollback ? collectRollbackSettings(window.localStorage, getSettings()) : undefined
      setPhase('installing')
      installerLaunchAttempted.current = true
      await installUpdateWithPendingMarker(release.version, () => installUpdate(installerToken, preferences))
    } catch (cause) {
      if (mounted.current) {
        installerLaunchAttempted.current = false
        const message = cause instanceof Error ? cause.message : String(cause)
        setError(message.startsWith('rollback-backup:')
          ? t('Could not create the backup. Rollback stopped.') + ' ' + message.slice('rollback-backup:'.length)
          : message)
        setPhase('failed')
        lock(false)
      }
    } finally {
      if (stop && progressUnlisten.current === stop) {
        progressUnlisten.current = null
        stop()
      }
      operationRunning.current = false
    }
  }

  if (isCurrent || !release.assetUrl || !currentVersion) {
    return <footer>
      <div className="status">{isCurrent
        ? <><CircleCheck size={16} />{t('Version installed')}</>
        : t('This release has no Windows installer attached.')}</div>
      <button className="release-button" onClick={onDismiss}>{t('Done')}</button>
    </footer>
  }
  if (phase === 'confirm-rollback') {
    return <footer className="confirm">
      <div className="status" role="status"><ShieldCheck size={18} />
        <span>{t('Before rollback, Tempo will save your settings and library.')} {t('When you return to this version or newer, your settings will be restored. New likes and playlists will stay.')}</span>
      </div>
      <button className="skip" onClick={() => setPhase('offer')}>{t('Cancel')}</button>
      <button className="release-button primary" onClick={() => void begin()}>{t('Confirm rollback')}</button>
    </footer>
  }
  if (busy) {
    return <footer>
      {phase === 'downloading' ? <div className="download" role="status">
        {t('Downloading…')} {percent === null ? '' : percent + '%'} {progress && formatBytes(progress.downloaded)}
        <progress aria-label={t('Downloading…')} max={100} value={percent ?? undefined} />
      </div> : <div className="status" role="status"><PackageCheck size={16} />
        <span>{rollback ? t('Backing up your profile before rollback…') : t('Starting installer…')} {t('Tempo will close and start again to finish installing.')}</span>
      </div>}
    </footer>
  }
  const toggleSkip = () => {
    if (skipped) unskipVersion(release.version)
    else skipVersion(release.version)
    setSkipped(skippedVersions().includes(release.version))
  }
  return <footer className={error ? 'with-error' : undefined}>
    {error && <div className="error" role="alert">{error}</div>}
    {!rollback && <button className="skip" onClick={toggleSkip}>{t(skipped ? 'Undo skip' : 'Skip version')}</button>}
    {release.assetSize ? <span className="size">{formatBytes(release.assetSize)}</span> : null}
    <button className="release-button primary" onClick={() => void begin()}>
      {rollback ? <History size={16} /> : <Download size={16} />}
      {phase === 'failed' ? t('Try again') : rollback ? t('Roll back to') + ' ' + release.version : t('Download and install')}
    </button>
  </footer>
}

export default function UpdateDialog(props: Props) {
  const t = useT()
  const locked = useRef(false)
  const settings = getSettings()
  const language = typeof navigator === 'undefined' || !navigator.language ? 'en' : resolveLang(settings.lang)
  const dialog = <DevProfile id="updates">
    <div className="modal-overlay update-modal-overlay" onMouseDown={event => {
      if (!locked.current && event.target === event.currentTarget) props.onDismiss()
    }}>
      <UpdateBrowser {...props} language={language} t={t} icon={resolveBrandIcon(settings.brandIconStyle, settings.theme)}
        readPreferences={readUpdatePreferences} savePreferences={writeUpdatePreferences}
        renderActions={(release, onBusyChange) =>
          <InstallActions release={release} currentVersion={props.currentVersion} onDismiss={props.onDismiss}
            lock={busy => { locked.current = busy; onBusyChange(busy) }} />}>
        <ConfettiBurst active={!!props.installedVersion} />
      </UpdateBrowser>
    </div>
  </DevProfile>
  // Settings panels have transforms and clipping. Anchor to the window instead.
  return typeof document === 'undefined' ? dialog : createPortal(dialog, document.body)
}
