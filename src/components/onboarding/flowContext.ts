import { createContext } from 'react'
import type { HourMix } from '../../utils/hourMixes'

// The guide plays precisely what Home has prepared, without a second fetch.
export const GuideFlowContext = createContext<((mix: HourMix | null | undefined) => void) | null>(null)
