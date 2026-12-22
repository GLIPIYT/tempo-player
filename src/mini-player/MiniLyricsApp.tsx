import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { emitTo, listen } from '@tauri-apps/api/event'
import { lyricDisplayText, lyricDisplayTokens } from '../features/lyrics/lyricTokens'
import { lyricClockAt, wordIntervals, wordProgress } from './lyricFill'
import { MINI_LYRICS_EVENT, MINI_LYRICS_EXITED, MINI_LYRICS_READY, type MiniLyricsPayload } from './miniLyrics'
import './mini-lyrics.css'

type Frame = { current: MiniLyricsPayload | null; previous: MiniLyricsPayload | null }
const empty: Frame = { current: null, previous: null }

function LyricLine({ line, leaving, onExit }: {
  line: MiniLyricsPayload
  leaving?: boolean
  onExit?: () => void
}) {
  const ref = useRef<HTMLSpanElement>(null)
  const { text, fill } = line
  useLayoutEffect(() => {
    if (!fill || !ref.current || leaving) return
    const words = Array.from(ref.current.querySelectorAll<HTMLElement>('[data-word]'))
    const widths = words.map(word => word.getBoundingClientRect().width)
    const intervals = wordIntervals(fill, widths)
    if (fill.colorEnd) {
      // Project one gradient onto the phrase in reading order, including wrapped words.
      let advance = 0
      words.forEach((word, i) => {
        word.style.setProperty('--gradient-x', `${-advance}px`)
        advance += widths[i]
      })
      ref.current.style.setProperty('--gradient-width', `${advance}px`)
    }
    const byWord = fill.mode === 'words'
    const last: number[] = []
    let frame = 0
    let timer = 0
    const draw = () => {
      const now = lyricClockAt(fill, Date.now())
      let next = Infinity
      for (let i = 0; i < words.length; i++) {
        const value = wordProgress(intervals[i], now, byWord)
        if (value !== last[i]) {
          words[i].style.setProperty('--progress', String(value))
          last[i] = value
        }
        if (intervals[i].start > now) next = Math.min(next, intervals[i].start)
      }
      if (!fill.rate || now >= fill.endTimeSec) return
      if (!byWord) frame = requestAnimationFrame(draw)
      else if (Number.isFinite(next)) timer = window.setTimeout(draw, Math.ceil((next - now) * 1000 / fill.rate))
    }
    draw()
    return () => {
      cancelAnimationFrame(frame)
      window.clearTimeout(timer)
    }
  }, [text, fill, line.size, leaving])

  return (
    <span
      className={leaving ? 'mini-lyric-line is-leaving' : 'mini-lyric-line is-entering'}
      data-fill={fill?.mode}
      data-motion={line.motion}
      data-gradient={fill?.colorEnd ? true : undefined}
      style={{
        '--text-color': line.textColor,
        '--text-opacity': `${line.opacity}%`,
        '--glow': line.glow / 100,
        filter: line.glow === 0 ? 'none' : undefined,
        '--fill-color': fill?.color,
        '--fill-end': fill?.colorEnd,
        '--fill-opacity': fill && fill.opacity / 100,
      } as CSSProperties}
      onAnimationEnd={event => {
        if (leaving && event.target === event.currentTarget && event.animationName === 'mini-lyric-out') onExit?.()
      }}
    >
      <span className="mini-lyric-text" ref={ref}>
        {fill ? lyricDisplayTokens(text).map((token, index) => /\S/u.test(token)
          ? <span key={index} data-word={token}><span>{token}</span></span> : token) : lyricDisplayText(text)}
      </span>
    </span>
  )
}

export default function MiniLyricsApp() {
  const [{ current, previous }, setFrame] = useState<Frame>(empty)
  useEffect(() => {
    let stop: (() => void) | undefined
    let active = true
    void listen<MiniLyricsPayload | null>(MINI_LYRICS_EVENT, ({ payload }) => {
      setFrame(frame => {
        if (payload?.lineId === frame.current?.lineId) return { ...frame, current: payload }
        const outgoing = frame.current ?? frame.previous
        return { current: payload, previous: outgoing?.lineId === payload?.lineId ? null : outgoing }
      })
    }).then((fn) => {
      if (!active) fn()
      else {
        stop = fn
        void emitTo('main', MINI_LYRICS_READY, {})
      }
    })
    return () => {
      active = false
      stop?.()
    }
  }, [])

  const anchor = current ?? previous
  if (!anchor) return null
  const finish = () => {
    setFrame(frame => frame.previous === previous ? { ...frame, previous: null } : frame)
    if (!current && previous) void emitTo('main', MINI_LYRICS_EXITED, previous.lineId)
  }
  return (
    <div
      className="mini-lyric"
      data-row={Math.floor(anchor.position / 3)}
      data-col={anchor.position % 3}
      style={{ fontSize: anchor.size }}
    >
      {previous && <LyricLine key={previous.lineId} line={previous} leaving onExit={finish} />}
      {current && <LyricLine key={current.lineId} line={current} />}
    </div>
  )
}
