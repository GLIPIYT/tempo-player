import { useState, type MouseEvent } from 'react'
import {
  ArrowLeft,
  Clock3,
  Ellipsis,
  Folder,
  Heart,
  LayoutGrid,
  List,
  Music2,
  Pause,
  Play,
  Shuffle,
  Star,
} from 'lucide-react'
import { fmtTime } from '../../utils/format'
import BrandIcon from '../../components/common/BrandIcon'
import CoverWheel from '../../components/library/CoverWheel'
import { Icon, SearchBox, SortBy } from '../../components/library/CatalogControls'
import { StorageMeter } from '../../components/library/StorageMeter'
import { ru } from '../../i18n/ru'
import { count, lengthOf, findText, randomCovers, isRecent } from '../collection/catalog'
import { avatar, samples, type Props, type Collection, type Song, type Studio } from './session'
import { icons, labels, visible, type Key } from './layout'

const t = (key: string) => ru[key] ?? key
const cache = { local: 209715200, youtube: 157286400, soundcloud: 4128221092, limit: 8388608000 }
const sourceNames: Record<string, string> = {
  local: 'Локальный файл',
  soundcloud: 'SoundCloud',
  youtube: 'YouTube Music',
}
const orders = {
  default: 'По умолчанию',
  artist: 'По исполнителю',
  title: 'По названию',
  plays: 'По прослушиваниям',
  time: 'По длительности',
}
const filters = ['Все треки', 'Недавние', 'Часто слушаете', 'Не прослушивали', 'Лайки']
const openMenu = (s: Studio, event: MouseEvent, target: Song | Collection) => {
  event.preventDefault()
  s.setMenu({ x: event.clientX, y: event.clientY, target })
}

export function Sidebar({ s }: Props) {
  function item(id: Key) {
    const Icon = icons[id]
    const current = s.page === 'music' ? s.area === id : id === 'settings' && s.page === 'layout'
    return (
      <button
        key={id}
        title={labels[id]}
        aria-current={current ? 'page' : undefined}
        onClick={() =>
          id === 'settings' ? s.go('layout') : id === 'collapse' ? s.collapse(!s.collapsed) : s.navigate(id)
        }
      >
        {id === 'account' ? <img alt="" src={avatar} /> : <Icon size={17} />}
        <span>{id === 'account' ? 'Глипи' : id === 'collapse' && s.collapsed ? 'Развернуть' : labels[id]}</span>
      </button>
    )
  }
  return (
    <nav className="studio-nav" aria-label="Боковая панель">
      {visible(s.layout, 'blocks').map((key) =>
        key === 'pinned' ? (
          <section key={key} className="pins">
            <h4>Плейлисты</h4>
            {s.list.map((p) => (
              <button
                key={p.title}
                title={p.title}
                aria-current={s.collection === p ? 'page' : undefined}
                onClick={() => s.navigate('playlists', p)}
                onContextMenu={(e) => openMenu(s, e, p)}
              >
                <img alt="" src={p.image} />
                <span>{p.title}</span>
              </button>
            ))}
          </section>
        ) : (
          <section key={key}>{visible(s.layout, key === 'navigation' ? 'navigation' : 'personal').map(item)}</section>
        )
      )}
    </nav>
  )
}

function Cards({ s, groups }: Props & { groups: Collection[] }) {
  const [query, search] = useState('')
  const entries = groups.filter((p) => findText(p.title, query))
  return (
    <div className="studio-cards">
      <div className="bar">
        <h1>{labels[s.area]}</h1>
        <SearchBox label="Найти" value={query} onChange={search} />
      </div>
      <div className="covers-grid">
        {entries.map((p) => (
          <article key={p.title} onContextMenu={(e) => openMenu(s, e, p)} className={p.kind}>
            <button onClick={() => s.navigate(s.area, p)}>
              <img src={p.image} alt="" />
              <b>{p.title}</b>
              <small>{count(p.items.length)}</small>
            </button>
            <button aria-label="Меню" onClick={(e) => openMenu(s, e, p)} className="card-more">
              <Ellipsis size={15} />
            </button>
            <button className="card-play" title="Воспроизвести все" onClick={() => s.start(p.items)}>
              <Play size={16} fill="currentColor" />
            </button>
          </article>
        ))}
      </div>
      {!entries.length && <div className="empty">Ничего не найдено</div>}
    </div>
  )
}

