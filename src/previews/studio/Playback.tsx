import { useRef, useState, type CSSProperties } from 'react'
import {
  AudioLines,
  Check,
  ChevronDown,
  ChevronUp,
  ListMusic,
  Music2,
  Pause,
  Play,
  Plus,
  Trash2,
  VolumeX,
  X,
} from 'lucide-react'
import { fmtTime } from '../../utils/format'
import { icons, labels, move, toggleEntry, visible, type Group, type Key } from './layout'
import { Tool, Slider } from './controls'
import type { Props, Studio } from './session'

function waveform(seed: number) {
  return Array.from({ length: 198 }, (_, i) => {
    const x = i / 198
    const noise = Math.abs(Math.sin(seed + i * 138.19) * Math.cos(i * 3.32))
    return (
      (14 + (38 + 46 * noise) * (0.8 + 0.2 * Math.sin(x * 19)) * (1 - 0.55 * Math.cos(x * 36) ** 16)) *
      Math.min(1, x * 26 + 0.1, (1 - x) * 28)
    )
  })
}
export function Seek({ s, slim = false }: Props & { slim?: boolean }) {
  const max = s.song?.duration ?? 0
  const pct = max ? (s.q.time / max) * 100 : 0
  return (
    <div className={'seek' + (s.wave && !slim ? ' bars' : '')}>
      <time>{fmtTime(s.q.time)}</time>
      <div style={{ '--percent': pct + '%' } as CSSProperties}>
        {s.wave && !slim && (
          <svg viewBox="0 0 792 100" preserveAspectRatio="none" aria-hidden="true">
            <defs>
              <linearGradient id="wave-ink">
                <stop stopColor="var(--a)" />
                <stop offset={pct + '%'} stopColor="var(--b)" />
                <stop offset={pct + '%'} stopColor="var(--track)" />
              </linearGradient>
            </defs>
            <path
              stroke="url(#wave-ink)"
              strokeWidth="2.7"
              strokeLinecap="round"
              d={waveform(s.song?.id ?? 0)
                .map((h, i) => 'M' + (i * 4 + 2) + ' ' + (50 - h / 2) + 'v' + h)
                .join(' ')}
            />
          </svg>
        )}
        <input
          type="range"
          min="0"
          max={max}
          disabled={!max}
          value={s.q.time}
          aria-label="Перемотка"
          step=".1"
          onChange={(event) => s.send({ type: 'seek', time: Number(event.target.value) })}
        />
      </div>
      <time>{fmtTime(max)}</time>
    </div>
  )
}

export function BasicControls({ s }: Props) {
  return (
    <div className="basic-controls">
      {(['prev', 'play', 'next'] as const).map((key) => (
        <Action key={key} s={s} id={key} />
      ))}
    </div>
  )
}

function Action({ s, id }: Props & { id: Key }) {
  const { q, song, send } = s
  const previous = useRef(58)
  const liked = !!song && s.likes.selected.has(song.id)
  const isPlaying = id === 'play' && q.playing
  const volume = song ? (s.prefs[song.id]?.gain ?? s.volume) : s.volume
  const setVolume = (gain: number) =>
    song && s.prefs[song.id]?.gain !== undefined ? s.updateTrack(song.id, { gain }) : s.setVolume(gain)
  const active = {
    heart: liked,
    repeat: q.repeat,
    queue: s.showQueue,
    wave: s.wave,
    lyrics: s.page === 'lyrics',
    mini: s.page === 'mini',
    speed: s.speed !== 1,
  } as Partial<Record<Key, boolean>>
  const run = () => {
    switch (id) {
      case 'prev':
        return send(q.time > 4 || !q.index ? { type: 'seek', time: 0 } : { type: 'previous' })
      case 'next':
        return send({ type: 'next' })
      case 'play':
        return send({ type: 'toggle' })
      case 'repeat':
        return send({ type: 'repeat' })
      case 'heart':
        return song && s.likes.toggle(song.id)
      case 'speed':
        return song && s.edit({ kind: 'player', song })
      case 'queue':
        return s.toggleQueue()
      case 'shuffle':
        send({ type: 'shuffle', seed: Date.now() })
        return s.notify('Следующие треки перемешаны')
      case 'lyrics':
        return s.go(s.page === 'lyrics' ? 'music' : 'lyrics')
      case 'mini':
        return s.go(s.page === 'mini' ? 'music' : 'mini')
      case 'wave':
        return s.setWave(!s.wave)
      case 'volume':
        if (volume) previous.current = volume
        return setVolume(volume ? 0 : previous.current)
    }
  }
  const button = (
    <Tool
      label={isPlaying ? 'Пауза' : labels[id]}
      icon={isPlaying ? Pause : id === 'volume' && !volume ? VolumeX : icons[id]}
      className={'p-' + id}
      size={id === 'play' ? 19 : 16}
      onClick={run}
      active={active[id]}
      disabled={
        (!song && !['volume', 'queue', 'wave', 'lyrics', 'mini'].includes(id)) ||
        (id === 'next' && q.index === q.items.length - 1)
      }
      filled={(liked && id === 'heart') || ['prev', 'next', 'play'].includes(id)}
    >
      {id === 'speed' && <small>{s.speed}×</small>}
    </Tool>
  )
  return id === 'volume' ? (
    <div className="volume">
      {button}
      <Slider label="" value={volume} set={setVolume} />
    </div>
  ) : (
    button
  )
}

