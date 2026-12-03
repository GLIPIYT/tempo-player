import { lazy, Suspense, useEffect, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { closeYearRecap, getRecapSeason, openYearRecap, useYearRecapState } from './season'
import { useSettings } from '../../state/settings'

const YearRecapDialog = lazy(() => import('./YearRecapDialog'))

/** Owns seasonal automatic invite timing and the shared recap modal. */
export default function YearRecapHost({ updatesReady }: { updatesReady: boolean }) {
  const state = useYearRecapState()
  const { settings } = useSettings()
  const [launchSeason] = useState(() => getRecapSeason(new Date()))
  const enabled = isTauri() && settings.profile.onboarded && updatesReady

  useEffect(() => {
    if (!enabled || !launchSeason || state || getRecapSeason(new Date())?.seasonId !== launchSeason.seasonId) return
    openYearRecap(launchSeason.recapYear, true)
  }, [enabled, launchSeason, state])

  if (!enabled || !state) return null
  return <Suspense fallback={null}>
    <YearRecapDialog key={state.recapYear} recapYear={state.recapYear} onDismiss={closeYearRecap} />
  </Suspense>
}
