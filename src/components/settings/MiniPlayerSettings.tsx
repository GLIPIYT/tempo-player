import { Blend, Move, PictureInPicture2, Type } from 'lucide-react'
import { useT } from '../../i18n'
import { clampMiniShowMs, useSettings, type AppSettings } from '../../state/settings'
import LyricsProgressColorPicker from './LyricsProgressColorPicker'
import { CommitSlider, Segmented, SettingsSwitch, SliderRow } from './SettingsControls'
import { SettingsSection, useSettingTarget } from './SettingsSection'

const positions = [
  'Top left', 'Below mini player', 'Top right',
  'Middle left', 'Center', 'Middle right',
  'Bottom left', 'Bottom center', 'Bottom right',
]

function Toggle({ label, checked, onChange }: {
  label: string
  checked: boolean
  onChange: (enabled: boolean) => void
}) {
  return (
    <div className="set-row">
      <span className="set-row-label">{label}</span>
      <SettingsSwitch label={label} checked={checked} onClick={() => onChange(!checked)} />
    </div>
  )
}

export default function MiniPlayerSettings() {
  const { settings: { miniPlayer: m }, update } = useSettings()
  const t = useT()
  const hit = useSettingTarget()
  const target = hit?.cards[0] === t('Mini player') ? hit : null
  const showLyrics = target?.cards.length === 2 && target.cards[1] !== t('Mini player visibility')
  const set = (miniPlayer: Partial<AppSettings['miniPlayer']>) => update({ miniPlayer })
  return (
    <SettingsSection title={t('Mini player')} desc={t('Always-on-top playback controls.')}>
      <Toggle label={t('Floating mini player')} checked={m.enabled} onChange={enabled => set({ enabled })} />
      {(m.enabled || (target && target.field !== 'Floating mini player')) && (
        <>
          <SettingsSection id="mini-visibility" title={t('Mini player visibility')} icon={PictureInPicture2}>
            <Toggle label={t('Always show the expand button')} checked={m.alwaysShowButton}
              onChange={alwaysShowButton => set({ alwaysShowButton })} />
            <Toggle label={t('Show it when the track changes')} checked={m.autoShowOnTrackChange}
              onChange={autoShowOnTrackChange => set({ autoShowOnTrackChange })} />
            {(m.autoShowOnTrackChange || target?.field === 'Stay open for' || target?.field === 'Show "Now playing" when it opens') && (
              <>
                <CommitSlider
                  label={t('Stay open for')}
                  min={1} max={15} step={1}
                  value={Math.round(m.autoShowDurationMs / 1000)}
                  format={v => `${v}s`}
                  onCommit={v => set({ autoShowDurationMs: clampMiniShowMs(v * 1000) })}
                />
                <Toggle label={t('Show "Now playing" when it opens')} checked={m.showNowPlaying}
                  onChange={showNowPlaying => set({ showNowPlaying })} />
              </>
            )}
          </SettingsSection>
          <Toggle label={t('On-screen lyrics')} checked={m.miniLyricsEnabled}
            onChange={miniLyricsEnabled => set({ miniLyricsEnabled })} />
          {(m.miniLyricsEnabled || showLyrics) && (
            <>
              <SettingsSection id="mini-position" title={t('Position and movement')} icon={Move}>
                <div className="set-row">
                  <div>
                    <span className="set-row-label">{t(positions[m.miniLyricsPosition])}</span>
                    <div className="set-note">{t('Only for tracks with synced lyrics.')}</div>
                  </div>
                  <div className="mini-places" role="group" aria-label={t('Lyric position')}>
                    {positions.map((label, index) => (
                      <button key={label} type="button" aria-label={t(label)} title={t(label)}
                        aria-pressed={m.miniLyricsPosition === index}
                        onClick={() => set({ miniLyricsPosition: index })}>
                        <i />
                      </button>
                    ))}
                  </div>
                </div>
                <div className="set-row">
                  <span className="set-row-label">{t('Line movement')}</span>
                  <Segmented
                    label={t('Line movement')}
                    value={m.miniLyricsMotion}
                    options={[{ value: 'smooth', label: t('Smooth') }, { value: 'accelerated', label: t('Accelerated') }]}
                    onChange={miniLyricsMotion => set({ miniLyricsMotion })}
                  />
                </div>
              </SettingsSection>
              <SettingsSection id="mini-text" title={t('Text and glow')} icon={Type}>
                <div className="set-row">
                  <span className="set-row-label">{t('Text color')}</span>
                  <LyricsProgressColorPicker label={t('Text color')} value={m.miniLyricsTextColor}
                    onCommit={miniLyricsTextColor => set({ miniLyricsTextColor })} />
                </div>
                <SliderRow label={t('Lyrics text size')} value={m.miniLyricsSize}
                  min={14} max={36} step={1} display={m.miniLyricsSize + ' px'}
                  onChange={miniLyricsSize => set({ miniLyricsSize })} />
                <SliderRow label={t('Text opacity')} value={m.miniLyricsOpacity}
                  min={0} max={100} step={1} display={m.miniLyricsOpacity + '%'}
                  onChange={miniLyricsOpacity => set({ miniLyricsOpacity })} />
                {!m.miniLyricsOpacity && !m.miniLyricsFillEnabled && (
                  <div className="set-note" role="status">{t('Turn on text fill to see the line at 0% opacity.')}</div>
                )}
                <SliderRow label={t('Glow strength')} value={m.miniLyricsGlow}
                  min={0} max={100} step={1} display={m.miniLyricsGlow + '%'}
                  onChange={miniLyricsGlow => set({ miniLyricsGlow })} />
              </SettingsSection>
              <SettingsSection id="mini-fill" title={t('Text fill')} icon={Blend}>
                <Toggle label={t('Enable fill')} checked={m.miniLyricsFillEnabled}
                  onChange={miniLyricsFillEnabled => set({ miniLyricsFillEnabled })} />
                {(m.miniLyricsFillEnabled || (target?.cards[1] === t('Text fill') && target.field !== 'Enable fill')) && (
                  <>
                    <div className="set-row">
                      <span className="set-row-label">{t('Fill animation')}</span>
                      <Segmented
                        label={t('Fill animation')}
                        value={m.miniLyricsFillMode}
                        options={[{ value: 'continuous', label: t('Continuous') }, { value: 'words', label: t('By word') }]}
                        onChange={miniLyricsFillMode => set({ miniLyricsFillMode })}
                      />
                    </div>
                    <div className="set-row">
                      <span className="set-row-label">{t('Progress color')}</span>
                      <div className="lyrics-color-controls">
                        <Segmented
                          label={t('Progress color')}
                          value={m.miniLyricsFillColorMode}
                          options={[{ value: 'theme', label: t('Theme color') }, { value: 'custom', label: t('Custom color') }]}
                          onChange={miniLyricsFillColorMode => set({ miniLyricsFillColorMode })}
                        />
                        {m.miniLyricsFillColorMode === 'custom' && (
                          <LyricsProgressColorPicker value={m.miniLyricsFillColor}
                            onCommit={miniLyricsFillColor => set({ miniLyricsFillColor })} />
                        )}
                      </div>
                    </div>
                    <SliderRow label={t('Progress opacity')} value={m.miniLyricsFillOpacity}
                      min={5} max={100} step={1} display={m.miniLyricsFillOpacity + '%'}
                      onChange={miniLyricsFillOpacity => set({ miniLyricsFillOpacity })} />
                  </>
                )}
              </SettingsSection>
            </>
          )}
        </>
      )}
    </SettingsSection>
  )
}
