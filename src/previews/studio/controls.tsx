import type { ButtonHTMLAttributes, CSSProperties, ReactNode } from 'react'
import { Check, type LucideIcon } from 'lucide-react'

export function Tool({
  icon: Icon,
  label,
  active,
  filled,
  size = 17,
  className = '',
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  icon: LucideIcon
  label: string
  active?: boolean
  filled?: boolean
  size?: number
}) {
  return (
    <button
      type="button"
      className={'toolbox ' + className}
      title={label}
      aria-label={label}
      aria-pressed={active}
      {...props}
    >
      <Icon size={size} fill={filled ? 'currentColor' : 'none'} />
      {children}
    </button>
  )
}

export function Slider({
  label,
  value,
  min = 0,
  max = 100,
  step = 1,
  set,
  unit = '%',
}: {
  label: string
  value: number
  min?: number
  max?: number
  step?: number
  set: (n: number) => void
  unit?: string
}) {
  return (
    <label className="studio-range">
      {label && (
        <span>
          {label}
          <b>
            {value}
            {unit}
          </b>
        </span>
      )}
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={label || 'Громкость'}
        style={{ '--percent': ((value - min) / (max - min)) * 100 + '%' } as CSSProperties}
        onChange={(event) => set(Number(event.target.value))}
      />
    </label>
  )
}

export function Toggle({
  label,
  on,
  set,
  disabled,
}: {
  label: string
  on: boolean
  set: (b: boolean) => void
  disabled?: boolean
}) {
  return (
    <button role="switch" aria-checked={on} className="studio-toggle" disabled={disabled} onClick={() => set(!on)}>
      {label}
      <i />
    </button>
  )
}

export function Choice({ items, value, set }: { items: string[]; value: number; set: (n: number) => void }) {
  return (
    <div className="segment">
      {items.map((label, index) => (
        <button key={label} aria-pressed={value === index} onClick={() => set(index)}>
          {label}
        </button>
      ))}
    </div>
  )
}

export function Options({ title, icon: Icon, children }: { title: string; icon: LucideIcon; children: ReactNode }) {
  return (
    <section className="studio-options">
      <h3>
        <Icon size={17} />
        {title}
      </h3>
      {children}
    </section>
  )
}

export function Accept({
  children,
  onClick,
  disabled,
}: {
  children: ReactNode
  onClick: () => void
  disabled?: boolean
}) {
  return (
    <button className="primary" onClick={onClick} disabled={disabled}>
      <Check size={15} />
      {children}
    </button>
  )
}
