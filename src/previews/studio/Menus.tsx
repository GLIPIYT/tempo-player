import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import {
  Check,
  ChevronRight,
  FileAudio,
  FileSymlink,
  Heart,
  ListMusic,
  PencilLine,
  SlidersHorizontal,
  X,
} from 'lucide-react'
import { icons, labels, visible, type Key, type Target } from './layout'
import { type Collection, type Menu, type Props, type Song, type Studio } from './session'
import { Accept, Slider, Toggle, Tool } from './controls'

function invoke(s: Studio, target: Menu['target'], key: Key) {
  s.setMenu(null)
  const group = 'kind' in target ? target : null
  const songs = 'kind' in target ? target.items : [target]
  const song = songs[0]
  if (!song) return
  switch (key) {
    case 'open':
      if (group)
        s.navigate(group.kind === 'playlist' ? 'playlists' : group.kind === 'artist' ? 'artists' : 'albums', group)
      break
    case 'all':
    case 'play':
      s.start(songs)
      break
    case 'shuffle':
      s.start(songs)
      s.send({ type: 'shuffle', seed: Date.now() })
      break
    case 'after':
    case 'add':
      songs.forEach((song) => s.send({ type: 'append', song, next: key === 'after' }))
      s.notify(key === 'after' ? 'Сыграет следующим' : 'Добавлено в очередь')
      break
    case 'heart':
      s.likes.toggle(song.id)
      break
    case 'star':
      if (group) s.stars.toggle(group.title)
      break
    case 'artist':
    case 'album':
      s.related(song, key)
      break
    case 'player':
    case 'save':
    case 'edit':
      s.edit({ kind: key, song })
      break
  }
}

export function MenuList({ s, target }: Props & { target: Collection | Song }) {
  const type: Target = 'kind' in target ? target.kind : 'song'
  const song = 'kind' in target ? target.items[0] : target
  const entries = visible(s.layout, type).filter(
    (id) => (id !== 'edit' || song?.source === 'local') && (id !== 'album' || song?.album)
  )
  return (
    <div className="menu-list">
      <header>
        <img src={target.image} alt="" />
        <div className="identity">
          <b>{'kind' in target ? target.title : s.title(target)}</b>
          <small>
            {'kind' in target
              ? labels[target.kind === 'artist' ? 'artists' : target.kind === 'album' ? 'albums' : 'playlists']
              : target.artist}
          </small>
        </div>
      </header>
      {entries.map((id) => {
        const Icon = icons[id]
        const active =
          id === 'heart' ? s.likes.selected.has(song.id) : id === 'star' && s.stars.selected.has(target.title)
        return (
          <button key={id} onClick={() => invoke(s, target, id)}>
            <Icon size={15} fill={active ? 'currentColor' : 'none'} />
            {active
              ? id === 'heart'
                ? 'Убрать из лайков'
                : 'Убрать из избранного'
              : id === 'heart'
                ? 'Добавить в лайки'
                : labels[id]}
            {['edit', 'player', 'save'].includes(id) && <ChevronRight size={14} />}
          </button>
        )
      })}
      {!entries.length && (
        <button
          onClick={() => {
            s.setMenu(null)
            s.go('layout')
          }}
        >
          Настроить меню
        </button>
      )}
    </div>
  )
}

export function Popup({ s, menu }: Props & { menu: Menu }) {
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = box.current!
    const fit = () => {
      el.style.left = Math.max(8, Math.min(menu.x, innerWidth - el.offsetWidth - 9)) + 'px'
      el.style.top = Math.max(8, Math.min(menu.y, innerHeight - el.offsetHeight - 9)) + 'px'
    }
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [menu])
  return (
    <div
      className="popup-layer"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) s.setMenu(null)
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div ref={box} className="popup">
        <MenuList s={s} target={menu.target} />
      </div>
    </div>
  )
}

