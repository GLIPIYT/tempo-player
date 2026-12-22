import { useState } from 'react'
import { ArrowDown, ArrowUp, Eye, EyeOff, GripVertical, LayoutDashboard, RotateCcw } from 'lucide-react'
import { Choice, Tool } from './controls'
import {
  defaults,
  groupNames,
  icons,
  labels,
  move,
  playerGroups,
  sideGroups,
  targets,
  toggleEntry,
  type Group,
} from './layout'
import { MenuList } from './Menus'
import { changeOrder, startDrag } from './Playback'
import { samples, type Props } from './session'

function Column({ s, group }: Props & { group: Group }) {
  const [over, setOver] = useState(-1)
  const rows = s.layout[group]
  return (
    <section
      className="order-column"
      onDragOver={(e) => e.preventDefault()}
      onDragLeave={(e) => {
        if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setOver(-1)
      }}
      onDrop={(e) => {
        changeOrder(s, e, group, rows.length)
        setOver(-1)
      }}
    >
      <h3>
        {groupNames[group]}
        <small>{rows.filter((item) => !item.hidden).length}</small>
      </h3>
      {rows.map(({ key, hidden }, i) => {
        const Icon = icons[key]
        const shift = (by: number) => s.arrange(move(s.layout, group, key, group, i + by))
        return (
          <div
            className="order-item"
            key={key}
            data-hidden={hidden}
            data-over={over === i}
            draggable
            onDragStart={(e) => startDrag(e, group, key)}
            onDragEnd={() => setOver(-1)}
            onDragOver={(e) => {
              e.preventDefault()
              setOver(i)
            }}
            onDrop={(e) => {
              changeOrder(s, e, group, i)
              setOver(-1)
            }}
          >
            <GripVertical size={15} />
            <Icon size={16} />
            <span>{labels[key]}</span>
            <div className="arrows">
              <Tool icon={ArrowUp} size={13} label="Вверх" disabled={!i} onClick={() => shift(-1)} />
              <Tool icon={ArrowDown} size={13} label="Вниз" disabled={i === rows.length - 1} onClick={() => shift(1)} />
            </div>
            <Tool
              icon={hidden ? EyeOff : Eye}
              size={15}
              label={(hidden ? 'Показать' : 'Скрыть') + ' · ' + labels[key]}
              onClick={() => s.arrange(toggleEntry(s.layout, group, key))}
            />
          </div>
        )
      })}
      {!rows.length && <div className="drop-empty">Перетащи сюда кнопку</div>}
    </section>
  )
}

export default function Arrange({ s }: Props) {
  const [section, select] = useState(0)
  const [entity, pick] = useState(0)
  const kind = targets[entity]
  const groups: Group[] = section === 0 ? playerGroups : section === 1 ? ['blocks', ...sideGroups] : [kind]
  function reset() {
    const next = { ...s.layout }
    groups.forEach((g) => {
      next[g] = defaults[g]
    })
    s.arrange(next)
    s.notify('Исходное расположение восстановлено')
  }
  const sample =
    kind === 'song'
      ? samples[5]
      : kind === 'artist'
        ? s.groups.artists[0]
        : kind === 'playlist'
          ? s.groups.playlists[0]
          : s.groups.albums[0]
  return (
    <div className="reorder">
      <header>
        <h1>
          <LayoutDashboard size={23} />
          Расположение
        </h1>
        <button onClick={reset}>
          <RotateCcw size={14} />
          Сбросить раздел
        </button>
      </header>
      <Choice items={['Плеер', 'Боковая панель', 'Меню по ПКМ']} value={section} set={select} />
      <p>
        {
          [
            'Перетаскивай кнопки между группами или прямо в плеере. Правый клик в плеере скрывает кнопку.',
            'Перемещай целые блоки и меняй порядок кнопок внутри них. Глаз скрывает элемент.',
            'Выбери, где открывается меню. Перетащи нужные действия выше или скрой их.',
          ][section]
        }
      </p>
      {section === 2 && <Choice items={targets.map((id) => groupNames[id])} value={entity} set={pick} />}
      <div key={section + '-' + kind} className={'order-grid' + (section === 2 ? ' with-menu' : '')}>
        {groups.map((key) => (
          <Column key={key} group={key} s={s} />
        ))}
        {section === 2 && (
          <div className="sample-menu">
            <MenuList s={s} target={sample} />
          </div>
        )}
      </div>
    </div>
  )
}
