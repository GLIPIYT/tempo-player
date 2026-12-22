import { useEffect, useRef } from 'react'
import { subscribeSpectrum } from '../../audio/spectrum'
import { spectrumPower, visualBand } from '../../audio/visualBands'
import { useSettings } from '../../state/settings'
import { parseCssColor, resolveThemeColor } from './visualizerColor'

const count = 132
const center = 360
const points = Array.from({ length: count }, (_, i) => {
  const angle = (2 * Math.PI * i) / count
  return { x: Math.sin(angle), y: Math.cos(angle), frequency: 1 - Math.abs(1 - (2 * i) / count) }
})

export default function VinylSpectrum() {
  const ref = useRef<HTMLCanvasElement>(null)
  const {
    settings: { disc, theme },
  } = useSettings()
  const options = useRef(disc)
  options.current = disc
  const { theme: useTheme, first, second, gradient } = disc
  useEffect(() => {
    const ctx = ref.current?.getContext('2d')
    if (!ctx) return
    const a = useTheme
      ? resolveThemeColor('--t-gradient-first, var(--accent)', { r: 108, g: 140, b: 255 })
      : parseCssColor(first)!
    const b = !gradient
      ? a
      : useTheme
        ? resolveThemeColor('--t-gradient-second, var(--accent-strong)', a)
        : parseCssColor(second)!
    const colors = points.map(({ frequency: f }) => {
      const channel = (start: number, end: number) => Math.round(start + (end - start) * f)
      return 'rgb(' + channel(a.r, b.r) + ',' + channel(a.g, b.g) + ',' + channel(a.b, b.b) + ')'
    })
    const ramp = ctx.createLinearGradient(0, 690, 0, 30)
    ramp.addColorStop(0, colors[0])
    ramp.addColorStop(1, colors[count / 2])
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'
    const energy = new Float32Array(count)
    const xs = new Float32Array(count)
    const ys = new Float32Array(count)
    return subscribeSpectrum((frame) => {
      const { height, smoothing, style } = options.current
      const power = spectrumPower(frame)
      const lerp = Math.max(0.05, 1 - smoothing / 100)
      ctx.clearRect(0, 0, 720, 720)
      ctx.lineWidth = style === 'bars' ? 6 : 4
      for (let i = 0; i < count; i++) {
        const { x, y, frequency } = points[i]
        energy[i] += (visualBand(frame, frequency, power) - energy[i]) * lerp
        const radius = 268 + energy[i] * (10 + height * 0.74)
        xs[i] = center + x * radius
        ys[i] = center + y * radius
        if (style === 'bars') {
          ctx.beginPath()
          ctx.strokeStyle = colors[i]
          ctx.moveTo(center + x * 265, center + y * 265)
          ctx.lineTo(xs[i], ys[i])
          ctx.stroke()
        }
      }
      if (style === 'bars') return
      ctx.beginPath()
      ctx.strokeStyle = ramp
      ctx.moveTo((xs[count - 1] + xs[0]) / 2, (ys[count - 1] + ys[0]) / 2)
      for (let i = 0; i < count; i++) {
        const next = (i + 1) % count
        ctx.quadraticCurveTo(xs[i], ys[i], (xs[i] + xs[next]) / 2, (ys[i] + ys[next]) / 2)
      }
      ctx.closePath()
      ctx.stroke()
      if (style === 'wave') {
        ctx.moveTo(620, center)
        ctx.arc(center, center, 260, 0, Math.PI * 2)
        ctx.globalAlpha = 0.18
        ctx.fillStyle = ramp
        ctx.fill('evenodd')
        ctx.globalAlpha = 1
      }
    })
  }, [useTheme, first, second, gradient, theme])
  return <canvas className="lyr-vinyl-spectrum" aria-hidden="true" ref={ref} width={720} height={720} />
}
