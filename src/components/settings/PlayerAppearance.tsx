import { Disc3 } from 'lucide-react'
import { useSettings } from '../../state/settings'
import { useT } from '../../i18n'
import { Segmented, SettingsSwitch, SliderRow } from './SettingsControls'
import { SettingsSection } from './SettingsSection'
import LyricsProgressColorPicker from './LyricsProgressColorPicker'
import './playerAppearance.css'

const positions = [
  'Top left',
  'Below mini player',
  'Top right',
  'Middle left',
  'Center',
  'Middle right',
  'Bottom left',
  'Bottom center',
  'Bottom right',
]
export function DesktopLyricsSettings() {
  const {
    settings: { miniPlayer: m },
    update,
  } = useSettings()
  const t = useT()
  return (
    <>
      <div className="set-row">
        <span className="set-row-label">{t('On-screen lyrics')}</span>
        <SettingsSwitch
          label={t('On-screen lyrics')}
          checked={m.miniLyricsEnabled}
          onClick={() => update({ miniPlayer: { miniLyricsEnabled: !m.miniLyricsEnabled } })}
        />
      </div>
      {m.miniLyricsEnabled && (
        <>
          <div className="set-row">
            <div>
              <span className="set-row-label">{t(positions[m.miniLyricsPosition])}</span>
              <div className="set-note">{t('Only for tracks with synced lyrics.')}</div>
            </div>
            <div className="mini-places" role="group" aria-label={t('Lyric position')}>
              {positions.map((label, j) => (
                <button
                  key={label}
                  type="button"
                  aria-label={t(label)}
                  title={t(label)}
                  aria-pressed={m.miniLyricsPosition === j}
                  onClick={() => update({ miniPlayer: { miniLyricsPosition: j } })}
                >
                  <i />
                </button>
              ))}
            </div>
          </div>
          <SliderRow
            label={t('Lyrics text size')}
            value={m.miniLyricsSize}
            min={14}
            max={36}
            step={1}
            display={m.miniLyricsSize + ' px'}
            onChange={(miniLyricsSize) => update({ miniPlayer: { miniLyricsSize } })}
          />
          <SliderRow
            label={t('Opacity')}
            value={m.miniLyricsOpacity}
            min={15}
            max={100}
            step={1}
            display={m.miniLyricsOpacity + '%'}
            onChange={(miniLyricsOpacity) => update({ miniPlayer: { miniLyricsOpacity } })}
          />
        </>
      )}
    </>
  )
}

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
  const toggle = (key: 'enabled' | 'ring' | 'theme' | 'gradient', label: string) => (
    <div className="set-row">
      <span className="set-row-label">{t(label)}</span>
      <SettingsSwitch label={t(label)} checked={d[key]} onClick={() => update({ disc: { [key]: !d[key] } })} />
    </div>
  )
  return (
    <SettingsSection defaultOpen title={t('Lyrics artwork')} icon={Disc3}>
      {toggle('enabled', 'Vinyl record')}
      {d.enabled && (
        <>
          {toggle('ring', 'Cover visualizer')}
          {d.ring && (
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
              {!d.theme && (
                <div className="set-row">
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
