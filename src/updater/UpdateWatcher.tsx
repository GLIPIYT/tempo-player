import { lazy, Suspense, useEffect, useState } from 'react'
import {
  appVersion,
  latestRelease,
  listReleases,
  skippedVersions,
  takePendingUpdate,
  type ReleaseInfo,
} from './service'
import { compareVersions, isPrerelease, isPrereleaseVersion, latestNotSkippedRelease, latestStableRelease } from './version'
import { readUpdatePreferences } from './updatePreferences'

const UpdateDialog = lazy(() => import('./UpdateDialog'))

interface UpdateDialogState {
  releases: ReleaseInfo[]
  initialVersion: string
  currentVersion: string
  installedVersion?: string
  autoOffer?: boolean
}

/** Finds an update once per launch, or opens the same version browser after installation. */
export default function UpdateWatcher({ onReady }: { onReady: (ready: boolean) => void }) {
  const [dialog, setDialog] = useState<UpdateDialogState | null>(null)
  const [checked, setChecked] = useState(false)

  useEffect(() => {
    if (checked && !dialog) onReady(true)
  }, [checked, dialog, onReady])

  useEffect(() => {
    let cancelled = false
    const check = async () => {
      let current: string
      try {
        current = await appVersion()
      } catch {
        return
      }
      if (cancelled) return

      const pending = takePendingUpdate()
      const updateLanded = Boolean(pending && compareVersions(current, pending) >= 0)
      const preferences = readUpdatePreferences()
      if (!updateLanded && !preferences.notify) {
        const latest = await latestRelease().catch(() => undefined)
        if (cancelled || latest === null || (latest && !isPrereleaseVersion(latest.version) && compareVersions(latest.version, current) <= 0)) return
      }

      let releases: ReleaseInfo[] = []
      try {
        releases = await listReleases()
      } catch {
        if (updateLanded && !cancelled) {
          setDialog({ releases, initialVersion: current, currentVersion: current, installedVersion: current })
        }
        return
      }
      if (cancelled) return

      if (updateLanded) {
        setDialog({ releases, initialVersion: current, currentVersion: current, installedVersion: current })
        return
      }

      const skipped = new Set(skippedVersions())
      const candidate = preferences.notify
        ? latestNotSkippedRelease(releases, skipped)
        : latestStableRelease(releases)
      if (candidate && compareVersions(candidate.version, current) > 0
        && candidate.assetUrl !== null && !skipped.has(candidate.version)) {
        setDialog({ releases, initialVersion: candidate.version, currentVersion: current,
          autoOffer: preferences.notify && preferences.hide && isPrerelease(candidate) })
      }
    }
    // Keep later startup offers blocked until we know whether the update
    // dialog will open. A dismissed post-install dialog releases them too.
    void check().finally(() => { if (!cancelled) setChecked(true) })
    return () => { cancelled = true }
  }, [])

  if (!dialog) return null
  return <Suspense fallback={null}>
    <UpdateDialog
      releases={dialog.releases}
      initialVersion={dialog.initialVersion}
      currentVersion={dialog.currentVersion}
      installedVersion={dialog.installedVersion}
      autoOffer={dialog.autoOffer}
      onDismiss={() => setDialog(null)}
    />
  </Suspense>
}