function SongTable({ s, items, grid }: Props & { items: Song[]; grid: boolean }) {
  return (
    <div className={grid ? 'song-grid' : 'song-list'}>
      {!grid && (
        <div className="song-row labels">
          <span>#</span>
          <span>Название</span>
          <span className="provider">Источник</span>
          <span className="added">Добавлено</span>
          <span className="plays">Прослушивания</span>
          <span />
          <Clock3 size={13} />
          <span />
        </div>
      )}
      {items.map((song, index) => {
        const active = s.song?.id === song.id
        const playing = active && s.q.playing
        const liked = s.likes.selected.has(song.id)
        return (
          <article
            className="song-row"
            key={song.id}
            data-current={active}
            onContextMenu={(e) => openMenu(s, e, song)}
            onDoubleClick={(e) => {
              if (!(e.target as Element).closest('button')) s.play(items, song)
            }}
          >
            {!grid && (
              <span className="index">
                {playing ? (
                  <span className="levels">
                    <i />
                    <i />
                    <i />
                  </span>
                ) : (
                  index + 1
                )}
              </span>
            )}
            <div className="song-name">
              <button
                className="song-art"
                aria-label={playing ? 'Пауза' : 'Включить ' + s.title(song)}
                aria-pressed={playing}
                onClick={() => s.play(items, song)}
              >
                <img src={song.image} alt="" loading="lazy" />
                <span>{playing ? <Pause size={15} /> : <Play size={15} />}</span>
              </button>
              <div className="identity">
                <button className="song-title" onClick={() => s.play(items, song)}>
                  {s.title(song)}
                </button>
                <small>
                  <button onClick={() => s.related(song, 'artist')}>{song.artist}</button>
                  {song.album && <span> · {song.album}</span>}
                </small>
              </div>
            </div>
            {!grid && (
              <>
                <span className="provider">
                  {song.source === 'local' ? (
                    <Music2 size={13} />
                  ) : (
                    <BrandIcon mark={song.source === 'youtube' ? 'youtubemusic' : 'soundcloud'} brand size={14} />
                  )}
                  {sourceNames[song.source]}
                </span>
                <span className="added">{new Date(song.added * 1000).toLocaleDateString('ru-RU')}</span>
                <span className="plays">{song.plays || '—'}</span>
              </>
            )}
            <Icon label="Лайк" pressed={liked} onClick={() => s.likes.toggle(song.id)}>
              <Heart size={15} fill={liked ? 'currentColor' : 'none'} />
            </Icon>
            <time>{fmtTime(song.duration)}</time>
            <button aria-label="Меню трека" className="song-more" onClick={(e) => openMenu(s, e, song)}>
              <Ellipsis size={15} />
            </button>
          </article>
        )
      })}
    </div>
  )
}

