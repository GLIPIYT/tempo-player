import { useState } from 'react'
import { createPortal } from 'react-dom'
import { ThumbsDown, Undo2 } from 'lucide-react'
import { restoreFlowTrack, useFlowDislikes } from '../../features/home/flowFeedback'
import Modal from '../common/Modal'
import { toast } from '../common/Toast'
import { useT } from '../../i18n'
import { useSettings } from '../../state/settings'
import { useSettingTarget } from './SettingsSection'
import { CommitSlider, SettingsSwitch } from './SettingsControls'

export default function FlowSwitch() {
  const { settings, update } = useSettings()
  const t = useT()
  const target = useSettingTarget()
  const enabled = settings.soundcloud.mixSoundCloudIntoFlow
  const excluded = useFlowDislikes()
  const [managing, setManaging] = useState(false)
  const label = t('Mix SoundCloud recommendations into My flow')
  return <div className="flow-preference">
    <div className="set-row">
      <span className="set-row-label">{label}</span>
      <SettingsSwitch label={label} checked={enabled}
        onClick={() => update({ soundcloud: { mixSoundCloudIntoFlow: !enabled } })} />
    </div>
    {(enabled || target?.field === 'Library tracks per SoundCloud pick') && <CommitSlider label={t('Library tracks per SoundCloud pick')}
      min={0} max={10} step={1} value={settings.soundcloud.flowLocalTracks}
      format={value => String(value)}
      onCommit={flowLocalTracks => update({ soundcloud: { flowLocalTracks } })} />}
    <div className="set-note">{enabled && t('At zero, only SoundCloud tracks play.') + ' '}{t('Offline, My flow plays music saved on this computer.')}</div>
    {(enabled || target?.field === 'Look up tracks on MusicBrainz') && <>
      <div className="set-row" data-setting="Look up tracks on MusicBrainz">
        <span className="set-row-label">{t('Look up tracks on MusicBrainz')}</span>
        <SettingsSwitch label={t('Look up tracks on MusicBrainz')} checked={settings.soundcloud.flowMusicBrainz}
          onClick={() => update({ soundcloud: { flowMusicBrainz: !settings.soundcloud.flowMusicBrainz } })} />
      </div>
      <div className="set-note">{t('Sends the artist and title or ISRC of public SoundCloud tracks to MusicBrainz for tags and recording details.')}</div>
    </>}
    {excluded.length > 0 && <button type="button" data-setting="Excluded from My flow" className="btn btn-ghost flow-excluded-open" onClick={() => setManaging(true)}>
      <ThumbsDown size={14} />{t('Excluded from My flow')} · {excluded.length}
    </button>}
    {managing && excluded.length > 0 && createPortal(
      <Modal open onClose={() => setManaging(false)} title={t('Excluded from My flow')} className="flow-excluded">
        {excluded.map(row => <div key={row.key} className="flow-excluded-row">
          <div><strong>{row.title}</strong><small>{row.artist}</small></div>
          <button type="button" className="icon-btn" title={t('Restore to My flow')}
            aria-label={t('Restore to My flow') + ' · ' + row.title} onClick={() => {
              try {
                restoreFlowTrack(row.key)
                if (excluded.length === 1) setManaging(false)
              } catch { toast.show(t('Could not save your rating'), 'error') }
            }}><Undo2 size={16} /></button>
        </div>)}
      </Modal>, document.body)}
  </div>
}
