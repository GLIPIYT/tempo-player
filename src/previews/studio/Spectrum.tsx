import { useEffect, useRef } from 'react'
import { getPreset } from '../../theme/presets'
import type { Props, Studio } from './session'

const count = 132
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))

export function palette(v: Studio['vinyl'], light: boolean) {
  const preset = getPreset(light ? 'lilac-light' : 'aurora-gradient')!
  const start = v.theme ? (preset.gradientAnchors?.first ?? preset.tokens.accent) : v.first
  const end = v.theme ? (preset.gradientAnchors?.second ?? preset.tokens.accentStrong) : v.second
  return [start, v.gradient ? end : start]
}

// A deterministic demo signal, independent of the desktop audio engine.
// Both semicircles go from bass at the bottom to treble at the top.
export function spectrumValue(frequency: number, time: number) {
  const beat = (0.5 + 0.5 * Math.cos(time * 10.8)) ** 5
  const band = 0.5 + 0.5 * Math.sin(26 * frequency - time * 3.1 + Math.sin(10 * frequency + time))
  const grain = 0.5 + 0.5 * Math.sin(frequency * 167 + time * 8) * Math.cos(22 * frequency + time * 3)
  return 0.11 + 0.32 * beat * (1 - 0.5 * frequency) + 0.36 * band + 0.21 * grain
}

export function Spectrum({ s }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const { kind, height, smooth } = s.vinyl
  const [start, end] = palette(s.vinyl, s.light)
  const playing = s.q.playing
  useEffect(() => {
    const node = canvas.current!
    const ctx = node.getContext('2d')
    if (!ctx) return
    const a = rgb(start),
      b = rgb(end)
    const points = Array.from({ length: count }, (_, i) => {
      const angle = (Math.PI * 2 * i) / count
      const f = 1 - Math.abs(1 - (i * 2) / count)
      return { x: Math.sin(angle), y: Math.cos(angle), f, energy: 0 }
    })
    let last = 0,
      frame = 0
    const gradient = ctx.createLinearGradient(0, 690, 0, 30)
    gradient.addColorStop(0, start)
    gradient.addColorStop(1, end)
    const colors = points.map(({ f }) => 'rgb(' + a.map((v, k) => Math.round(v + (b[k] - v) * f)).join(',') + ')')
    const staticFrame = matchMedia('(prefers-reduced-motion: reduce)').matches || !playing
    function draw(now: number) {
      if (!staticFrame) frame = requestAnimationFrame(draw)
      if (last && now - last < 30) return
      const weight = last ? 1 - Math.exp(-(now - last) / (18 + smooth * 2.7)) : 1
      last = now
      ctx!.clearRect(0, 0, 720, 720)
      ctx!.lineCap = 'round'
      ctx!.lineJoin = 'round'
      ctx!.lineWidth = kind === 0 ? 6 : 4
      const outer = points.map(({ x, y, f, energy }, i) => {
        const level = playing ? spectrumValue(f, now / 1000) : 0.08
        const value = energy + (level - energy) * weight
        points[i].energy = value
        const r = 268 + value * (10 + height * 0.74)
        const px = 360 + x * r,
          py = 360 + y * r
        if (!kind) {
          ctx!.beginPath()
          ctx!.strokeStyle = colors[i]
          ctx!.moveTo(360 + x * 265, 360 + y * 265)
          ctx!.lineTo(px, py)
          ctx!.stroke()
        }
        return [px, py]
      })
      if (kind) {
        ctx!.beginPath()
        ctx!.strokeStyle = gradient
        for (let i = 0; i < outer.length; i++) {
          const [x, y] = outer[i],
            [nx, ny] = outer[(i + 1) % count]
          if (i === 0) ctx!.moveTo((x + nx) / 2, (y + ny) / 2)
          else ctx!.quadraticCurveTo(x, y, (x + nx) / 2, (y + ny) / 2)
        }
        ctx!.quadraticCurveTo(
          outer[0][0],
          outer[0][1],
          (outer[0][0] + outer[1][0]) / 2,
          (outer[0][1] + outer[1][1]) / 2
        )
        ctx!.stroke()
        if (kind === 2) {
          ctx!.moveTo(620, 360)
          ctx!.arc(360, 360, 260, 0, Math.PI * 2)
          ctx!.globalAlpha = 0.18
          ctx!.fillStyle = gradient
          ctx!.fill('evenodd')
          ctx!.globalAlpha = 1
        }
      }
    }
    draw(performance.now())
    return () => cancelAnimationFrame(frame)
  }, [start, end, kind, height, smooth, playing])
  return <canvas aria-hidden="true" ref={canvas} width="720" height="720" />
}
