import { invoke } from '@tauri-apps/api/core'
import { api } from '../../api/client'
import type { UnifiedTrack } from '../../types/models'
import { parseLrc, shiftLyricsLines } from '../lyrics/lrc'
import { overridePlaybackResult } from '../lyrics/playbackDocument'
import { findRecapCue } from './recapCue'

type Command = { op: 'recapStop' | 'recapUnlock' }
  | { op: 'recapLock'; blocking: boolean }
  | { op: 'recapPlay'; track: UnifiedTrack; position: number }

async function trackCue(track: UnifiedTrack): Promise<number> {
  const duration = track.durationSec ?? 0
  if (!duration || track.dbId == null) return findRecapCue(duration)
  const pinned = await api.getLyricsOverride(track.dbId).catch(() => null)
  if (pinned && pinned.isActive !== false && pinned.lrc.trim()) {
    const result = overridePlaybackResult(pinned)
    if (result.kind === 'synced') return findRecapCue(duration, shiftLyricsLines(result.lines, pinned.offsetMs))
  }
  const cached = await api.getTrackLyrics(track.dbId).catch(() => null)
  return findRecapCue(duration, cached ? parseLrc(cached) : null)
}

export function createRecapMusic() {
  const session = crypto.randomUUID()
  const cues = new Map<string, Promise<number>>()
  let enabled = false
  let auditioning = false
  let auditionRelease: number | undefined
  let generation = 0
  let commands = Promise.resolve()
  const send = (command: Command) => {
    commands = commands.then(() => invoke<void>('native_audio_command', { command: { ...command, session } }))
      .catch(error => console.warn('[tempo recap audio]', error))
  }
  const clearAuditionRelease = () => {
    window.clearTimeout(auditionRelease)
    auditionRelease = undefined
  }
  const releaseAudition = () => {
    clearAuditionRelease()
    auditioning = false
    send({ op: 'recapUnlock' })
  }
  const stop = () => {
    generation++
    if (enabled) send({ op: 'recapStop' })
    if (auditioning && auditionRelease === undefined) {
      send({ op: 'recapStop' })
      auditionRelease = window.setTimeout(releaseAudition, 510)
    }
  }
  const playCue = (track: UnifiedTrack) => {
    const request = ++generation
    const key = `${track.source}:${track.sourceId}`
    const cue = cues.get(key) ?? trackCue(track).catch(() => findRecapCue(track.durationSec ?? 0))
    cues.set(key, cue)
    void cue.then(position => {
      if ((enabled || auditioning) && generation === request) send({ op: 'recapPlay', track, position })
    })
  }
  const play = (track: UnifiedTrack | undefined) => {
    if (!enabled || !track?.playable) return
    stop()
    playCue(track)
  }
  return {
    setEnabled(value: boolean) {
      if (value === enabled) {
        if (auditioning) {
          generation++
          releaseAudition()
        }
        return
      }
      clearAuditionRelease()
      enabled = value
      auditioning = false
      generation++
      send(enabled ? { op: 'recapLock', blocking: true } : { op: 'recapUnlock' })
    },
    stop,
    play,
    playOriginal(track: UnifiedTrack) {
      if (!track.playable) return
      if (enabled) {
        play(track)
      } else {
        clearAuditionRelease()
        auditioning = true
        send({ op: 'recapLock', blocking: false })
        playCue(track)
      }
    },
  }
}
