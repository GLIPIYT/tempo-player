import { useEffect, useRef } from 'react'

const colors = new Map<string, string>()

// Group by hue so light and dark shades of one colour reinforce each other.
// Let saturated areas outweigh black borders and white lettering.
export function artworkTint(pixels: Uint8ClampedArray) {
  const bins = Array.from({ length: 24 }, () => ({ weight: 0, r: 0, g: 0, b: 0 }))
  let total = 0
  for (let i = 0; i < pixels.length; i += 4) {
    const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2]
    const max = Math.max(r, g, b)
    const min = Math.min(r, g, b)
    const chroma = max - min
    if (chroma < 16 || pixels[i + 3] < 128) continue
    const hue = Math.atan2(Math.sqrt(3) * (g - b), 2 * r - g - b)
    const bin = bins[(Math.round(hue * 12 / Math.PI) + 24) % 24]
    const weight = chroma * Math.min(1, max / 110)
    bin.r += (r - min) / chroma * weight
    bin.g += (g - min) / chroma * weight
    bin.b += (b - min) / chroma * weight
    bin.weight += weight
    total += weight
  }
  if (!total) return '#c4c6cf'
  const best = bins.reduce((a, b) => a.weight >= b.weight ? a : b)
  const strength = Math.min(1, total / (pixels.length / 4 * 42))
  const channel = (sum: number) => Math.round(193 + strength * (sum / best.weight * 154 - 107))
  return `rgb(${channel(best.r)} ${channel(best.g)} ${channel(best.b)})`
}

function sample(image: HTMLImageElement) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 24
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null
  ctx.drawImage(image, 0, 0, 24, 24)
  return artworkTint(ctx.getImageData(0, 0, 24, 24).data)
}

export function useCoverTint(url: string, onTint: (color: string | null) => void) {
  const ref = useRef<HTMLImageElement>(null)
  useEffect(() => {
    const image = ref.current
    if (!image) return
    const apply = () => {
      try {
        const color = colors.get(url) ?? sample(image)
        if (color) colors.set(url, color)
        onTint(color)
      } catch {
        onTint(null)
      }
    }
    // Skip covers that just pass through the centre during a fast spin.
    const timer = window.setTimeout(() => {
      if (image.complete) apply()
      else {
        image.addEventListener('load', apply)
        image.addEventListener('error', apply)
      }
    }, 85)
    return () => {
      window.clearTimeout(timer)
      image.removeEventListener('load', apply)
      image.removeEventListener('error', apply)
    }
  }, [url, onTint])
  return ref
}