export function changeOrder(s: Studio, event: React.DragEvent, dest: Group, index: number) {
  event.preventDefault()
  event.stopPropagation()
  const src = event.dataTransfer.getData('application/tempo-order')
  if (!src) return
  const [from, key] = src.split('/') as [Group, Key]
  if (Object.hasOwn(s.layout, from)) s.arrange(move(s.layout, from, key, dest, index))
}
export function startDrag(event: React.DragEvent, from: Group, key: Key) {
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('application/tempo-order', from + '/' + key)
}

function Buttons({ s, group }: Props & { group: Group }) {
  const edit = s.page === 'layout'
  return (
    <div
      className={'buttons ' + group}
      onDragOver={(e) => edit && e.preventDefault()}
      onDrop={(e) => edit && changeOrder(s, e, group, s.layout[group].length)}
    >
      {visible(s.layout, group).map((key) => (
        <div
          key={key}
          draggable={edit}
          onDragStart={(e) => startDrag(e, group, key)}
          onContextMenu={(e) => {
            if (edit) {
              e.preventDefault()
              s.arrange(toggleEntry(s.layout, group, key))
            }
          }}
          onDrop={(e) =>
            edit &&
            changeOrder(
              s,
              e,
              group,
              s.layout[group].findIndex((x) => x.key === key)
            )
          }
        >
          <Action id={key} s={s} />
        </div>
      ))}
    </div>
  )
}

export function Player({ s }: Props) {
  const { song } = s
  const vertical = s.mode === 'vertical'
  return (
    <section key={s.mode} className={'studio-player ' + s.mode} aria-label="Проигрыватель">
      {vertical && <Resize s={s} />}
      <div className="player-line">
        <div className="now">
          <button
            className="now-art"
            title="Текст песни"
            disabled={!song}
            onClick={() => s.go(s.page === 'lyrics' ? 'music' : 'lyrics')}
            onContextMenu={(e) => {
              e.preventDefault()
              if (song) s.setMenu({ x: e.clientX, y: e.clientY, target: song })
            }}
          >
            {song ? <img src={song.image} alt={s.title(song)} /> : <Music2 size={22} />}
          </button>
          <div className="identity">
            <b>{song ? s.title(song) : 'Ничего не играет'}</b>
            <small>{song?.artist ?? 'Выбери трек в библиотеке'}</small>
          </div>
          <Buttons s={s} group="left" />
        </div>
        {vertical && <Seek s={s} />}
        <Buttons s={s} group="transport" />
        <Buttons s={s} group="right" />
      </div>
      {vertical ? <QueuePanel s={s} embedded /> : <Seek s={s} />}
    </section>
  )
}

function Resize({ s }: Props) {
  const drag = useRef({ start: 0, width: 0 })
  const change = (n: number) => s.setWidth(Math.max(254, Math.min(460, Math.round(n))))
  return (
    <div
      className="resize"
      title="Потяни, чтобы изменить ширину"
      role="separator"
      aria-label="Ширина плеера"
      tabIndex={0}
      aria-orientation="vertical"
      aria-valuenow={s.width}
      aria-valuemin={254}
      aria-valuemax={460}
      onKeyDown={(e) => {
        if (['ArrowLeft', 'ArrowRight'].includes(e.key)) change(s.width + (e.key === 'ArrowLeft' ? 12 : -12))
      }}
      onDoubleClick={() => change(314)}
      onPointerDown={(e) => {
        drag.current = { start: e.clientX, width: e.currentTarget.parentElement!.offsetWidth }
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) change(drag.current.width + drag.current.start - e.clientX)
      }}
    />
  )
}

