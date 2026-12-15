import { useEffect, useRef, useState, type CSSProperties, type Ref } from 'react'
import { convertFileSrc } from '@tauri-apps/api/core'
import { getSettings } from '../../state/settings'
import { buildCoverSources, coverSourceRetryDelay, isYoutubeArtworkSource, nextCoverSourceRetry, type CoverSourceRetry } from './coverSources'
import { firstAvailableArtwork } from './artworkFallback'
import { forgetArtworkThumbnail, localArtworkSize, requestArtworkThumbnail, whenArtworkNear } from './artworkThumbnails'

export type CoverFetchPriority = 'high' | 'low' | 'auto'

interface CoverProps {
  path?: string | null
  label: string
  size?: number
  rounded?: boolean
  loading?: 'eager' | 'lazy'
  fetchPriority?: CoverFetchPriority
  /** Keep decorative copies on a generated thumbnail, even on high-DPI displays. */
  thumbnailOnly?: boolean
  /** Try the provider's original image first when the URL can be safely upgraded. */
  preferOriginal?: boolean
  youtubeVideoId?: string | null
  /** Let the mix background sample the loaded thumbnail when its server permits it. */
  readable?: boolean
}

function srcFor(path: string): string {
  return /^https?:\/\//.test(path) ? path : convertFileSrc(path)
}

function initialsOf(label: string): string {
  const parts = label.trim().split(/\s+/).slice(0, 2)
  const chars = parts.map((p) => p.charAt(0).toUpperCase()).join('')
  return chars.length > 0 ? chars : '?'
}

function hueFor(label: string): number {
  let h = 0
  for (let i = 0; i < label.length; i++) h = (h * 31 + label.charCodeAt(i)) % 360
  return h
}

export default function Cover({ path, label, size = 48, rounded = false, loading = 'lazy', fetchPriority = 'auto', thumbnailOnly = false, preferOriginal = false, youtubeVideoId, readable }: CoverProps) {
  const displayPixels = size * (globalThis.devicePixelRatio || 1) * (getSettings().font.uiScalePct / 100)
  const sources = buildCoverSources(path, preferOriginal, displayPixels, youtubeVideoId)
  const radius = rounded ? '9999px' : 'var(--radius-sm)'
  const base: CSSProperties = { width: size, height: size, borderRadius: radius }
  const thumbnailSize = localArtworkSize(path, displayPixels, preferOriginal, thumbnailOnly)
  if (path && thumbnailSize) {
    return <LocalArtwork readable={readable} key={`${thumbnailSize}:${path}`} path={path} thumbnailSize={thumbnailSize}
      label={label} size={size} loading={loading} fetchPriority={fetchPriority} base={base} />
  }

  if (sources.length > 0) {
    return (
      <CoverImage
        readable={readable}
        key={JSON.stringify(sources)}
        sources={sources}
        label={label}
        size={size}
        loading={loading}
        fetchPriority={fetchPriority}
        base={base}
      />
    )
  }

  return <CoverFallback label={label} size={size} base={base} />
}

function LocalArtwork({ path, thumbnailSize, label, size, loading, fetchPriority, base, readable }: {
  readable?: boolean
  path: string; thumbnailSize: number; label: string; size: number; loading: 'eager' | 'lazy'; fetchPriority: CoverFetchPriority; base: CSSProperties
}) {
  const placeholder = useRef<HTMLDivElement>(null)
  const [source, setSource] = useState<string | null>(null)
  useEffect(() => {
    let cancelled = false
    const load = () => {
      void requestArtworkThumbnail(path, thumbnailSize, fetchPriority).then(thumbnail => {
        if (!cancelled) setSource(thumbnail ?? path)
      })
    }
    const stop = loading === 'lazy' && placeholder.current ? whenArtworkNear(placeholder.current, load) : undefined
    if (!stop) load()
    return () => { cancelled = true; stop?.() }
  }, [fetchPriority, loading, path, thumbnailSize])

  if (!source) return <CoverFallback label={label} size={size} base={base} elementRef={placeholder} />
  const sources = source === path ? [path] : [source, path]
  return <CoverImage readable={readable} sources={sources} label={label} size={size} loading={loading} fetchPriority={fetchPriority} base={base}
    onSourceFailed={failed => forgetArtworkThumbnail(path, thumbnailSize, failed)} />
}

