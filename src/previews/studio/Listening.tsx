import { useEffect, useRef, useState, type CSSProperties } from 'react'
import {
  AudioLines,
  ChevronDown,
  ChevronUp,
  Disc3,
  Maximize2,
  MicVocal,
  Minimize2,
  MonitorPlay,
  Settings2,
  X,
} from 'lucide-react'
import { BasicControls, Seek } from './Playback'
import { Tool, Slider, Toggle, Options, Choice } from './controls'
import { Spectrum, palette } from './Spectrum'
import companion from '../../assets/companions/dancing-cat.gif'
import { samples, type Props, type Studio } from './session'

// Original sample text and synthetic cue times for the preview only.
const lines = [
  'За окнами гаснут огни',
  'Бежит по стеклу вода',
  'Последний трамвай звенит',
  'Уходит за поворот',
  'Мы снова одни в этом городе',
  'И ночь остаётся с нами',
  'Свет фонарей на ладони',
  'Под тихий шум проводов',
  'Пускай ещё пару минут',
  'Нас ищет пустая дорога',
  'Пока не проснулся весь город',
  'Пока не растаял рассвет',
]
const interval = 4.5
function cue(s: Studio) {
  return s.song && s.song.id !== 93 ? Math.floor(s.q.time / interval) : -1
}

function StillCompanion() {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const image = new Image()
    const canvas = ref.current!
    image.onload = () => {
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      canvas.getContext('2d')?.drawImage(image, 0, 0)
    }
    image.src = companion
    return () => {
      image.onload = null
    }
  }, [])
  return <canvas ref={ref} className="pet" aria-hidden="true" />
}

function Disc({ s }: Props) {
  const v = s.vinyl
  if (!s.song) return null
  return (
    <div className={'disc-scene' + (v.enabled ? ' vinyl' : '')}>
      {v.enabled && v.ring && <Spectrum s={s} />}
      <div className="record" data-playing={s.q.playing}>
        <img alt={s.title(s.song)} src={s.song.image} />
        {v.enabled && <i />}
      </div>
      {v.companion && <StillCompanion />}
    </div>
  )
}

function DiscSettings({ s }: Props) {
  const v = s.vinyl
  const set = (change: Partial<typeof v>) => s.setVinyl({ ...v, ...change })
  const [a, b] = palette(v, s.light)
  return (
    <div className="listen-settings">
      <Options title="Обложка в лирике" icon={Disc3}>
        <Toggle label="Виниловая пластинка" on={v.enabled} set={(enabled) => set({ enabled })} />
        <Toggle label="Компаньон" on={v.companion} set={(companion) => set({ companion })} />
      </Options>
      <Options title="Визуализатор обложки" icon={AudioLines}>
        <Toggle label="Вокруг пластинки" disabled={!v.enabled} on={v.ring && v.enabled} set={(ring) => set({ ring })} />
        {!v.enabled && <p>Включи виниловую пластинку.</p>}
        {v.enabled && v.ring && (
          <>
            <Choice items={['Столбики', 'Линия', 'Волна']} value={v.kind} set={(kind) => set({ kind })} />
            <Slider label="Высота" min={5} value={v.height} set={(height) => set({ height })} />
            <Slider label="Сглаживание" value={v.smooth} set={(smooth) => set({ smooth })} />
            <Toggle label="Цвет темы" on={v.theme} set={(theme) => set({ theme })} />
            <Toggle label="Градиент по частотам" on={v.gradient} set={(gradient) => set({ gradient })} />
            <div className="palette">
              <input
                title="Цвет низких частот"
                type="color"
                disabled={v.theme}
                value={a}
                onChange={(e) => set({ first: e.target.value })}
              />
              <i style={{ background: 'linear-gradient(90deg,' + a + ',' + b + ')' }} />
              {v.gradient && (
                <input
                  title="Цвет высоких частот"
                  type="color"
                  disabled={v.theme}
                  value={b}
                  onChange={(e) => set({ second: e.target.value })}
                />
              )}
            </div>
            {v.gradient && (
              <div className="freq">
                <span>Низкие</span>
                <span>Высокие</span>
              </div>
            )}
          </>
        )}
      </Options>
    </div>
  )
}

function StartSample({ s }: Props) {
  return (
    <button className="start-sample" onClick={() => s.start(samples)}>
      Включить пример с текстом
    </button>
  )
}

