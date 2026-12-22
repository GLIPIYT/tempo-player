import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, AudioLines, BookOpen, Heart, ListMusic, MicVocal, Music2,
  Play, Search, Settings, Shuffle, ThumbsDown, UserRound, Volume2, X } from 'lucide-react'
import { useT } from '../../i18n'
import { useNav } from '../../state/nav'

const steps = [
  ['[data-guide="library"]', BookOpen, 'Library', 'Open your library to see your music folders and saved tracks. Double-click a song to play it.'],
  ['.topbar-search', Search, 'Search', 'Type an artist or a song here to search your library and online services.'],
  ['[data-guide="playlists"]', ListMusic, 'Playlists', 'Create a playlist here. Right-click a song anywhere to add it.'],
  ['.pb-toggle', Play, 'Play and pause', 'Try pausing and resuming your track. The buttons beside it change tracks.'],
  ['[data-arrange-item="shuffle"] button', Shuffle, 'Shuffle', 'Turn shuffle on to change the order. Turn it off to restore the original order.'],
  ['.pb-progress-control', AudioLines, 'Seek', 'Click the progress bar or drag along it to jump to a different part.'],
  ['.pb-vol', Volume2, 'Volume', 'Drag to adjust the volume. Click the speaker to mute and unmute.'],
  ['.pb-queue-btn', ListMusic, 'Queue', 'Open the queue and drag songs to reorder them. The plus creates a second independent queue.'],
  ['.pb-lyrics-btn', MicVocal, 'Lyrics', 'Open the lyrics for the current song. Click a synced line to jump to it.'],
  ['[data-guide="profile"]', UserRound, 'Profile', 'Open your listening history and see your top tracks and artists.'],
  ['[data-guide="settings"], .topbar > .icon-btn', Settings, 'Settings', 'Change the player layout, theme and sound here. My flow preferences are under SoundCloud.'],
  ['[data-guide="flow-like"]', Heart, 'Like', 'Like a track to save it and hear more music like it in My flow.'],
  ['[data-guide="flow-dislike"]', ThumbsDown, 'Dislike in My flow', 'This song will leave My flow, and similar tracks will play less often.'],
  ['.tempo-flow[data-mix-key="mix"] .transport .primary', Music2, 'My flow', 'New songs join the queue as you listen. Drag the covers to change tracks.'],
] as const

function target(selector: string) {
  return Array.from(document.querySelectorAll<HTMLElement>(selector)).find(node => node.getClientRects().length)
}

// Follow the actual control in all three player layouts, including UI zoom.
function useSpotlight(selector: string, last: boolean) {
  const box = useRef<HTMLDivElement>(null)
  const tip = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const ring = box.current!
    const dialog = tip.current!
    let node: HTMLElement | undefined
    let frame = 0
    const layout = () => {
      frame = 0
      const next = target(selector)
      if (node !== next) {
        if (node) resize.unobserve(node)
        node = next
        if (node) {
          resize.observe(node)
          node.scrollIntoView({ block: last ? 'center' : 'nearest', inline: 'nearest' })
        }
      }
      const rect = node?.getBoundingClientRect()
      const w = window.innerWidth, h = window.innerHeight
      const dw = dialog.offsetWidth, dh = dialog.offsetHeight
      let x = (w - dw) / 2, y = (h - dh) / 2
      const visible = rect && rect.bottom > 0 && rect.top < h && rect.left < w && rect.right > 0
      ring.hidden = !visible
      if (visible) {
        const pad = 6, gap = 22
        Object.assign(ring.style, { left: rect.left - pad + 'px', top: rect.top - pad + 'px',
          width: rect.width + pad * 2 + 'px', height: rect.height + pad * 2 + 'px' })
        x = rect.left + (rect.width - dw) / 2
        y = rect.top + (rect.height - dh) / 2
        if (rect.left < w / 3 && rect.right + dw + gap < w - 12) x = rect.right + gap
        else if (rect.right > w * .7 && rect.left > dw + gap + 12) x = rect.left - dw - gap
        else if (rect.bottom + gap + dh <= h - 12) y = rect.bottom + gap
        else y = rect.top - dh - gap
      }
      dialog.style.left = Math.max(12, Math.min(x, w - dw - 12)) + 'px'
      dialog.style.top = Math.max(12, Math.min(y, h - dh - 12)) + 'px'
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(layout) }
    const resize = new ResizeObserver(schedule)
    resize.observe(dialog)
    const changes = new MutationObserver(() => {
      if (!node?.isConnected || !node.getClientRects().length) schedule()
    })
    const root = document.querySelector('.app-shell')
    if (root) changes.observe(root, { subtree: true, childList: true })
    window.addEventListener('resize', schedule)
    window.addEventListener('scroll', schedule, true)
    document.addEventListener('transitionend', schedule)
    layout()
    dialog.focus({ preventScroll: true })
    return () => {
      resize.disconnect()
      changes.disconnect()
      window.removeEventListener('resize', schedule)
      window.removeEventListener('scroll', schedule, true)
      document.removeEventListener('transitionend', schedule)
      cancelAnimationFrame(frame)
    }
  }, [selector, last])
  return { box, tip }
}

