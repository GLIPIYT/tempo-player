import { useT } from '../../i18n'
import { useSettings } from '../../state/settings'
import { SettingsSwitch } from './SettingsControls'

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
    <div className="set-note">{t('One pick after every 2–3 of your tracks when there’s a good match. Changes apply the next time you start the flow.')}</div>
  </div>
}
