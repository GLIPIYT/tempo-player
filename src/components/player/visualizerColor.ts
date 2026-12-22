type Rgb = { r: number; g: number; b: number }

export function parseCssColor(raw: string): Rgb | null {
  const value = raw.trim()
  const hex = value.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)
  if (hex) {
    const digits = hex[1]
    const full = digits.length === 3 ? digits.split('').map((char) => char + char).join('') : digits
    return {
      r: parseInt(full.slice(0, 2), 16),
      g: parseInt(full.slice(2, 4), 16),
      b: parseInt(full.slice(4, 6), 16),
    }
  }
  const parts = value.match(/-?\d*\.?\d+/g)
  if (!parts || parts.length < 3) return null
  const scale = value.startsWith('color(') ? 255 : 1
  return {
    r: Math.max(0, Math.min(255, Math.round(Number(parts[0]) * scale))),
    g: Math.max(0, Math.min(255, Math.round(Number(parts[1]) * scale))),
    b: Math.max(0, Math.min(255, Math.round(Number(parts[2]) * scale))),
  }
}

/** Resolve custom properties whose computed value still contains var() or color-mix(). */
export function resolveThemeColor(name: string, fallback: Rgb): Rgb {
  try {
    const probe = document.createElement('span')
    probe.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;color:var(' + name + ')'
    document.body.appendChild(probe)
    const color = parseCssColor(getComputedStyle(probe).color) ?? fallback
    probe.remove()
    return color
  } catch {
    return fallback
  }
}
