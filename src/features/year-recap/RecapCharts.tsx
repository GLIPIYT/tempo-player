import { useId, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { AudioLines, Clock3, Headphones } from 'lucide-react'
import type { RecapGenre } from './genreScenes'
import './recapCharts.css'

type Month = { seconds: number; plays: number }
type Metric = keyof Month
type Point = { x: number; y: number }

const plotWidth = 1000
const plotHeight = 251
const baseline = 237

function lineThrough(points: Point[]) {
  const [first, ...others] = points
  if (!first) return ''
  return others.reduce((path, point, index) => {
    const previous = points[index]
    const middle = (previous.x + point.x) / 2
    return `${path} C ${middle},${previous.y} ${middle},${point.y} ${point.x},${point.y}`
  }, `M ${first.x},${first.y}`)
}

export function MonthTimeline({ months, year, lang, formatTime }: {
  months: Month[]
  year: number
  lang: 'ru' | 'en'
  formatTime: (seconds: number) => string
}) {
  const id = useId()
  const [metric, setMetric] = useState<Metric>(() => months.some(month => month.seconds > 0) ? 'seconds' : 'plays')
  const [selected, setSelected] = useState<number | null>(null)
  const ru = lang === 'ru'
  const locale = ru ? 'ru-RU' : 'en'
  const titles = {
    seconds: ru ? 'Время' : 'Time',
    plays: ru ? 'Прослушивания' : 'Plays',
  }
  const values = months.map(month => month[metric])
  const max = Math.max(0, ...values)
  const peak = values.indexOf(max)
  const index = selected ?? peak
  const active = months[index]
  if (!active) return null

  const label = (month: number, style: 'long' | 'short') =>
    new Intl.DateTimeFormat(locale, { month: style }).format(new Date(year, month, 1))
  const value = (amount: number) => metric === 'seconds' ? formatTime(amount) : amount.toLocaleString(locale)
  const points = values.map((amount, index) => ({
    x: (index + .5) * plotWidth / values.length,
    y: baseline - amount / Math.max(max, 1) * (baseline - 16),
  }))
  const path = lineThrough(points)
  const area = `${path} L ${points.at(-1)?.x},${baseline} L ${points[0].x},${baseline} Z`
  const goToMonth = (event: KeyboardEvent<HTMLButtonElement>, current: number) => {
    const direction = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
    if (!direction) return
    event.preventDefault()
    const next = Math.min(months.length - 1, Math.max(0, current + direction))
    event.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus()
  }

  return <section className="yr-timeline" aria-label={ru ? 'Активность за год' : 'Activity through the year'}>
    <div className="yr-timeline-top">
      <div>
        <span className="yr-label"><AudioLines size={17} />{ru ? 'Как звучал год' : 'How the year sounded'}</span>
        <h1 className="yr-headline">{label(index, 'long')}</h1>
      </div>
      <div className="yr-timeline-mode" role="group" aria-label={ru ? 'Показатель графика' : 'Chart metric'}>
        {(['seconds', 'plays'] as const).map(item => <button key={item} type="button" aria-pressed={metric === item}
          onClick={() => { setSelected(null); setMetric(item) }}>
          {item === 'seconds' ? <Clock3 size={15} /> : <Headphones size={15} />}{titles[item]}
        </button>)}
      </div>
      <div className="yr-timeline-value" aria-live="polite">
        <strong>{value(active[metric])}</strong>
        <span>{metric === 'seconds'
          ? `${active.plays.toLocaleString(locale)} · ${titles.plays.toLowerCase()}`
          : formatTime(active.seconds)}</span>
      </div>
    </div>
    <div className="yr-chart yr-timeline-plot" role="group" aria-label={ru ? 'Месяцы года' : 'Months of the year'}>
      <svg key={metric} viewBox={`0 0 ${plotWidth} ${plotHeight}`} preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <linearGradient id={id} x1={0} x2={0} y1={0} y2={1} gradientUnits="objectBoundingBox">
            <stop offset="0" stopColor="currentColor" stopOpacity=".34" />
            <stop offset="1" stopColor="currentColor" stopOpacity=".03" />
          </linearGradient>
        </defs>
        {[16, 71, 126, 181, baseline].map(y => <line key={y} className="yr-timeline-guide" x1={0} x2={plotWidth} y1={y} y2={y} />)}
        <path className="yr-timeline-fill" d={area} fill={`url(#${id})`} />
        <path className="yr-timeline-glow" d={path} pathLength={1} />
        <path className="yr-timeline-line" d={path} pathLength={1} />
      </svg>
      <div className="yr-timeline-months">
        {points.map((point, month) => <button key={`${metric}-${month}`} type="button"
          aria-pressed={index === month} aria-label={`${label(month, 'long')}, ${value(values[month])}`}
          data-peak={month === peak && max > 0}
          onClick={() => setSelected(month)} onFocus={() => setSelected(month)}
          onPointerEnter={event => { if (event.pointerType === 'mouse') setSelected(month) }}
          onKeyDown={event => goToMonth(event, month)}
          style={{ '--month-dot': `${100 * point.y / plotHeight}%`, '--month-order': month } as CSSProperties}>
          <i className="yr-timeline-dot" aria-hidden="true" />
          <span>{label(month, 'short').replace(/\.$/, '')}</span>
        </button>)}
      </div>
    </div>
    {max > 0 && <p className="yr-timeline-peak">
      <span aria-hidden="true" />
      {metric === 'seconds' ? (ru ? 'Больше всего времени с музыкой' : 'Most time listening') : (ru ? 'Больше всего прослушиваний' : 'Most plays')}
      <strong>{label(peak, 'long')}</strong>
    </p>}
  </section>
}

export function GenreMix({ genres, primary, lang }: { genres: RecapGenre[]; primary: RecapGenre; lang: 'ru' | 'en' }) {
  const visible = [primary, ...genres.filter(genre => genre !== primary && genre.sharePct >= .5)].slice(0, 3)
  const sum = visible.reduce((total, genre) => total + genre.sharePct, 0)
  const other = Math.max(0, 100 - sum)
  const ru = lang === 'ru'
  const segments = [
    ...visible.map(genre => ({ name: genre.genre, share: genre.sharePct, other: false })),
    ...(other >= .5 ? [{ name: ru ? 'Остальное время' : 'Other listening', share: other, other: true }] : []),
  ]

  return <div className="yr-genre-mix" aria-label={ru ? 'Доли времени прослушивания' : 'Shares of listening time'}>
    <div className="yr-genre-mix-bar" aria-hidden="true">
      {segments.map(segment => <span key={segment.name} data-other={segment.other} style={{ '--genre-weight': segment.share } as CSSProperties} />)}
    </div>
    <ul className="yr-genre-mix-key">
      {segments.map(segment => <li key={segment.name} data-other={segment.other} title={segment.name}>
        <i aria-hidden="true" /><span>{segment.name}</span><b>{Math.round(segment.share)}%</b>
      </li>)}
    </ul>
  </div>
}
