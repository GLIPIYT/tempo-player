import { useEffect, useState, useSyncExternalStore } from 'react'

export interface RecapSeason { seasonId: string; recapYear: number }
const STORAGE_KEY = 'tempo.year-recap.invited-season.v1'

/** Dec 1–31 previews this calendar year; Jan 1–14 previews the prior year. */
export function getRecapSeason(date: Date): RecapSeason | null {
  const month = date.getMonth()
  if (month === 11) {
    const recapYear = date.getFullYear()
    return { recapYear, seasonId: String(recapYear) }
  }
  if (month === 0 && date.getDate() <= 14) {
    const recapYear = date.getFullYear() - 1
    return { recapYear, seasonId: String(recapYear) }
  }
  return null
}

export function claimAutomaticRecapInvite(seasonId: string, storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage): boolean {
  try {
    if (storage.getItem(STORAGE_KEY) === seasonId) return false
    storage.setItem(STORAGE_KEY, seasonId)
    return true
  } catch { return false }
}

interface RecapOpenState { mode: 'invite' | 'story'; recapYear: number }
let openState: RecapOpenState | null = null
const listeners = new Set<() => void>()

function publish(value: RecapOpenState | null) {
  openState = value
  listeners.forEach(listener => listener())
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function openYearRecap(recapYear: number, mode: RecapOpenState['mode'] = 'story') {
  if (mode === 'story') claimAutomaticRecapInvite(String(recapYear))
  publish({ recapYear, mode })
}

export function acceptYearRecapInvite() {
  if (openState) publish({ ...openState, mode: 'story' })
}

export function closeYearRecap() { publish(null) }

export function useYearRecapState() {
  return useSyncExternalStore(subscribe, () => openState)
}

function currentRecapYear() {
  return getRecapSeason(new Date())?.recapYear ?? null
}

export function useRecapYear() {
  const [year, setYear] = useState(currentRecapYear)
  useEffect(() => {
    const refresh = () => setYear(currentRecapYear())
    const timer = window.setInterval(refresh, 60_000)
    window.addEventListener('focus', refresh)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [])
  return year
}
