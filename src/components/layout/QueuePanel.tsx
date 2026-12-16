import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Check, Plus, Trash2, X } from 'lucide-react'
import { usePlayerActions, usePlayerField } from '../../player'
import { useT } from '../../i18n'
import { fmtTime } from '../../utils/format'
import Cover from '../common/Cover'
import { fromQueue } from '../../features/home/mixOrder'
import { trackToUnified } from '../../utils/unified'
import TrackContextMenu, { type TrackContextRequest } from '../common/TrackContextMenu'
import { useQueueWorkspace } from '../../player/queueWorkspace'
import './QueuePanel.css'

// Each row includes 34px artwork and 6px vertical padding on either side.
const ROW_HEIGHT = 46
const OVERSCAN = 8

export default memo(function QueuePanel({
  open,
  onClose,
  embedded = false,
}: {
  open: boolean
  onClose: () => void
  embedded?: boolean
}) {
  const p = usePlayerActions()
  const t = useT()
  const queue = usePlayerField('queue')
  const queueIndex = usePlayerField('queueIndex')
  const workspace = useQueueWorkspace()
  const { lists, active, busy } = workspace
  const [renameIndex, setRenameIndex] = useState<number | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [confirm, setConfirm] = useState<'drop' | 'clear' | null>(null)
  const [dragFrom, setDragFrom] = useState<number | null>(null)
  const [dragOver, setDragOver] = useState<number | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const [offset, setOffset] = useState(0)
  const [capacity, setCapacity] = useState(24)
  const [context, setContext] = useState<TrackContextRequest | null>(null)
  const flowContext = (event: React.MouseEvent, index: number) => {
    const entry = queue[index]
    if (entry?.homeMixKey !== 'mix') return
    event.preventDefault()
    event.stopPropagation()
    const track = fromQueue(entry)
    setContext({ x: event.clientX, y: event.clientY, track, tracks: [track], index: 0,
      playback: { track: trackToUnified(track), fromFlow: true, playNow: () => p.playQueueIndex(index) } })
  }
  const hasRows = queue.length > 0

  useLayoutEffect(() => {
    const list = listRef.current
    if (!list || !hasRows || !open) return
    const resize = () => setCapacity(Math.ceil(list.clientHeight / ROW_HEIGHT) + 1)
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(list)
    return () => observer.disconnect()
  }, [open, hasRows])

  useLayoutEffect(() => {
    if (listRef.current) listRef.current.scrollTop = 0
    setOffset(0)
    setConfirm(null)
    setRenameIndex(null)
  }, [active, open])

  useEffect(() => {
    if (!open || embedded) return
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [open, embedded, onClose])

  useEffect(() => {
    if (!open || embedded || queueIndex < 0 || !listRef.current) return
    const currentRow = listRef.current.querySelector<HTMLElement>('.qrow-current')
    currentRow?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [open, embedded, queueIndex, active])

  const finishDrag = (target: number) => {
    const from = dragFrom
    setDragFrom(null)
    setDragOver(null)
    if (from === null || from === target || target < 0 || target >= queue.length) return
    p.moveInQueue(from, target)
  }
  const dragOverList = (event: React.DragEvent<HTMLDivElement>) => {
    if (dragFrom === null || queue.length === 0) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    const node = event.currentTarget
    const bounds = node.getBoundingClientRect()
    const edge = Math.min(56, bounds.height * 0.18)
    if (event.clientY < bounds.top + edge) node.scrollTop -= 12
    else if (event.clientY > bounds.bottom - edge) node.scrollTop += 12
    setDragOver(queue.length - 1)
  }
  const rename = (index: number) => {
    setRenameIndex(index)
    setRenameValue(lists[index].name || (index === 0 ? t('Queue') : `${t('Queue')} 2`))
    setConfirm(null)
  }
  const saveRename = (event: React.FormEvent) => {
    event.preventDefault()
    const index = renameIndex
    const name = renameValue.trim().slice(0, 28)
    if (index !== null && name) workspace.renameQueue(index, name)
    setRenameIndex(null)
  }
  const current = queueIndex >= 0 && queueIndex < queue.length ? queue[queueIndex] : null
  const upcoming = Math.max(0, queue.length - queueIndex - 1)

  // Keep the dragged row mounted while auto-scrolling across a long playlist.
  const first = Math.max(queueIndex + 1, 0)
  const start = Math.max(first, Math.min(first + offset - OVERSCAN, dragFrom ?? Infinity, queue.length - capacity))
  const end = Math.min(queue.length, Math.max(first + offset + capacity + OVERSCAN, (dragFrom ?? -1) + 1))
  const rows =
    !open && !embedded ? null : queue.length === 0 ? (
      <div className="qpanel-empty">{t('No track has been started yet')}</div>
    ) : (
      <div
        ref={listRef}
        className="qpanel-list"
        onScroll={(event) => setOffset(Math.floor(event.currentTarget.scrollTop / ROW_HEIGHT))}
        onDragOver={dragOverList}
        onDrop={(event) => {
          if (dragFrom === null) return
          event.preventDefault()
          finishDrag(queue.length - 1)
        }}
      >
        {current && (
          <div className="qrow qrow-current" onContextMenu={event => flowContext(event, queueIndex)}>
            <span className="qrow-num">{queueIndex + 1}</span>
            <Cover
              path={current.coverPath}
              label={current.title}
              size={34}
              youtubeVideoId={current.source === 'youtube' ? current.sourceId : undefined}
            />
            <div className="qrow-meta">
              <span className="qrow-title">{current.title}</span>
              <span className="qrow-sub">{current.artists.join(', ') || t('Unknown artist')}</span>
            </div>
            <span className="qrow-tag">{t('Now')}</span>
          </div>
        )}
        {start > first && <div aria-hidden="true" style={{ height: (start - first) * ROW_HEIGHT }} />}
        {queue.slice(start, end).map((track, relativeIndex) => {
          const index = start + relativeIndex
          return (
            <div
              style={{ height: ROW_HEIGHT }}
              key={`${track.source}:${track.sourceId}:${index}`}
              className={
                'qrow' +
                (dragFrom === index ? ' qrow-dragging' : '') +
                (dragOver === index && dragFrom !== index ? ' qrow-drop' : '')
              }
              draggable
              onContextMenu={event => flowContext(event, index)}
              onDragStart={(event) => {
                event.dataTransfer.effectAllowed = 'move'
                event.dataTransfer.setData('text/plain', String(index))
                setDragFrom(index)
              }}
              onDragOver={(event) => {
                if (dragFrom === null) return
                event.preventDefault()
                event.stopPropagation()
                event.dataTransfer.dropEffect = 'move'
                setDragOver(index)
                const node = listRef.current
                if (node) {
                  const bounds = node.getBoundingClientRect()
                  const edge = Math.min(56, bounds.height * 0.18)
                  if (event.clientY < bounds.top + edge) node.scrollTop -= 12
                  else if (event.clientY > bounds.bottom - edge) node.scrollTop += 12
                }
              }}
              onDragLeave={() => setDragOver((value) => (value === index ? null : value))}
              onDrop={(event) => {
                event.preventDefault()
                event.stopPropagation()
                finishDrag(index)
              }}
              onDragEnd={() => {
                setDragFrom(null)
                setDragOver(null)
              }}
              onClick={() => p.playQueueIndex(index)}
            >
              <span className="qrow-num">{index + 1}</span>
              <Cover
                path={track.coverPath}
                label={track.title}
                size={34}
                thumbnailOnly
                youtubeVideoId={track.source === 'youtube' ? track.sourceId : undefined}
              />
              <div className="qrow-meta">
                <span className="qrow-title">{track.title}</span>
                <span className="qrow-sub">
                  {track.auto && <span className="qrow-auto">{t('Autopick')}</span>}
                  {track.artists.join(', ') || t('Unknown artist')}
                </span>
              </div>
              <span className="qrow-dur">{fmtTime(track.durationSec ?? 0)}</span>
              <button
                className="icon-btn qrow-remove"
                onClick={(event) => {
                  event.stopPropagation()
                  p.removeFromQueue(index)
                }}
                aria-label={`${t('Remove')} ${track.title} ${t('from queue')}`}
              >
                <X size={13} />
              </button>
            </div>
          )
        })}
        {end < queue.length && <div aria-hidden="true" style={{ height: (queue.length - end) * ROW_HEIGHT }} />}
      </div>
    )

  return (
    <aside
      className={embedded ? 'qpanel-embedded' : 'qpanel' + (open ? ' is-open' : '')}
      aria-hidden={!open && !embedded}
      aria-label={embedded ? t('Queue in player') : t('Queue')}
    >
      <div className="qpanel-head">
        <div className="qpanel-tabs">
          {lists.map((entry, index) => (
            <div
              key={index}
              className={'qpanel-tab' + (index === active ? ' is-active' : '')}
              onContextMenu={(event) => {
                if (renameIndex === index) return
                event.preventDefault()
                if (!busy) rename(index)
              }}
            >
              {renameIndex === index ? (
                <form
                  className="qpanel-rename"
                  onSubmit={saveRename}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      event.stopPropagation()
                      setRenameIndex(null)
                    }
                  }}
                  onBlur={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget)) setRenameIndex(null)
                  }}
                >
                  <input
                    autoFocus
                    aria-label={t('Queue name')}
                    placeholder={t('Queue name')}
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={28}
                    value={renameValue}
                    onChange={(event) => setRenameValue(event.target.value)}
                    onFocus={(event) => event.currentTarget.select()}
                  />
                  <button type="submit" disabled={!renameValue.trim()} title={t('Save')} aria-label={t('Save')}>
                    <Check size={14} strokeWidth={2.25} />
                  </button>
                </form>
              ) : (
                <button
                  disabled={busy}
                  title={`${entry.name || (index === 0 ? t('Queue') : `${t('Queue')} 2`)} · ${t('Right click to rename')}`}
                  onClick={() => {
                    if (index !== active) workspace.switchTo(index)
                    setConfirm(null)
                  }}
                >
                  <b>{entry.name || (index === 0 ? t('Queue') : `${t('Queue')} 2`)}</b>
                  <small>{index === active ? upcoming : entry.count}</small>
                </button>
              )}
              {index === 1 && renameIndex !== index && (
                <button
                  className="qpanel-tab-remove"
                  disabled={busy}
                  aria-label={t('Delete second queue')}
                  onClick={() => setConfirm('drop')}
                >
                  <X size={13} />
                </button>
              )}
            </div>
          ))}
          {lists.length === 1 && renameIndex === null && (
            <button
              className="icon-btn"
              disabled={busy}
              aria-label={t('Create second queue')}
              onClick={() => workspace.createQueue()}
            >
              <Plus size={16} />
            </button>
          )}
        </div>
        <span className="qpanel-count">{upcoming}</span>
        <div className="qpanel-actions">
          {queue.length > 0 && (
            <button className="icon-btn" onClick={() => setConfirm('clear')} aria-label={t('Clear queue')}>
              <Trash2 size={15} />
            </button>
          )}
          {!embedded && (
            <button className="icon-btn" onClick={onClose} aria-label={t('Close queue')}>
              <X size={16} />
            </button>
          )}
        </div>
      </div>
      {confirm && (
        <div className="qpanel-confirm" role="group">
          <span>{confirm === 'drop' ? t('Delete second queue?') : t('Clear queue?')}</span>
          <button
            disabled={busy}
            onClick={() => {
              if (confirm === 'drop') workspace.deleteQueue()
              else p.clearQueue()
              setConfirm(null)
            }}
          >
            {confirm === 'drop' ? t('Delete') : t('Clear')}
          </button>
          <button onClick={() => setConfirm(null)}>{t('Cancel')}</button>
        </div>
      )}
      {rows}
      {context && (open || embedded) && <TrackContextMenu req={context} onClose={() => setContext(null)} />}
    </aside>
  )
})
