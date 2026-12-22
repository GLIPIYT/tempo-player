import { useEffect, useMemo, useRef, useState, type CSSProperties, type Ref } from 'react'
import { convertFileSrc, isTauri } from '@tauri-apps/api/core'
import { useArtworkWindow } from './useArtworkWindow'
import { cropYoutubeCover } from './youtubeCrop'
import { getSettings } from '../../state/settings'
import { buildCoverSources, coverSourceRetryDelay, isYoutubeArtworkSource, nextCoverSourceRetry, type CoverSourceRetry } from './coverSources'
import { firstAvailableArtwork } from './artworkFallback'
import { forgetArtworkThumbnail, forgetYoutubePath, lastYoutubeSource, rememberYoutubeSource, warmThumbnail, warmYoutubePath, localArtworkSize, requestArtworkThumbnail, whenArtworkNear, youtubeArtwork } from './artworkThumbnails'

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
  onUnavailable?: () => void
}

function srcFor(path: string): string {
  return /^https?:\/\//.test(path) ? path : convertFileSrc(path)
}

// Prime one upcoming cover, even when the queue is closed. Hold no bitmap
// collection and don't start work for tracks skipped in quick succession.
export function useNextArtwork(next: { source: string; sourceId: string; coverPath?: string | null } | undefined, vertical: boolean) {
  const videoId = next?.source === 'youtube' ? next.sourceId : null
  const path = next?.coverPath
  useEffect(() => {
    if ((!videoId && !path) || !isTauri()) return
    let cancelled = false
    const handle = window.setTimeout(async () => {
      const file = path && !/^https?:/i.test(path) ? path : videoId ? await youtubeArtwork(videoId) : null
      if (cancelled || (!file && !navigator.onLine)) return
      const pixels = (vertical ? 320 : 48) * (window.devicePixelRatio || 1) * (getSettings().font.uiScalePct / 100)
      // Don't predecode arbitrary full-size local files. Their miniatures
      // can be prepared on the native worker without allocating a bitmap here.
      if (file && !videoId) {
        const size = localArtworkSize(file, pixels, false)
        if (size) void requestArtworkThumbnail(file, size, 'low')
        return
      }
      const source = file ?? buildCoverSources(path, vertical && !videoId, pixels, videoId)[0]
      if (!source) return
      if (file) void requestArtworkThumbnail(file, 128, 'low')
      const image = new Image()
      if (videoId) {
        image.crossOrigin = 'anonymous'
        image.onload = () => {
          rememberYoutubeSource(videoId, source)
          cropYoutubeCover(image)
        }
      }
      image.decoding = 'async'
      image.src = srcFor(source)
    }, 350)
    return () => { cancelled = true; window.clearTimeout(handle) }
  }, [videoId, path, vertical])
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

export default function Cover({ path, label, size = 48, rounded = false, loading = 'lazy', fetchPriority = 'auto', thumbnailOnly = false, preferOriginal = false, youtubeVideoId, readable, onUnavailable }: CoverProps) {
  const displayPixels = size * (globalThis.devicePixelRatio || 1) * (getSettings().font.uiScalePct / 100)
  const thumbnailSize = localArtworkSize(path, displayPixels, preferOriginal, thumbnailOnly)
  const sources = useMemo(() => thumbnailSize ? [] : buildCoverSources(path, preferOriginal, displayPixels, youtubeVideoId),
    [path, preferOriginal, displayPixels, youtubeVideoId, thumbnailSize])
  const radius = rounded ? '9999px' : 'var(--radius-sm)'
  const base: CSSProperties = { width: size, height: size, borderRadius: radius }
  if (path && thumbnailSize) {
    return <LocalArtwork onUnavailable={onUnavailable} videoId={youtubeVideoId} readable={readable} key={`${thumbnailSize}:${path}`} path={path} thumbnailSize={thumbnailSize}
      label={label} size={size} loading={loading} fetchPriority={fetchPriority} base={base} />
  }

  if (sources.length > 0) {
    if (youtubeVideoId && isTauri() && sources.some(isYoutubeArtworkSource) && (!path || /^https:\/\//i.test(path))) {
      return <YoutubeArtwork onUnavailable={onUnavailable} key={youtubeVideoId} videoId={youtubeVideoId} sources={sources}
        label={label} size={size} pixels={displayPixels} original={preferOriginal}
        loading={loading} fetchPriority={fetchPriority} base={base} readable={readable} />
    }
    return (
      <CoverImage
        readable={readable}
        onUnavailable={onUnavailable}
        key={JSON.stringify(sources)}
        youtubeHint={!!youtubeVideoId}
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

type ArtworkProps = {
  label: string; size: number; loading: 'eager' | 'lazy'; fetchPriority: CoverFetchPriority; base: CSSProperties
  readable?: boolean
  onUnavailable?: () => void
}

function YoutubeArtwork({ videoId, sources, original, pixels, ...props }: ArtworkProps & {
  videoId: string; sources: string[]; original: boolean; pixels: number
}) {
  const placeholder = useRef<HTMLDivElement>(null)
  const small = !original && pixels <= 128
  const [remote] = useState(() => lastYoutubeSource(videoId))
  const [cached, setCached] = useState<string | null | undefined>(() => warmYoutubePath(videoId) ?? (remote ? null : undefined))
  const [thumb, setThumb] = useState(() => cached && small ? warmThumbnail(cached, 128) : undefined)
  const { loading, fetchPriority } = props
  useEffect(() => {
    let cancelled = false
    let timeout: number | undefined
    const load = () => {
      // A slow cache miss mustn't block WebView's independent CDN fallbacks.
      if (!warmYoutubePath(videoId)) timeout = window.setTimeout(() => setCached(null), original || fetchPriority === 'high' ? 40 : 110)
      void youtubeArtwork(videoId).then(path => {
        if (cancelled) return
        window.clearTimeout(timeout)
        setCached(path)
        if (path && small) {
          void requestArtworkThumbnail(path, 128, fetchPriority).then(result => {
            if (!cancelled && result) setThumb(result)
          })
        }
      })
    }
    const stop = loading === 'lazy' && placeholder.current ? whenArtworkNear(placeholder.current, load) : undefined
    if (!stop) load()
    return () => { cancelled = true; stop?.(); window.clearTimeout(timeout) }
  }, [videoId, original, small, loading, fetchPriority])
  if (cached === undefined) return <CoverFallback label={props.label} size={props.size} base={props.base} elementRef={placeholder} />
  const order = cached ? original && props.size > 320 && pixels > 512 && navigator.onLine
    ? [sources[0], cached, ...sources.slice(1)] : [cached, ...sources]
    : remote && (small || sources.includes(remote)) ? [remote, ...sources.filter(url => url !== remote)] : sources
  return <CoverImage {...props} sources={small && thumb ? [thumb, ...order] : order} youtubeHint
    onSourceLoaded={source => rememberYoutubeSource(videoId, source)}
    onSourceFailed={failed => forgetYoutubePath(videoId, failed)} />
}

function LocalArtwork({ path, thumbnailSize, label, size, loading, fetchPriority, base, readable, videoId, onUnavailable }: ArtworkProps & {
  videoId?: string | null; path: string; thumbnailSize: number
}) {
  const placeholder = useRef<HTMLDivElement>(null)
  const [source, setSource] = useState<string | null>(() => warmThumbnail(path, thumbnailSize) ?? null)
  const artworkPriority = fetchPriority === 'auto' && loading === 'eager' ? 'high' : fetchPriority
  useEffect(() => {
    let cancelled = false
    const load = () => {
      void requestArtworkThumbnail(path, thumbnailSize, artworkPriority).then(thumbnail => {
        if (!cancelled) setSource(thumbnail ?? path)
      })
    }
    const stop = loading === 'lazy' && placeholder.current ? whenArtworkNear(placeholder.current, load) : undefined
    if (!stop) load()
    return () => { cancelled = true; stop?.() }
  }, [artworkPriority, loading, path, thumbnailSize])

  if (!source) return <CoverFallback label={label} size={size} base={base} elementRef={placeholder} />
  const originals = buildCoverSources(path, false, size, videoId)
  const sources = source === path ? originals : [source, ...originals]
  return <CoverImage onUnavailable={onUnavailable} youtubeHint={!!videoId} readable={readable} sources={sources} label={label} size={size} loading={loading} fetchPriority={fetchPriority} base={base}
    onSourceFailed={failed => forgetArtworkThumbnail(path, thumbnailSize, failed)} />
}

function CoverImage({ sources, label, size, loading, fetchPriority, base, readable, onSourceFailed, onSourceLoaded, youtubeHint, onUnavailable }: {
  onSourceLoaded?: (source: string) => void
  onUnavailable?: () => void
  youtubeHint?: boolean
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
  useEffect(() => {
    if (!source && failedSources.length) onUnavailable?.()
  }, [source, failedSources, onUnavailable])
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

  const url = source && srcFor(source)
  const cacheRetry = url && source && youtube && (retryAttempt > 0 || reload > 0) && isYoutubeArtworkSource(source)
    ? new URL(url) : null
  cacheRetry?.searchParams.set('_tempo_retry', String(reload) + '.' + retryAttempt)
  const image = useArtworkWindow(cacheRetry?.toString() ?? url, loading === 'lazy' && fetchPriority !== 'high')
  const urlRef = image.element
  const lastSource = sources.at(-1)
  useEffect(() => {
    const node = urlRef.current
    if (!node || !source || !youtube || !isYoutubeArtworkSource(source)) return
    let timer: number | undefined
    const stop = whenArtworkNear(node, () => {
      timer = window.setTimeout(() => {
        if (node.hasAttribute('src') && !node.complete) setFailedSources(failed => [...failed, source])
      }, lastSource === source ? 6500 : 2400)
    })
    return () => { stop(); window.clearTimeout(timer) }
  }, [source, youtube, lastSource, opaque, reload, retryAttempt, urlRef])
  if (source) {
    const crop = youtube || youtubeHint
    const sample = readable || crop
    const content = (
      <img
        className={crop ? undefined : "cover"}
        key={`${retryAttempt}:${opaque}`}
        crossOrigin={sample && !opaque ? 'anonymous' : undefined}
        ref={image.ref}
        src={image.src}
        onLoad={crop ? event => {
          onSourceLoaded?.(source)
          cropYoutubeCover(event.currentTarget)
        } : undefined}
        alt=""
        loading={loading}
        {...{ fetchpriority: fetchPriority }}
        decoding="async"
        draggable={false}
        onError={event => {
          if (!event.currentTarget.hasAttribute('src')) return
          // A cross-origin image can still be displayed if sampling is denied.
          if (sample && !opaque) { setOpaque(true); return }
          const advanceYoutube = youtube && lastSource !== source
          const nextRetry = advanceYoutube ? null : nextCoverSourceRetry(source, retry)
          if (nextRetry) setRetry({ ...nextRetry, pending: true })
          else {
            onSourceFailed?.(source)
            setFailedSources(failed => [...new Set([...failed, source])])
          }
        }}
        style={crop ? { display: 'block', width: '100%', height: '100%', objectFit: 'cover' } : base}
      />
    )
    return crop ? <span className="cover cover-youtube" style={{ ...base, display: 'block', overflow: 'clip' }}>{content}</span> : content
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