export function QueuePanel({ s, embedded = false }: Props & { embedded?: boolean }) {
  const [fold, setFold] = useState(false)
  return (
    <aside className={'queue-panel' + (fold ? ' folded' : '')} aria-label={embedded ? 'Очередь в плеере' : 'Очередь'}>
      <QueueHeader
        key={s.queues.active + '-' + s.queues.lists.length}
        s={s}
        embedded={embedded}
        fold={fold}
        setFold={setFold}
      />
      {!fold && <QueueRows s={s} />}
    </aside>
  )
}

function QueueHeader({
  s,
  embedded,
  fold,
  setFold,
}: Props & { embedded: boolean; fold: boolean; setFold: (value: boolean) => void }) {
  const { lists, active } = s.queues
  const [rename, setRename] = useState<number | null>(null)
  const [confirm, ask] = useState<'drop' | 'clear' | null>(null)
  return (
    <>
      <div className="qbar">
        {lists.map((q, i) => (
          <div
            key={i}
            className="qtab"
            data-current={active === i}
            onContextMenu={(e) => {
              e.preventDefault()
              setRename(i)
              ask(null)
            }}
          >
            {rename === i ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  const name = String(new FormData(e.currentTarget).get('name')).trim()
                  if (name) s.send({ type: 'rename', name, index: i })
                  setRename(null)
                }}
              >
                <input
                  autoFocus
                  onFocus={(e) => e.target.select()}
                  aria-label="Имя очереди"
                  name="name"
                  maxLength={28}
                  defaultValue={q.name}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.stopPropagation()
                      setRename(null)
                    }
                  }}
                  onBlur={(e) => {
                    if (!e.currentTarget.form?.contains(e.relatedTarget)) setRename(null)
                  }}
                />
                <button aria-label="Сохранить">
                  <Check size={13} />
                </button>
              </form>
            ) : (
              <button
                title={q.name + ' · ПКМ для переименования'}
                onClick={() => {
                  s.send({ type: 'switch', index: i })
                  ask(null)
                  setFold(false)
                }}
              >
                <b>{q.name}</b>
                <small>{q.items.length}</small>
              </button>
            )}
            {i === 1 && rename !== i && (
              <Tool icon={X} size={13} label="Удалить вторую очередь" onClick={() => ask('drop')} />
            )}
          </div>
        ))}
        {lists.length === 1 && (
          <Tool
            icon={Plus}
            label="Создать вторую очередь"
            onClick={() => {
              s.send({ type: 'add' })
              setFold(false)
              ask(null)
            }}
          />
        )}
        <span className="spacer" />
        <Tool icon={Trash2} label="Очистить" size={15} disabled={!s.q.items.length} onClick={() => ask('clear')} />
        <Tool
          icon={embedded ? (fold ? ChevronUp : ChevronDown) : X}
          label={embedded ? (fold ? 'Раскрыть очередь' : 'Свернуть очередь') : 'Закрыть очередь'}
          size={16}
          onClick={() => (embedded ? setFold(!fold) : s.toggleQueue())}
        />
      </div>
      {confirm && (
        <div className="qconfirm">
          {confirm === 'drop' ? 'Удалить вторую очередь?' : 'Очистить очередь?'}
          <button
            onClick={() => {
              s.send(confirm === 'drop' ? { type: 'drop', index: 1 } : { type: 'clear' })
              ask(null)
            }}
          >
            {confirm === 'drop' ? 'Удалить' : 'Очистить'}
          </button>
          <button onClick={() => ask(null)}>Отмена</button>
        </div>
      )}
    </>
  )
}

function QueueRows({ s }: Props) {
  return s.q.items.length ? (
    <div key={s.queues.active} className="qrows">
      {s.q.items.map((t, i) => (
        <div
          key={i}
          className="qrow"
          data-current={s.q.index === i}
          onContextMenu={(e) => {
            e.preventDefault()
            s.setMenu({ x: e.clientX, y: e.clientY, target: t })
          }}
        >
          <button onClick={() => s.send(i === s.q.index ? { type: 'toggle' } : { type: 'select', index: i })}>
            {s.q.index === i ? s.q.playing ? <AudioLines size={14} /> : <Play size={13} /> : <small>{i + 1}</small>}
            <img src={t.image} alt="" loading="lazy" />
            <div className="identity">
              <b>{s.title(t)}</b>
              <small>{t.artist}</small>
            </div>
            <time>{fmtTime(i === s.q.index ? s.q.time : t.duration)}</time>
          </button>
          <Tool label="Убрать из очереди" icon={X} size={14} onClick={() => s.send({ type: 'remove', index: i })} />
        </div>
      ))}
    </div>
  ) : (
    <div className="qempty">
      <ListMusic size={30} />
      <b>Ни один трек ещё не запущен</b>
      <button onClick={() => s.navigate('playlists')}>Выбрать плейлист</button>
    </div>
  )
}
