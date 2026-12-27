import { memo, useEffect, useId, useRef } from 'react'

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

// A small speed variation gives betas a livelier rhythm without pausing
// or reversing the phase. The speed at both ends of the loop is identical.
function phaseAt(step: number, beta: boolean) {
  const phase = tau * step / 36
  return beta ? phase + .11 * Math.sin(2 * phase) + .025 * Math.sin(4 * phase) : phase
}

// Reuse the two animations across selections instead of rebuilding thousands
// of coordinates every time the user browses releases.
const cache = new Map<string, { start: string; frames: string }[]>()
function waveLayers(beta: boolean, animate: boolean) {
  const key = !animate ? 'still' : beta ? 'beta' : 'regular'
  const saved = cache.get(key)
  if (saved) return saved
  const layers = [0, 1.65, 3.35].map(layer => {
    const make = (step: number) => {
      const phase = phaseAt(step, beta)
      return line(phase, layer, 1) + (layer ? '' : line(phase, layer, -1) + 'Z')
    }
    const frames = animate ? Array.from({ length: 37 }, (_, i) => make(i)) : [make(0)]
    return { start: frames[0], frames: frames.join(';') }
  })
  cache.set(key, layers)
  return layers
}

// Track the pointer on the heading because its labels partially overlap the
// artwork. Only the focus and transform change, never the cached wave paths.
function useWaveFocus(animate: boolean) {
  const svg = useRef<SVGSVGElement>(null)
  const wave = useRef<SVGGElement>(null)
  const lens = useRef<SVGEllipseElement>(null)
  const glow = useRef<SVGGElement>(null)
  useEffect(() => {
    const canvas = svg.current, heading = canvas?.parentElement
    const base = wave.current, spot = lens.current, light = glow.current
    if (!canvas || !heading || !base || !spot || !light) return
    let x = 160, y = 48, strength = 0
    let goalX = x, goalY = y, goal = 0, last = 0, frame = 0

    const draw = (now: number) => {
      frame = 0
      const amount = animate ? 1 - Math.exp(-(last ? now - last : 16) / 86) : 1
      last = now
      x += (goalX - x) * amount
      y += (goalY - y) * amount
      strength += (goal - strength) * amount
      const settling = Math.abs(goal - strength) > .002 ||
        (goal > 0 && (Math.abs(goalX - x) + Math.abs(goalY - y)) > .2)
      if (!settling && !goal) {
        light.setAttribute('display', 'none')
        base.removeAttribute('transform')
        last = 0
        return
      }
      spot.setAttribute('cx', String(x))
      const pull = animate ? strength * (y - 48) * .14 : 0
      if (animate) {
        const rise = 1 + .13 * strength
        const tilt = strength * (x - 160) / 140
        base.setAttribute('transform', 'translate(160 ' + (48 + pull) + ') rotate(' + tilt +
          ') scale(1 ' + rise + ') translate(-160 -48)')
      }
      light.setAttribute('display', 'inline')
      light.setAttribute('opacity', String(strength * .93))
      if (settling) frame = requestAnimationFrame(draw)
      else last = 0
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(draw) }
    const leave = () => {
      if (!goal) return
      goal = 0
      schedule()
    }
    const move = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return
      const rect = canvas.getBoundingClientRect()
      const px = event.clientX - rect.left, py = event.clientY - rect.top
      if (px < 0 || px >= rect.width || py < 0 || py >= rect.height) return leave()
      goalX = px * 320 / rect.width
      goalY = py * 96 / rect.height
      if (!strength) { x = goalX; y = goalY }
      goal = 1
      schedule()
    }
    heading.addEventListener('pointermove', move, { passive: true })
    heading.addEventListener('pointerleave', leave)
    heading.addEventListener('pointercancel', leave)
    window.addEventListener('blur', leave)
    return () => {
      cancelAnimationFrame(frame)
      heading.removeEventListener('pointermove', move)
      heading.removeEventListener('pointerleave', leave)
      heading.removeEventListener('pointercancel', leave)
      window.removeEventListener('blur', leave)
    }
  }, [animate])
  return { svg, wave, lens, glow }
}

export default memo(function ReleaseWave({ beta }: { beta: boolean }) {
  const gradient = useId()
  const animate = typeof window !== 'undefined' && !window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
  const { svg, wave, lens, glow } = useWaveFocus(animate)
  const layers = waveLayers(beta, animate)
  const tint = 'url(#' + gradient + ')'
  return <svg ref={svg} className="pulse" viewBox="0 0 320 96" aria-hidden="true">
    <defs>
      <linearGradient id={gradient} x1="0" x2="1" y1=".32" y2=".6">
        <stop stopColor="var(--a)" stopOpacity="0" /><stop offset=".35" stopColor="var(--a)" />
        <stop offset=".72" stopColor="var(--b)" /><stop offset="1" stopColor="var(--b)" stopOpacity="0" />
      </linearGradient>
      <radialGradient id={gradient + '-focus'}>
        <stop stopColor="white" />
        <stop offset="1" stopColor="white" stopOpacity="0" />
      </radialGradient>
      <mask id={gradient + '-mask'} maskUnits="userSpaceOnUse" x="0" y="-18" width="320" height="132">
        <ellipse ref={lens} cx="160" cy="48" rx="74" ry="76" fill={'url(#' + gradient + '-focus)'} />
      </mask>
    </defs>
    <g ref={wave} id={gradient + '-wave'}>
      {layers.map(({ start, frames }, i) => <path key={i} d={start} stroke={tint}
        strokeWidth={i ? 1.15 : 1.6} strokeLinejoin="round" opacity={i ? .66 : 1}
        fill={i ? 'none' : tint} fillOpacity=".29">
        {animate && <animate attributeName="d" values={frames}
          dur={beta ? (i ? '4.9s' : '4.1s') : (i ? '5.2s' : '4.4s')} repeatCount="indefinite" />}
      </path>)}
    </g>
    <g ref={glow} display="none" mask={'url(#' + gradient + '-mask)'}>
      <use href={'#' + gradient + '-wave'} />
    </g>
  </svg>
})