export default function PlayerTour({ finish, back, launch, ready, single, loading }: {
  finish: () => void
  back: () => void
  launch: () => void
  ready: boolean
  single: boolean
  loading: boolean
}) {
  const [index, setIndex] = useState(0)
  const { navigate } = useNav()
  const t = useT()
  const [selector, Icon, title, description] = steps[index]
  const last = index === steps.length - 1
  const { box, tip } = useSpotlight(selector, last)
  const leave = () => {
    if (selector === '.pb-queue-btn' || selector === '.pb-lyrics-btn') {
      const button = target(selector)
      if (button?.classList.contains('is-active')) button.click()
    }
  }
  const go = (delta: number) => {
    leave()
    if (index + delta < 0) return back()
    if (index + delta >= steps.length - 3) navigate({ name: 'home' })
    setIndex(index + delta)
  }
  useEffect(() => {
    if (!last) return
    // Pressing the spotlighted Play button is equivalent to finishing the guide.
    const start = (event: MouseEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest(selector)) return
      event.stopPropagation()
      if (!loading) launch()
    }
    document.addEventListener('click', start, true)
    return () => document.removeEventListener('click', start, true)
  }, [last, selector, launch, loading])
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      event.preventDefault()
      leave()
      finish()
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  })
  return <div className="tempo-guide">
    <div className="guide-spot" ref={box} aria-hidden="true" />
    <aside ref={tip} role="dialog" tabIndex={-1} aria-labelledby="guide-title" aria-describedby="guide-body">
      <div className="guide-top">
        <Icon size={20} />
        <span>{index + 1} / {steps.length}</span>
        <progress value={index + 1} max={steps.length} />
        <button type="button" className="icon-btn" aria-label={t('Skip tour')} onClick={() => { leave(); finish() }}><X size={16} /></button>
      </div>
      <div key={index} aria-live="polite">
        <h2 id="guide-title">{t(title)}</h2>
        <p id="guide-body">{t(last && loading ? 'Loading…' : last && !ready ? 'Choose a song or add a folder first. You can also start the flow later from Home.'
          : last && single ? 'Your flow starts with this song. Add more music to build a longer mix.' : description)}</p>
      </div>
      <div className="guide-buttons">
        <button className="icon-btn" aria-label={t('Back')} onClick={() => go(-1)}><ArrowLeft size={17} /></button>
        {!last && <button className="btn btn-ghost" onClick={() => { leave(); finish() }}>{t('Skip')}</button>}
        <button className="btn btn-primary" disabled={last && loading} onClick={() => last ? launch() : go(1)}>
          {last && !loading && (ready ? <Play size={14} fill="currentColor" /> : <Heart size={14} />)}
          {t(last ? loading ? 'Loading…' : ready ? 'Start My flow' : 'Choose music' : 'Continue tour')}
          {!last && <ArrowRight size={15} />}
        </button>
      </div>
    </aside>
  </div>
}
