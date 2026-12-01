import type { CSSProperties } from 'react'
import './snowfall.css'

export default function Snowfall({ opacity }: { opacity: number }) {
  if (opacity <= 0) return null
  return (
    <div className="snowfall" style={{ '--snow-opacity': opacity / 100 } as CSSProperties} aria-hidden="true">
      <span className="snowfall-layer snowfall-far" />
      <span className="snowfall-layer snowfall-middle" />
      <span className="snowfall-layer snowfall-near" />
    </div>
  )
}
