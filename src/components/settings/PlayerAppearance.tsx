import { Disc3 } from 'lucide-react'
import { useSettings } from '../../state/settings'
import { useT } from '../../i18n'
import { Segmented, SettingsSwitch, SliderRow } from './SettingsControls'
import { SettingsSection, useSettingTarget } from './SettingsSection'
import LyricsProgressColorPicker from './LyricsProgressColorPicker'
import './playerAppearance.css'

export function PlayerMode() {
  const {
    settings: { player },
    update,
  } = useSettings()
  const t = useT()
  return (
    <div className="set-row player-mode-select">
      <span className="set-row-label">{t('Player layout')}</span>
      <Segmented
        value={player.mode}
        label={t('Player layout')}
        options={[
          { value: 'horizontal', label: t('Horizontal') },
          { value: 'floating', label: t('Floating') },
          { value: 'vertical', label: t('Vertical') },
        ]}
        onChange={(mode: typeof player.mode) => update({ player: { mode } })}
      />
    </div>
  )
}

export function VinylSettings() {
  const {
    settings: { disc: d },
    update,
  } = useSettings()
  const t = useT()
  const hit = useSettingTarget()
  const field = hit?.cards[0] === t('Lyrics artwork') ? hit.field : null
  const toggle = (key: 'enabled' | 'ring' | 'theme' | 'gradient', label: string) => (
    <div className="set-row">
      <span className="set-row-label">{t(label)}</span>
      <SettingsSwitch label={t(label)} checked={d[key]} onClick={() => update({ disc: { [key]: !d[key] } })} />
    </div>
  )
  return (
    <SettingsSection defaultOpen title={t('Lyrics artwork')} icon={Disc3}>
      {toggle('enabled', 'Vinyl record')}
      {(d.enabled || (field && field !== 'Vinyl record')) && (
        <>
          {toggle('ring', 'Cover visualizer')}
          {(d.ring || (field && field !== 'Vinyl record' && field !== 'Cover visualizer')) && (
            <>
              <div className="set-row">
                <span className="set-row-label">{t('Style')}</span>
                <Segmented
                  value={d.style}
                  options={[
                    { value: 'bars', label: t('Bars') },
                    { value: 'line', label: t('Line') },
                    { value: 'wave', label: t('Wave') },
                  ]}
                  onChange={(style: typeof d.style) => update({ disc: { style } })}
                />
              </div>
              <SliderRow
                label={t('Maximum height')}
                value={d.height}
                min={5}
                max={100}
                step={1}
                display={d.height + '%'}
                onChange={(height) => update({ disc: { height } })}
              />
              <SliderRow
                label={t('Smoothing')}
                value={d.smoothing}
                min={0}
                max={100}
                step={1}
                display={d.smoothing + '%'}
                onChange={(smoothing) => update({ disc: { smoothing } })}
              />
              {toggle('theme', 'Use theme color')}
              {toggle('gradient', 'Frequency gradient')}
              {(!d.theme || field === 'Color') && (
                <div className="set-row" data-setting="Color">
                  <span className="set-row-label">{t(d.gradient ? 'Low to high frequencies' : 'Color')}</span>
                  <div className="disc-palette">
                    <LyricsProgressColorPicker value={d.first} onCommit={(first) => update({ disc: { first } })} />
                    {d.gradient && (
                      <>
                        <i style={{ background: 'linear-gradient(90deg,' + d.first + ',' + d.second + ')' }} />
                        <LyricsProgressColorPicker
                          value={d.second}
                          onCommit={(second) => update({ disc: { second } })}
                        />
                      </>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </>
      )}
    </SettingsSection>
  )
}