export function Lyrics({ s }: Props) {
  const [panel, show] = useState(true)
  const current = cue(s)
  return (
    <div className="listening">
      <div className="theatre" style={{ '--image': s.song ? 'url("' + s.song.image + '")' : 'none' } as CSSProperties}>
        <header>
          <span>
            <MicVocal size={15} />
            Лирика · демотекст
          </span>
          <Tool icon={Settings2} label="Настроить обложку" active={panel} onClick={() => show(!panel)} />
          <Tool icon={X} label="Закрыть" onClick={() => s.go('music')} />
        </header>
        <div className="stage">
          <div className="record-wrap">
            <Disc s={s} />
            {s.song && (
              <div className="identity">
                <b>{s.title(s.song)}</b>
                <small>{s.song.artist}</small>
              </div>
            )}
            <Seek s={s} slim />
            <BasicControls s={s} />
          </div>
          {current < 0 ? (
            <div className="no-words">
              Нет синхронизированного текста
              <StartSample s={s} />
            </div>
          ) : (
            <div className="words">
              <div style={{ transform: 'translateY(calc(-1 * var(--line-h) * ' + current + '))' }}>
                {Array.from({ length: Math.ceil((s.song?.duration ?? 0) / interval) }, (_, i) => (
                  <button
                    key={i}
                    data-active={current === i}
                    onClick={() => s.send({ type: 'seek', time: i * interval })}
                  >
                    {lines[i % lines.length]}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
      {panel && <DiscSettings s={s} />}
    </div>
  )
}

const places = [
  'Сверху слева',
  'Под мини-плеером',
  'Сверху справа',
  'Слева',
  'По центру',
  'Справа',
  'Снизу слева',
  'Снизу по центру',
  'Снизу справа',
]
export function Desktop({ s }: Props) {
  const [large, zoom] = useState(false)
  useEffect(() => {
    if (!large) return
    function back(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.stopPropagation()
        zoom(false)
      }
    }
    window.addEventListener('keydown', back, true)
    return () => window.removeEventListener('keydown', back, true)
  }, [large])
  const o = s.overlay
  const set = (change: Partial<typeof o>) => s.setOverlay({ ...o, ...change })
  const i = cue(s)
  const x = o.position % 3,
    y = Math.floor(o.position / 3)
  const position = {
    left: ['4%', '50%', '96%'][x],
    top: [o.position === 1 ? (o.expanded ? '160px' : '43px') : '5%', '50%', '95%'][y],
    translate: ['0', '-50%', '-100%'][x] + ' ' + ['0', '-50%', '-100%'][y],
    opacity: o.opacity / 100,
    fontSize: o.size,
    textAlign: (['left', 'center', 'right'] as const)[x],
  }
  return (
    <div className="desktop-page">
      <section className="screen-frame">
        <header>
          <h2>
            <MonitorPlay size={19} />
            Рабочий стол
          </h2>
          <button onClick={() => zoom(true)}>
            <Maximize2 size={14} />
            На весь экран
          </button>
        </header>
        <div className={'sample-screen' + (large ? ' fullscreen' : '')}>
          {o.enabled && (
            <>
              <div className="mini-sim" data-open={o.expanded}>
                <button
                  className="mini-pull"
                  title={o.expanded ? 'Свернуть' : 'Раскрыть'}
                  onClick={() => set({ expanded: !o.expanded })}
                >
                  {o.expanded ? (
                    <ChevronUp size={15} />
                  ) : (
                    <>
                      <AudioLines size={14} />
                      <ChevronDown size={14} />
                    </>
                  )}
                </button>
                {o.expanded && (
                  <div className="mini-card">
                    {s.song && <img alt="" src={s.song.image} />}
                    <div className="identity">
                      <b>{s.song ? s.title(s.song) : 'Ничего не играет'}</b>
                      <small>{s.song?.artist}</small>
                    </div>
                    <BasicControls s={s} />
                    <Seek s={s} slim />
                  </div>
                )}
              </div>
              {o.lines && o.synced && i >= 0 && (
                <div className="lyric-strip" style={position}>
                  {[i - 1, i].map((n) =>
                    n < 0 ? null : (
                      <span key={n} className={n === i ? 'incoming' : 'outgoing'}>
                        {lines[n % lines.length]}
                      </span>
                    )
                  )}
                </div>
              )}
            </>
          )}
          {large && (
            <Tool className="shrink" icon={Minimize2} label="Вернуться к настройкам" onClick={() => zoom(false)} />
          )}
        </div>
        <footer>
          <span>{i < 0 ? 'У трека нет синхронизированного текста' : 'Синхронизация · демотекст'}</span>
          {i < 0 ? (
            <StartSample s={s} />
          ) : (
            <button onClick={() => s.send({ type: 'seek', time: ((i + 1) * interval) % (s.song?.duration || 1) })}>
              Следующая строка
            </button>
          )}
        </footer>
      </section>
      <div className="listen-settings">
        <Options title="Мини-плеер" icon={MonitorPlay}>
          <Toggle label="Включить мини-плеер" on={o.enabled} set={(enabled) => set({ enabled })} />
          <Toggle
            label="Раскрыть окно"
            disabled={!o.enabled}
            on={o.expanded && o.enabled}
            set={(expanded) => set({ expanded })}
          />
        </Options>
        <Options title="Строка на экране" icon={MicVocal}>
          <Toggle
            label="Показывать текст"
            disabled={!o.enabled}
            on={o.lines && o.enabled}
            set={(lines) => set({ lines })}
          />
          {o.enabled && o.lines && (
            <>
              <div className="places">
                {places.map((label, j) => (
                  <button
                    key={label}
                    aria-label={label}
                    title={label}
                    aria-pressed={o.position === j}
                    onClick={() => set({ position: j })}
                  >
                    <i />
                  </button>
                ))}
              </div>
              <p>
                {places[o.position]}
                {o.position === 1 ? ' · сдвигается при раскрытии' : ''}
              </p>
              <Slider label="Размер" min={14} max={36} unit=" пкс" value={o.size} set={(size) => set({ size })} />
              <Slider label="Непрозрачность" min={15} value={o.opacity} set={(opacity) => set({ opacity })} />
              <Toggle label="Пример без таймингов" set={(v) => set({ synced: !v })} on={!o.synced} />
            </>
          )}
        </Options>
      </div>
    </div>
  )
}
