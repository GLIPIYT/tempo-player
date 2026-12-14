import { useEffect, type CSSProperties } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Image,
  LayoutDashboard,
  LibraryBig,
  MicVocal,
  MonitorPlay,
  Moon,
  PanelBottom,
  PanelRight,
  RectangleHorizontal,
  Sun,
} from 'lucide-react'
import '../../styles/global.css'
import '../../styles/theme.css'
import '../../components/common/collectionDesign.css'
import '../../components/library/catalog.css'
import '../../components/library/libraryHero.css'
import { modeNames, pages, useSession, type Mode, type Page, type Props } from './session'
import { Tool } from './controls'
import { Music, Sidebar } from './Music'
import { Player, QueuePanel } from './Playback'
import { Popup, TrackDialog } from './Menus'
import { Desktop, Lyrics } from './Listening'
import Arrange from './Arrange'
import './studio.css'
import './playback.css'
import './listening.css'

const modes = { horizontal: PanelBottom, floating: RectangleHorizontal, vertical: PanelRight }
const nav = { music: LibraryBig, lyrics: MicVocal, mini: MonitorPlay, layout: LayoutDashboard }

function Top({ s }: Props) {
  return (
    <header className="top">
      <button className="brand" onClick={() => s.navigate('library')} title="Библиотека">
        <img src="/src-tauri/icons/64x64.png" alt="" />
        Tempo<small>Превью</small>
      </button>
      <div className="segment modes">
        {(Object.keys(modes) as Mode[]).map((id) => {
          const Icon = modes[id]
          return (
            <button key={id} title={modeNames[id]} aria-pressed={s.mode === id} onClick={() => s.changeMode(id)}>
              <Icon size={15} />
              <span>{modeNames[id]}</span>
            </button>
          )
        })}
      </div>
      <nav>
        {(Object.keys(nav) as Page[]).map((page) => (
          <Tool key={page} icon={nav[page]} label={pages[page]} active={s.page === page} onClick={() => s.go(page)}>
            <span>{pages[page]}</span>
          </Tool>
        ))}
        <i />
        <Tool icon={Image} label="Обои" active={s.wall} onClick={() => s.setWall(!s.wall)} />
        <Tool
          icon={s.light ? Moon : Sun}
          label={s.light ? 'Тёмная тема' : 'Светлая тема'}
          onClick={() => s.setLight(!s.light)}
        />
      </nav>
    </header>
  )
}

function StudioApp() {
  const s = useSession()
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.defaultPrevented || s.editor) return
      if (e.key === 'Escape') {
        if (s.menu) s.setMenu(null)
        else if (s.showQueue && s.mode !== 'vertical') s.toggleQueue()
        else s.go('music')
      }
      if (
        e.code === 'Space' &&
        !e.repeat &&
        !(e.target as HTMLElement).closest('input,select,button,textarea,[contenteditable]')
      ) {
        e.preventDefault()
        s.send({ type: 'toggle' })
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [s])
  return (
    <div
      className="studio"
      data-mode={s.mode}
      data-page={s.page}
      data-compact={s.collapsed}
      data-wall={s.wall}
      style={{ '--vertical-w': s.width + 'px' } as CSSProperties}
    >
      <Top s={s} />
      <Sidebar s={s} />
      <div className="arena">
        <main key={[s.page, s.area, s.collection?.title].join(':')}>
          {s.page === 'music' ? (
            <div className="media-catalog page">
              <Music s={s} />
            </div>
          ) : s.page === 'layout' ? (
            <Arrange s={s} />
          ) : s.page === 'lyrics' ? (
            <Lyrics s={s} />
          ) : (
            <Desktop s={s} />
          )}
        </main>
        {s.showQueue && s.mode !== 'vertical' && <QueuePanel s={s} />}
        {s.notice && (
          <div role="status" key={s.notice} className="toast">
            {s.notice}
          </div>
        )}
      </div>
      <Player s={s} />
      {s.editor && <TrackDialog s={s} />}
      {s.menu && <Popup s={s} menu={s.menu} />}
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<StudioApp />)
