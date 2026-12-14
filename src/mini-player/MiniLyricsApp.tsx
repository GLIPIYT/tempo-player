import { useEffect, useState } from 'react'
import { emitTo, listen } from '@tauri-apps/api/event'
import { MINI_LYRICS_EVENT, MINI_LYRICS_READY, type MiniLyricsPayload } from './miniLyrics'
import './mini-lyrics.css'

type Frame = { current: MiniLyricsPayload | null; previous: MiniLyricsPayload | null }
const empty: Frame = { current: null, previous: null }

export default function MiniLyricsApp() {
  const [{ current, previous }, setFrame] = useState<Frame>(empty)
  useEffect(() => {
    let stop: (() => void) | undefined,
      active = true
    void listen<MiniLyricsPayload | null>(MINI_LYRICS_EVENT, ({ payload }) => {
      setFrame((frame) =>
        payload
          ? {
              current: payload,
              previous: frame.current?.lineId === payload.lineId ? frame.previous : frame.current,
            }
          : empty
      )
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
  if (!current) return null
  return (
    <div
      className="mini-lyric"
      data-row={Math.floor(current.position / 3)}
      data-col={current.position % 3}
      style={{ fontSize: current.size, opacity: current.opacity / 100 }}
    >
      {previous && (
        <span className="mini-lyric-line is-leaving" key={`old-${previous.lineId}`}>
          {previous.text}
        </span>
      )}
      <span className="mini-lyric-line is-entering" key={current.lineId}>
        {current.text}
      </span>
    </div>
  )
}
