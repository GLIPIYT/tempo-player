import { memo, useEffect, useId, useRef } from 'react'
import { waveLayers } from './releaseWaveShape'

// Run custom geometry only during interaction. The idle SVG animation keeps
// time underneath, so leaving the header doesn't restart it.
function useWaveFocus(animate: boolean, beta: boolean) {
  const svg = useRef<SVGSVGElement>(null)
  const wave = useRef<SVGGElement>(null)
  const responsive = useRef<SVGGElement>(null)
  const lens = useRef<SVGEllipseElement>(null)
  const glow = useRef<SVGGElement>(null)
  useEffect(() => {
    const canvas = svg.current, heading = canvas?.parentElement
    const base = wave.current, spot = lens.current, light = glow.current
    const active = responsive.current
    if (!canvas || !heading || !base || !active || !spot || !light) return
    const paths = active.querySelectorAll('path')
    const layers = waveLayers(beta, animate)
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
        active.setAttribute('display', 'none')
        base.removeAttribute('display')
        strength = 0
        last = 0
        return
      }
      spot.setAttribute('cx', String(x))
      if (animate) {
        const time = canvas.getCurrentTime()
        const focus = { x, y, strength }
        paths.forEach((path, i) => {
          path.setAttribute('d', layers[i].at(time, focus))
        })
        if (active.hasAttribute('display')) {
          base.setAttribute('display', 'none')
          active.removeAttribute('display')
        }
      }
      light.setAttribute('display', 'inline')
      light.setAttribute('opacity', String(strength * .93))
      if (settling || (animate && goal)) frame = requestAnimationFrame(draw)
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
      active.setAttribute('display', 'none')
      base.removeAttribute('display')
      light.setAttribute('display', 'none')
      heading.removeEventListener('pointermove', move)
      heading.removeEventListener('pointerleave', leave)
      heading.removeEventListener('pointercancel', leave)
      window.removeEventListener('blur', leave)
    }
  }, [animate, beta])
  return { svg, wave, responsive, lens, glow }
}

export default memo(function ReleaseWave({ beta }: { beta: boolean }) {
  const gradient = useId()
  const animate = typeof window !== 'undefined' && !window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
  const { svg, wave, responsive, lens, glow } = useWaveFocus(animate, beta)
  const paths = waveLayers(beta, animate)
  const tint = 'url(#' + gradient + ')'
  const renderPaths = (idle: boolean) => paths.map(({ start, frames, duration }, i) => (
    <path key={i} d={start} stroke={tint}
      strokeWidth={i ? 1.15 : 1.6} strokeLinejoin="round" opacity={i ? .66 : 1}
      fill={i ? 'none' : tint} fillOpacity=".29">
      {idle && animate && <animate attributeName="d" values={frames}
        dur={duration + 's'} repeatCount="indefinite" />}
    </path>
  ))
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
    <g id={gradient + '-wave'}>
      <g ref={wave}>{renderPaths(true)}</g>
      <g ref={responsive} display="none">{animate && renderPaths(false)}</g>
    </g>
    <g ref={glow} display="none" mask={'url(#' + gradient + '-mask)'}>
      <use href={'#' + gradient + '-wave'} />
    </g>
  </svg>
})