export function Music({ s }: Props) {
  const [covers] = useState(randomCovers)
  const [grid, setGrid] = useState(false)
  const [query, search] = useState('')
  const [source, setSource] = useState('all')
  const [filter, filterBy] = useState(0)
  const [order, sort] = useState<keyof typeof orders>('default')
  const p = s.collection
  const area = s.area
  if (!p && (area === 'artists' || area === 'albums' || area === 'playlists'))
    return <Cards s={s} groups={s.groups[area]} />
  const library = p?.items ?? (area === 'likes' ? samples.filter((t) => s.likes.selected.has(t.id)) : samples)
  const items = library.filter(
    (t) =>
      (source === 'all' || t.source === source) &&
      findText(s.title(t) + ' ' + t.artist + ' ' + t.album, query) &&
      [true, isRecent(t), t.plays > 0, !t.plays, s.likes.selected.has(t.id)][filter]
  )
  if (order !== 'default')
    items.sort((a, b) =>
      order === 'time'
        ? b.duration - a.duration
        : order === 'plays'
          ? b.plays - a.plays
          : order === 'artist'
            ? a.artist.localeCompare(b.artist, 'ru')
            : s.title(a).localeCompare(s.title(b), 'ru')
    )
  const basic = !p && area === 'library'
  return (
    <div className="library-page">
      <section
        className={'library-hero' + (basic ? '' : ' detail')}
        onContextMenu={(e) => {
          if (p) openMenu(s, e, p)
        }}
      >
        <div>
          {p && (
            <button className="back" onClick={() => s.navigate(area)}>
              <ArrowLeft size={15} />
              {labels[area]}
            </button>
          )}
          <h1>{p?.title ?? (area === 'home' ? 'Музыка этого часа' : area === 'account' ? 'Глипи' : labels[area])}</h1>
          <p>
            {count(library.length)}
            <i />
            {lengthOf(library)}
            <i />
            {count(new Set(library.map((t) => t.artist)).size, 'artists')}
          </p>
          {basic && <StorageMeter lang="ru" t={t} cache={cache} source={source} select={setSource} />}
          <div className="actions">
            <button className="listen" disabled={!items.length} onClick={() => s.start(items)}>
              <Play size={14} fill="currentColor" />
              Воспроизвести все
            </button>
            <Icon
              label="Перемешать"
              onClick={() => {
                if (!items.length) return
                s.start(items)
                s.send({ type: 'shuffle', seed: Date.now() })
              }}
            >
              <Shuffle size={17} />
            </Icon>
            {basic && (
              <label className="secondary source-select">
                <Folder size={14} />
                {source === 'all' ? 'Источники' : sourceNames[source]}
                <select aria-label="Источники" value={source} onChange={(e) => setSource(e.target.value)}>
                  <option value="all">Все источники</option>
                  {Object.entries(sourceNames).map(([id, name]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {p && (
              <>
                <Icon
                  label="В избранное"
                  pressed={s.stars.selected.has(p.title)}
                  onClick={() => s.stars.toggle(p.title)}
                >
                  <Star size={16} />
                </Icon>
                <button className="tool" aria-label="Меню" onClick={(e) => openMenu(s, e, p)}>
                  <Ellipsis size={16} />
                </button>
              </>
            )}
          </div>
        </div>
        {basic ? (
          <CoverWheel
            items={covers}
            active={(song) => s.q.playing && s.song?.id === song.id}
            t={t}
            play={(song) => s.play(covers, song)}
            artist={(song) => song.artist}
            artwork={(song) => <img alt="" src={song.image} decoding="async" draggable={false} />}
          />
        ) : (
          <img
            alt=""
            className="portrait"
            src={p?.image ?? (area === 'account' ? avatar : (library[0]?.image ?? avatar))}
          />
        )}
      </section>
      <div className="bar">
        {basic ? (
          <div className="filters">
            {filters.map((name, i) => (
              <button
                key={name}
                aria-pressed={filter === i}
                onClick={() => {
                  filterBy(i)
                  sort(i === 2 ? 'plays' : 'default')
                }}
              >
                {i === 4 && <Heart size={13} />}
                {name}
              </button>
            ))}
          </div>
        ) : (
          <h2>Треки</h2>
        )}
        <SearchBox label="Найти трек" value={query} onChange={search} />
        <SortBy value={order} options={orders} onChange={sort} />
        <div className="view-switch">
          <Icon label="Список" onClick={() => setGrid(false)} pressed={!grid}>
            <List size={16} />
          </Icon>
          <Icon label="Обложки" onClick={() => setGrid(true)} pressed={grid}>
            <LayoutGrid size={16} />
          </Icon>
        </div>
      </div>
      {items.length ? (
        <SongTable s={s} items={items} grid={grid} />
      ) : (
        <div className="empty">
          Треки не найдены
          <button
            onClick={() => {
              filterBy(0)
              search('')
              setSource('all')
            }}
          >
            Сбросить фильтры
          </button>
        </div>
      )}
    </div>
  )
}
