import { useEffect, useRef, useState } from 'react'
import { convertFileSrc } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import { ArrowLeft, ArrowRight, Camera, Play, UserRound, X } from 'lucide-react'
import { api } from '../../api/client'
import { useNav } from '../../state/nav'
import { useSettings } from '../../state/settings'
import { useT } from '../../i18n'
import { playerController } from '../../player/controller'
import { usePlayerField } from '../../player'
import { startMyFlow } from '../../features/home/mixPlayback'
import { resolveBrandIcon } from '../../theme/brandIcon'
import type { UnifiedTrack } from '../../types/models'
import type { HourMix } from '../../utils/hourMixes'
import FirstTrack from './FirstTrack'
import PlayerTour from './PlayerTour'
import './welcome.css'

export default function Welcome({ flow, finish }: { flow: HourMix | null | undefined; finish: () => void }) {
  const { settings, update } = useSettings()
  const { navigate } = useNav()
  const t = useT()
  const [step, setStep] = useState<'profile' | 'song' | 'tour'>('profile')
  const [name, setName] = useState(settings.profile.nickname ?? '')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [first, setFirst] = useState<UnifiedTrack | null>(null)
  const [returning, setReturning] = useState(false)
  const current = usePlayerField('currentTrack')
  const flowActive = current?.homeMixKey === 'mix'
  const card = useRef<HTMLDivElement>(null)
  const profile = step === 'profile'
  const icon = resolveBrandIcon(settings.brandIconStyle, settings.theme)
  const avatar = settings.profile.avatarPath
  const save = () => update({ profile: { nickname: name.trim() || null } })
  const dismiss = () => { if (profile) save(); finish() }
  const escape = useRef(dismiss)
  escape.current = () => { if (!busy) dismiss() }
  const pick = async () => {
    setFailed(false)
    setBusy(true)
    try {
      const file = await open({ multiple: false, filters: [{ name: t('Image'), extensions: ['png', 'jpg', 'jpeg', 'webp'] }] })
      if (typeof file === 'string') update({ profile: { avatarPath: await api.importAvatar(file) } })
    } catch { setFailed(true) } finally { setBusy(false) }
  }
  useEffect(() => {
    if (step === 'tour') return
    const shell = document.querySelector<HTMLElement>('.app-shell')
    if (shell) shell.inert = true
    const dialog = card.current!
    const previous = document.activeElement
    ;(dialog.querySelector<HTMLElement>('.welcome-name') ?? dialog).focus()
    const keys = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        escape.current()
      }
      if (event.key !== 'Tab') return
      const controls = dialog.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)')
      const start = controls[0], end = controls[controls.length - 1]
      if (event.shiftKey && (document.activeElement === start || document.activeElement === dialog)) {
        event.preventDefault()
        end?.focus()
      } else if (!event.shiftKey && document.activeElement === end) {
        event.preventDefault()
        start?.focus()
      }
    }
    window.addEventListener('keydown', keys, true)
    return () => {
      window.removeEventListener('keydown', keys, true)
      if (shell) shell.inert = false
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true })
    }
  }, [step])

  const eligibleFirst = first && (navigator.onLine && settings.soundcloud.mixSoundCloudIntoFlow
    ? settings.soundcloud.flowLocalTracks > 0 || first.source === 'soundcloud'
    : first.source === 'local' || !!first.dbId)
  const launch = () => {
    if (!startMyFlow(flow)) {
      if (first && eligibleFirst) playerController.playTracks([{
        ...first, homeMixKey: 'mix', flowEntry: 'first-' + Date.now(),
        flowSpacing: settings.soundcloud.mixSoundCloudIntoFlow && navigator.onLine ? settings.soundcloud.flowLocalTracks : -1,
        flowPick: first.source === 'soundcloud',
      }])
      else { setReturning(true); setStep('song'); return }
    }
    navigate({ name: 'home' })
    finish()
  }
  if (step === 'tour') return <PlayerTour finish={finish} back={() => setStep('song')} launch={launch}
    loading={flow === undefined && !flowActive} ready={flowActive || !!flow?.tracks.length || !!eligibleFirst} single={!flowActive && (flow?.tracks.length ?? (first ? 1 : 0)) === 1} />

  return <div className="onb-backdrop">
    <div className="tempo-welcome" ref={card} role="dialog" aria-modal="true" tabIndex={-1} aria-labelledby="welcome-title">
      <div className="welcome-head">
        <img src={icon.src} style={{ filter: icon.filter }} alt="" width={24} height={24} />
        <strong>Tempo</strong>
        <button className="btn btn-ghost" onClick={dismiss} disabled={busy}>{t('Skip')}<X size={14} /></button>
      </div>
      <div className="welcome-content" key={step}>
        {profile ? <>
          <h1 className="welcome-heading" id="welcome-title">{t('Welcome to Tempo')}</h1>
          <div className="welcome-record">
            <button type="button" className="welcome-portrait" onClick={() => void pick()} disabled={busy}
              aria-label={t('Choose image')}>
              {avatar ? <img src={convertFileSrc(avatar)} alt="" /> :
                name.trim() ? <strong>{Array.from(name.trim()).slice(0, 2).join('').toLocaleUpperCase()}</strong> : <UserRound size={36} />}
              <span><Camera size={17} /></span>
            </button>
          </div>
          <div className="welcome-avatar-buttons">
            <button className="btn btn-ghost" disabled={busy} onClick={() => void pick()}>{t(avatar ? 'Choose image' : 'Pick an avatar')}</button>
            {avatar && <button className="btn btn-ghost" disabled={busy}
              onClick={() => update({ profile: { avatarPath: null } })}>{t('Remove avatar')}</button>}
          </div>
          {failed && <p role="alert">{t('Could not open this image. Try another one.')}</p>}
          <label htmlFor="welcome-name">{t('What should we call you?')}</label>
          <input id="welcome-name" className="text-input welcome-name" maxLength={32} placeholder={t('Your name')}
            value={name} onChange={event => setName(event.target.value)} spellCheck={false}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing && !busy) { save(); setStep('song') }
            }} />
        </> : <FirstTrack onPlay={setFirst} />}
      </div>
      <div className="welcome-foot">
        {!profile && <button className="icon-btn" aria-label={t('Back')} onClick={() => setStep('profile')}><ArrowLeft size={17} /></button>}
        <button className="btn btn-primary" disabled={busy || (returning && !profile && !flowActive && !eligibleFirst && !flow?.tracks.length)}
          onClick={() => {
            if (profile) { save(); setStep('song') }
            else if (returning) launch()
            else { navigate({ name: 'home' }); setStep('tour') }
          }}>
          {returning && !profile && <Play size={14} />}
          {t(profile ? 'Continue tour' : returning ? 'Start My flow' : 'Explore the player')}
          <ArrowRight size={16} />
        </button>
      </div>
    </div>
  </div>
}
