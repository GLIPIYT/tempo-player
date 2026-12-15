import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import { useSettings } from '../../state/settings'
import type { HourMix } from '../../utils/hourMixes'
import { GuideFlowContext } from './flowContext'

const Welcome = lazy(() => import('./Welcome'))

export default function Onboarding({ children }: { children: ReactNode }) {
  const { settings, update } = useSettings()
  const [replay, setReplay] = useState(false)
  const [flow, setFlow] = useState<HourMix | null>()
  const active = !settings.profile.onboarded || replay
  useEffect(() => {
    const show = () => setReplay(true)
    window.addEventListener('tempo:welcome', show)
    return () => window.removeEventListener('tempo:welcome', show)
  }, [])
  return <GuideFlowContext.Provider value={active ? setFlow : null}>
    {children}
    {active && <Suspense fallback={null}><Welcome flow={flow} finish={() => {
      if (!settings.profile.onboarded) update({ profile: { onboarded: true } })
      setReplay(false)
      setFlow(undefined)
    }} /></Suspense>}
  </GuideFlowContext.Provider>
}
