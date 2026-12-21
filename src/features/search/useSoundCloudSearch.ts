import { useEffect, useState } from 'react'
import { api } from '../../api/client'
import { useT } from '../../i18n'
import type { ScArtist, ScPlaylist, ScTrack } from '../../types/models'
import { cloudSections, type SearchStatus, type SearchTab } from './scope'

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function sanitizeScSearchError(error: unknown): string | null {
  const sanitized = errText(error)
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[URL]')
    .replace(/\b(authorization)\s*:\s*(?:bearer|basic)\s+[^\s,;]+/gi, '$1: [redacted]')
    .replace(/\b(cookie|set-cookie)\s*:\s*[^\r\n]+/gi, '$1: [redacted]')
    .replace(/\b(client[_-]?id|track[_-]?authorization|authorization|cookie|set[_-]?cookie|access[_-]?token|token)\b\s*[:=]\s*["']?[^&\s,;}'"]+["']?/gi, '$1=[redacted]')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return sanitized ? sanitized.slice(0, 160) : null
}

const tracks = (query: string) => api.scSearchTracks(query, 50, 0)
const playlists = (query: string) => api.scSearchPlaylists(query, 24, 0)
const artists = (query: string) => api.scSearchArtists(query, 24, 0)

// Keep only the last response for each section, including when a filter hides it.
function useSection<T>(query: string, enabled: boolean, request: (query: string) => Promise<T[]>) {
  const [result, setResult] = useState<{ query: string; hits: T[]; error?: string | null }>()
  const match = result?.query === query ? result : null
  const ready = !!match && match.error === undefined
  useEffect(() => {
    if (!query || !enabled || ready) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      void request(query).then(hits => {
        if (!cancelled) setResult({ query, hits })
      }).catch((error: unknown) => {
        if (!cancelled) setResult({ query, hits: [], error: sanitizeScSearchError(error) })
      })
    }, 420)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [enabled, query, ready, request])
  const status: SearchStatus = !enabled || !query ? 'idle' : !match ? 'loading' : ready ? 'done' : 'error'
  return { hits: match?.hits ?? [], status, error: match?.error }
}

export function useSoundCloudSearch(query: string, tab: SearchTab, enabled: boolean) {
  const t = useT()
  const show = cloudSections(tab)
  const songs = useSection<ScTrack>(query, enabled && show.tracks, tracks)
  const lists = useSection<ScPlaylist>(query, enabled && show.playlists, playlists)
  const people = useSection<ScArtist>(query, enabled && show.artists, artists)
  const sections = { Tracks: songs, Playlists: lists, Artists: people }
  const active = Object.values(sections).filter(section => section.status !== 'idle')
  const failures = new Map<string, string[]>()
  for (const [label, section] of Object.entries(sections)) {
    if (section.status !== 'error') continue
    const reason = section.error ?? ''
    failures.set(reason, [...(failures.get(reason) ?? []), t(label)])
  }
  const messages = Array.from(failures, ([reason, labels]) =>
    !reason ? labels.join(', ') : labels.length > 1 ? reason : labels[0] + ': ' + reason)
  const failed = active.every(section => section.status === 'error')
  return {
    scTracks: songs.hits, scPlaylists: lists.hits, scArtists: people.hits,
    scPending: active.some(section => section.status === 'loading'),
    scFailureMessage: messages.length ? (failed ? t('SoundCloud is unavailable') + ': ' : '') + messages.join(' · ') : null,
  }
}