function CoverImage({ sources, label, size, loading, fetchPriority, base, readable, onSourceFailed }: {
  readable?: boolean
  sources: string[]
  label: string
  size: number
  loading: 'eager' | 'lazy'
  fetchPriority: CoverFetchPriority
  base: CSSProperties
  onSourceFailed?: (source: string) => void
}) {
  const [opaque, setOpaque] = useState(false)
  const [failedSources, setFailedSources] = useState<string[]>([])
  const [retry, setRetry] = useState<(CoverSourceRetry & { pending: boolean }) | null>(null)
  const [reload, setReload] = useState(0)
  const placeholder = useRef<HTMLDivElement>(null)
  const youtube = sources.some(isYoutubeArtworkSource)
  const source = firstAvailableArtwork(sources, failedSources)
  const retryAttempt = source && retry?.source === source
    ? retry.attempt - Number(retry.pending)
    : 0

  useEffect(() => {
    if (!retry?.pending || retry.source !== source) return
    const timeout = window.setTimeout(() => {
      setRetry(current => current?.source === retry.source && current.attempt === retry.attempt
        ? { ...current, pending: false }
        : current)
    }, coverSourceRetryDelay(retry.attempt))
    return () => window.clearTimeout(timeout)
  }, [retry, source])

  useEffect(() => {
    const element = placeholder.current
    if (source || !youtube || !element) return
    let timeout: number | undefined
    const recover = () => {
      const rect = element.getBoundingClientRect()
      if (document.hidden || !navigator.onLine || rect.bottom < 0 || rect.top > window.innerHeight) return
      setRetry(null)
      setFailedSources([])
      setReload(count => count + 1)
    }
    const stop = reload === 0 ? whenArtworkNear(element, () => {
      timeout = window.setTimeout(recover, 5000)
    }) : undefined
    window.addEventListener('online', recover)
    document.addEventListener('visibilitychange', recover)
    return () => {
      stop?.()
      window.clearTimeout(timeout)
      window.removeEventListener('online', recover)
      document.removeEventListener('visibilitychange', recover)
    }
  }, [reload, source, youtube])

  if (source) {
    const url = srcFor(source)
    const cacheRetry = youtube && (retryAttempt > 0 || reload > 0) && isYoutubeArtworkSource(source)
      ? new URL(url)
      : null
    cacheRetry?.searchParams.set('_tempo_retry', `${reload}.${retryAttempt}`)
    return (
      <img
        className="cover"
        key={`${source}:${retryAttempt}:${opaque}`}
        crossOrigin={readable && !opaque ? 'anonymous' : undefined}
        src={cacheRetry?.toString() ?? url}
        alt=""
        loading={loading}
        {...{ fetchpriority: fetchPriority }}
        decoding="async"
        draggable={false}
        onError={() => {
          // A cross-origin image can still be displayed if sampling is denied.
          if (readable && !opaque) { setOpaque(true); return }
          const advanceYoutube = youtube && sources.at(-1) !== source
          const nextRetry = advanceYoutube ? null : nextCoverSourceRetry(source, retry)
          if (nextRetry) setRetry({ ...nextRetry, pending: true })
          else {
            onSourceFailed?.(source)
            setFailedSources(failed => [...new Set([...failed, source])])
          }
        }}
        style={base}
      />
    )
  }

  return <CoverFallback label={label} size={size} base={base} elementRef={placeholder} />
}

function CoverFallback({ label, size, base, elementRef }: { label: string; size: number; base: CSSProperties; elementRef?: Ref<HTMLDivElement> }) {
  const h = hueFor(label)
  return (
    <div
      ref={elementRef}
      className="cover cover-fallback"
      style={{
        ...base,
        fontSize: Math.max(11, Math.round(size * 0.34)),
        background: `linear-gradient(135deg, hsl(${h} 32% 24%), hsl(${(h + 46) % 360} 30% 16%))`,
      }}
    >
      {initialsOf(label)}
    </div>
  )
}
