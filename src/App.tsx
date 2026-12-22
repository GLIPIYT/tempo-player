import { useState, type CSSProperties } from 'react'
import PageOutlet from './app/PageOutlet'
import AppBackgroundEffects from './app/AppBackgroundEffects'
import Sidebar from './components/layout/Sidebar'
import TopBar from './components/layout/TopBar'
import PlayerBar from './components/layout/PlayerBar'
import TitleBar from './components/layout/TitleBar'
import ListeningHistoryHost from './features/listening-history/ListeningHistoryHost'
import YearRecapHost from './features/year-recap/YearRecapHost'
import Onboarding from './components/onboarding/Onboarding'
import FlowBridge from './features/home/FlowBridge'
import PresenceBridge from './components/integration/PresenceBridge'
import LyricsAnalysisBridge from './components/integration/LyricsAnalysisBridge'
import MiniPlayerBridge from './components/integration/MiniPlayerBridge'
import SystemBridge from './components/integration/SystemBridge'
import LoudnessBridge from './components/integration/LoudnessBridge'
import ContextMenuHost from './components/common/ContextMenu'
import TrackDragLayer from './dnd/trackDrag'
import { NavProvider } from './state/nav'
import { SettingsProvider, useSettings } from './state/settings'
import { I18nProvider } from './i18n'
import { ThemeApply } from './theme/engine'
import UpdateWatcher from './updater/UpdateWatcher'
import CacheToasts from './soundcloud/CacheToasts'
import CacheChoiceDialog from './soundcloud/CacheChoiceDialog'
import YtdlpBootstrapper from './providers/YtdlpBootstrapper'
import SaveToasts from './youtube/SaveToasts'
import SavePickDialog from './youtube/SavePickDialog'
import CacheArtistDialog from './soundcloud/CacheArtistDialog'
import { ToastHost } from './components/common/Toast'
import './styles/app.css'
import './styles/collections.css'
import './styles/home.css'
import './components/layout/playerModes.css'

function Shell() {
  const { settings: { player, profile } } = useSettings()
  const [updatesReady, setUpdatesReady] = useState(false)
  return (
    <>
      <div className="app-root">
        <TitleBar />
        <div className="app-shell" data-player-mode={player.mode} data-edge-wave={player.mode === 'horizontal' && player.waveform && player.barStyle === 'modern' || undefined}
          style={{ '--vertical-width': player.width + 'px' } as CSSProperties}>
          <Sidebar />
          <div className="app-main">
            <TopBar />
            <main className="app-content">
              <PageOutlet />
            </main>
          </div>
          <PlayerBar />
        </div>
        <AppBackgroundEffects />
        <LyricsAnalysisBridge />
        <PresenceBridge />
        <MiniPlayerBridge />
        <SystemBridge />
        <LoudnessBridge />
        <FlowBridge />
        {profile.onboarded && <UpdateWatcher onReady={setUpdatesReady} />}
        <CacheToasts />
        <CacheChoiceDialog />
        <CacheArtistDialog />
        <YtdlpBootstrapper />
        <SaveToasts />
        <SavePickDialog />
      </div>
      {/* Fixed-position overlays live outside .app-root: applyFont() sets a zoom
          on it for the UI scale preference, and a zoomed ancestor makes
          position:fixed resolve against that ancestor instead of the viewport,
          which dragged the ghost away from the cursor. */}
      <TrackDragLayer />
      <ToastHost />
      <ContextMenuHost />
      <ListeningHistoryHost />
      <YearRecapHost updatesReady={updatesReady} />
    </>
  )
}

export default function App() {
  return (
    <SettingsProvider>
      <I18nProvider>
        <ThemeApply />
        <NavProvider>
          <Onboarding><Shell /></Onboarding>
        </NavProvider>
      </I18nProvider>
    </SettingsProvider>
  )
}
