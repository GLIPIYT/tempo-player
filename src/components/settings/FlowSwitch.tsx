import { useT } from '../../i18n'
import { useSettings } from '../../state/settings'
import { CommitSlider, SettingsSwitch } from './SettingsControls'

export default function FlowSwitch() {
  const { settings, update } = useSettings()
  const t = useT()
  const enabled = settings.soundcloud.mixSoundCloudIntoFlow
  const label = t('Mix SoundCloud recommendations into My flow')
  return <div className="flow-preference">
    <div className="set-row">
      <span className="set-row-label">{label}</span>
      <SettingsSwitch label={label} checked={enabled}
        onClick={() => update({ soundcloud: { mixSoundCloudIntoFlow: !enabled } })} />
    </div>
    {enabled && <CommitSlider label={t('Library tracks per SoundCloud pick')}
      min={0} max={10} step={1} value={settings.soundcloud.flowLocalTracks}
      format={value => String(value)}
      onCommit={flowLocalTracks => update({ soundcloud: { flowLocalTracks } })} />}
    <div className="set-note">{enabled && t('At zero, only SoundCloud tracks play.') + ' '}{t('Offline, My flow plays music saved on this computer.')}</div>
  </div>
}
