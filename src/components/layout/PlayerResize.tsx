import { useRef, type PointerEvent } from 'react'
import { useSettings } from '../../state/settings'
import { useT } from '../../i18n'

const clamp = (width: number) => Math.max(254, Math.min(460, Math.round(width)))

export function PlayerResize() {
  const {
    settings: {
      player: { width },
    },
    update,
  } = useSettings()
  const t = useT()
  const drag = useRef<{ x: number; start: number; scale: number; next: number; shell: HTMLElement } | null>(null)
  function end(e: PointerEvent<HTMLDivElement>) {
    const current = drag.current
    if (!current) return
    drag.current = null
    current.shell.style.setProperty('--vertical-width', width + 'px')
    if (e.type === 'pointerup') update({ player: { width: current.next } })
  }
  return (
    <div
      className="pb-resize"
      title={t('Player width')}
      role="separator"
      aria-label={t('Player width')}
      tabIndex={0}
      aria-orientation="vertical"
      aria-valuenow={width}
      aria-valuemin={254}
      aria-valuemax={460}
      onKeyDown={(e) => {
        if (['ArrowLeft', 'ArrowRight'].includes(e.key))
          update({ player: { width: clamp(width + (e.key === 'ArrowLeft' ? 12 : -12)) } })
      }}
      onDoubleClick={() => update({ player: { width: 314 } })}
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0) return
        const footer = e.currentTarget.parentElement!,
          shell = footer.parentElement!
        drag.current = {
          x: e.clientX,
          start: footer.offsetWidth,
          scale: shell.getBoundingClientRect().width / shell.offsetWidth,
          next: width,
          shell,
        }
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={(e) => {
        const current = drag.current
        if (!current || !e.currentTarget.hasPointerCapture(e.pointerId)) return
        current.next = clamp(current.start + (current.x - e.clientX) / current.scale)
        current.shell.style.setProperty('--vertical-width', current.next + 'px')
      }}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
    />
  )
}