const audio = /\.(wav|mp3|flac|ogg|opus|aac|m4a|aiff?|alac|wma|webm|mka)$/i
export function TrackDialog({ s }: Props) {
  const { kind, song } = s.editor!
  const settings = s.prefs[song.id] ?? {}
  const [name, rename] = useState(s.title(song))
  const [file, choose] = useState<File>()
  const [error, setError] = useState('')
  const [gain, volume] = useState(settings.gain ?? s.volume)
  const [speed, rate] = useState(settings.speed ?? 1)
  const [personalVolume, toggleVolume] = useState(settings.gain !== undefined)
  const [personalSpeed, toggleSpeed] = useState(settings.speed !== undefined)
  const dialog = useRef<HTMLDialogElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  const close = () => s.edit(null)
  function save() {
    if (kind === 'edit') s.updateTrack(song.id, { title: name.trim(), file: file?.name ?? settings.file })
    else s.updateTrack(song.id, { speed: personalSpeed ? speed : undefined, gain: personalVolume ? gain : undefined })
    s.notify(file ? 'Файл заменён в превью' : 'Сохранено в превью')
    close()
  }
  function addTo(p: Collection) {
    s.setList(s.list.map((l) => (l === p ? { ...l, items: [...l.items, song] } : l)))
    if (s.collection === p) s.navigate('playlists', { ...p, items: [...p.items, song] })
    s.notify('Добавлено в «' + p.title + '»')
    close()
  }
  function outside(e: MouseEvent) {
    if (e.target === dialog.current) close()
  }
  return (
    <dialog className="edit" ref={dialog} onMouseDown={outside} onCancel={close}>
      <section>
        <header>
          <h2>
            {kind === 'edit' ? (
              <PencilLine size={17} />
            ) : kind === 'player' ? (
              <SlidersHorizontal size={17} />
            ) : (
              <ListMusic size={17} />
            )}
            {labels[kind]}
          </h2>
          <Tool icon={X} label="Закрыть" onClick={close} />
        </header>
        <div className="edit-track">
          <img alt="" src={song.image} />
          <div className="identity">
            {kind === 'edit' ? (
              <input aria-label="Название трека" value={name} onChange={(e) => rename(e.target.value)} />
            ) : (
              <b>{s.title(song)}</b>
            )}
            <small>{song.artist}</small>
          </div>
          {s.likes.selected.has(song.id) && <Heart size={16} fill="currentColor" />}
        </div>
        {kind === 'save' ? (
          s.list.map((p) => {
            const added = p.items.some((t) => t.id === song.id)
            return (
              <button className="add-list" key={p.title} onClick={() => addTo(p)} disabled={added}>
                <img alt="" src={p.image} />
                <span>{p.title}</span>
                {added && <Check size={16} />}
              </button>
            )
          })
        ) : kind === 'edit' ? (
          <>
            <div className="file-pick">
              <small>Аудиофайл</small>
              <div>
                <FileAudio size={19} />
                <span>{settings.file ?? song.artist + ' — ' + song.title + '.mp3'}</span>
              </div>
              {file && (
                <div className="new-file">
                  <FileSymlink size={19} />
                  <span>{file.name}</span>
                  <Tool icon={X} label="Отменить замену" onClick={() => choose(undefined)} />
                </div>
              )}
              <input
                ref={picker}
                type="file"
                hidden
                accept="audio/*,.opus,.flac,.m4a,.ogg,.wav,.aac,.mp3"
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  e.target.value = ''
                  if (!f) return
                  if (!f.size || !(f.type.startsWith('audio/') || audio.test(f.name))) {
                    setError('Выбери непустой аудиофайл.')
                    return
                  }
                  setError('')
                  choose(f)
                }}
              />
              <button onClick={() => picker.current?.click()}>
                <FileSymlink size={15} />
                Заменить файл
              </button>
              {error && <p role="alert">{error}</p>}
            </div>
            <p>Обложка, лайки, плейлисты, история и настройки трека сохранятся.</p>
            <p className="demo-caption">В превью меняется только имя файла. Музыка на диске останется без изменений.</p>
          </>
        ) : (
          <>
            <Toggle label="Своя громкость" on={personalVolume} set={toggleVolume} />
            {personalVolume && <Slider label="Громкость" value={gain} set={volume} />}
            <Toggle label="Своя скорость" on={personalSpeed} set={toggleSpeed} />
            {personalSpeed && (
              <Slider label="Скорость" min={0.5} max={2} step={0.05} value={speed} unit="×" set={rate} />
            )}
          </>
        )}
        {kind !== 'save' && (
          <footer>
            <button onClick={close}>Отмена</button>
            <Accept disabled={!name.trim() || !!error} onClick={save}>
              {file ? 'Заменить и сохранить' : 'Сохранить'}
            </Accept>
          </footer>
        )}
      </section>
    </dialog>
  )
}
