import { useRef, type ReactNode } from 'react'
import { ArrowUpDown, Search, X } from 'lucide-react'

export function Icon({ label, children, pressed, onClick, className = '' }: {
  label: string; children: ReactNode; pressed?: boolean; onClick: () => void; className?: string
}) {
  return <button className={'tool ' + className} type="button" aria-label={label} title={label}
    aria-pressed={pressed} onClick={onClick}>{children}</button>
}

export function SearchBox({ value, label, clearLabel = "Очистить поиск", onChange }: { value: string; label: string; clearLabel?: string; onChange: (q: string) => void }) {
  const input = useRef<HTMLInputElement>(null)
  return <label className="collection-catalog-search">
    <Search size={16}/><input ref={input} type="search" aria-label={label} placeholder={label} value={value}
      onChange={event => onChange(event.target.value)} />
    {value && <button aria-label={clearLabel} onClick={() => { onChange(''); input.current?.focus() }}><X size={15}/></button>}
  </label>
}

export function SortBy<T extends string>({ value, options, label = "Сортировка", onChange }: {
  value: T; options: Record<T, string>; label?: string; onChange: (key: T) => void
}) {
  return <label className="collection-catalog-sort"><ArrowUpDown size={15}/>
    <select value={value} aria-label={label} onChange={event => onChange(event.target.value as T)}>
      {Object.keys(options).map(key => <option key={key} value={key}>{options[key as T]}</option>)}
    </select>
  </label>
}
