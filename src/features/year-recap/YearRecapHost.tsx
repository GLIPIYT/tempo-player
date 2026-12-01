import { lazy, Suspense, useEffect, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { acceptYearRecapInvite, claimAutomaticRecapInvite, closeYearRecap, getRecapSeason, openYearRecap, useYearRecapState } from './season'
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
    if (claimAutomaticRecapInvite(launchSeason.seasonId)) openYearRecap(launchSeason.recapYear, 'invite')
  }, [enabled, launchSeason, state])

  if (!enabled || !state) return null
  return <Suspense fallback={null}>
    <YearRecapDialog mode={state.mode} recapYear={state.recapYear} onDismiss={closeYearRecap} onAccept={acceptYearRecapInvite} />
  </Suspense>
}
