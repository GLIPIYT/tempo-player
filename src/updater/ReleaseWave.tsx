import { memo, useId } from 'react'

// Sample one closed period. Only SVG paths animate, outside React's render loop.
const tau = Math.PI * 2
function line(phase: number, layer: number, side: number) {
  const count = 80
  const samples = Array.from({ length: count + 1 }, (_, index) => {
    const t = index / count
    const x = t * 320
    const bell = (center: number, width: number) => Math.exp(-(((t - center) / width) ** 2))
    const amplitude = 1.8 + 34 * bell(.59 + Math.sin(phase) * .058, .166)
      + 10 * bell(.31 + .04 * Math.cos(phase), .14) + 10 * bell(.83, .092)
    const a = t * tau
    const wave = .72 * Math.sin(7 * a - phase * 3 + layer)
      + .26 * Math.sin(11 * a - phase * 2 - layer) + .11 * Math.sin(4 * a + phase)
    const y = layer ? 48 + amplitude * wave * .78 :
      48 + side * amplitude * (.23 + .86 * Math.abs(wave))
    return [x, +y.toFixed(2)]
  })
  if (side < 0) samples.reverse()
  return samples.map(([x, y], i) => {
    if (!i) return (side < 0 ? 'L' : 'M') + x + ' ' + y
    const [prevX, prevY] = samples[i - 1]
    return 'Q' + prevX + ' ' + prevY + ' ' + (prevX + x) / 2 + ' ' + ((prevY + y) / 2).toFixed(2)
  }).join('') + 'L' + samples.at(-1)!.join(' ')
}

// The transport normally glides at a constant speed. In beta it makes
// irregular, short forward/backward jumps between the very same shapes.
const bursts = [
  [0, 0], [.109, 2], [.127, 7], [.158, 4], [.18, 9], [.33, 12], [.36, 16],
  [.385, 13], [.53, 16], [.55, 22], [.581, 18], [.609, 25], [.74, 28],
  [.763, 32], [.796, 29], [.842, 33], [1, 36],
]
const times = bursts.map(([time]) => time).join(';')

// Reuse the two animations across selections instead of rebuilding thousands
// of coordinates every time the user browses releases.
const cache = new Map<string, { start: string; frames: string }[]>()
function waveLayers(beta: boolean, animate: boolean) {
  const key = !animate ? 'still' : beta ? 'beta' : 'regular'
  const saved = cache.get(key)
  if (saved) return saved
  const layers = [0, 1.65, 3.35].map(layer => {
    const make = (step: number) => {
      const phase = tau * step / 36
      return line(phase, layer, 1) + (layer ? '' : line(phase, layer, -1) + 'Z')
    }
    const frames = !animate ? [make(0)] : beta
      ? bursts.map(([, step]) => make(step))
      : Array.from({ length: 37 }, (_, i) => make(i))
    return { start: frames[0], frames: frames.join(';') }
  })
  cache.set(key, layers)
  return layers
}

export default memo(function ReleaseWave({ beta }: { beta: boolean }) {
  const gradient = useId()
  const animate = typeof window !== 'undefined' && !window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
  const layers = waveLayers(beta, animate)
  const tint = 'url(#' + gradient + ')'
  return <svg className="pulse" viewBox="0 0 320 96" aria-hidden="true">
    <defs>
      <linearGradient id={gradient} x1="0" x2="1" y1=".32" y2=".6">
        <stop stopColor="var(--a)" stopOpacity="0" /><stop offset=".35" stopColor="var(--a)" />
        <stop offset=".72" stopColor="var(--b)" /><stop offset="1" stopColor="var(--b)" stopOpacity="0" />
      </linearGradient>
    </defs>
    {layers.map(({ start, frames }, i) => <path key={i} d={start} stroke={tint}
      strokeWidth={i ? 1.15 : 1.6} strokeLinejoin="round" opacity={i ? .66 : 1}
      fill={i ? 'none' : tint} fillOpacity=".29">
      {animate && <animate attributeName="d" values={frames} keyTimes={beta ? times : undefined}
        dur={beta ? '3.2s' : i ? '5.2s' : '4.4s'} repeatCount="indefinite" />}
    </path>)}
  </svg>
})
