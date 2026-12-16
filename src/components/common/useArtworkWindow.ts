import { useCallback, useRef } from 'react'

// WebView's native lazy threshold can be several screens away. Keep decoded
// artwork near the viewport, with a grace period for short scrolls back.
let observer: IntersectionObserver | undefined
const sources = new WeakMap<HTMLImageElement, string>()
const releases = new WeakMap<HTMLImageElement, number>()

function cancelRelease(image: HTMLImageElement) {
  const timer = releases.get(image)
  if (timer !== undefined) window.clearTimeout(timer)
  releases.delete(image)
}

function observe(image: HTMLImageElement, src: string) {
  sources.set(image, src)
  observer ??= new IntersectionObserver(entries => {
    for (const entry of entries) {
      const node = entry.target as HTMLImageElement
      const next = sources.get(node)
      if (!next) continue
      cancelRelease(node)
      if (entry.isIntersecting) {
        if (node.getAttribute('src') !== next) node.setAttribute('src', next)
      } else if (node.hasAttribute('src')) {
        releases.set(node, window.setTimeout(() => {
          node.removeAttribute('src')
          releases.delete(node)
        }, 3000))
      }
    }
  }, { rootMargin: '260px 160px' })
  observer.observe(image)
}

export function useArtworkWindow(source: string | null, lazy: boolean) {
  const ref = useRef<HTMLImageElement | null>(null)
  const deferred = lazy && typeof IntersectionObserver !== 'undefined'
  const attach = useCallback((node: HTMLImageElement | null) => {
    const old = ref.current
    if (old) {
      observer?.unobserve(old)
      cancelRelease(old)
      sources.delete(old)
    }
    ref.current = node
    if (node && source && deferred) observe(node, source)
  }, [source, deferred])
  return { ref: attach, element: ref, src: deferred ? undefined : source ?? undefined }
}
