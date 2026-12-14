import type { ActiveTheme } from '../types/theme'
import { CUSTOM_DEFAULT_BASE, getPreset } from './presets'

export interface GradientAnchors {
  first: string
  second: string
}

function normalizeHex(value: unknown, fallback: string): string {
  const match = typeof value === 'string' ? /^#([\da-f]{3}|[\da-f]{6})$/i.exec(value.trim()) : null
  if (!match) return fallback
  const raw = match[1]
  const full = raw.length === 3 ? raw.split('').map((part) => part + part).join('') : raw
  return `#${full.toLowerCase()}`
}

/** Keep the two selected colors intact so CSS can use them as real gradient stops. */
export function normalizeGradientAnchors(anchors: GradientAnchors): GradientAnchors {
  return {
    first: normalizeHex(anchors.first, '#6c8cff'),
    second: normalizeHex(anchors.second, '#4fd6be'),
  }
}

// Separate WebViews cannot inherit the theme variables of the player window.
export function themeAccentStops(theme: ActiveTheme): { first: string; second?: string } {
  const custom = theme.kind === 'custom' ? theme.custom : undefined
  const preset = theme.kind === 'preset' ? getPreset(theme.presetId) ?? getPreset('tempo') : undefined
  const anchors = custom?.gradientAnchors ?? preset?.gradientAnchors
  if (anchors) return normalizeGradientAnchors(anchors)
  const base = normalizeHex(custom?.base?.accent ?? preset?.tokens.accent, CUSTOM_DEFAULT_BASE.accent)
  return { first: normalizeHex(custom?.overrides?.accent, base) }
}
