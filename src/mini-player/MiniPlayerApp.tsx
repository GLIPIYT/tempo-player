import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { cursorPosition, getCurrentWindow } from '@tauri-apps/api/window'
import {
  ChevronDown,
  ChevronUp,
  Heart,
  Music,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react'
import { fmtTime } from '../utils/format'
import { applyTheme } from '../theme/engine'
import { en } from '../i18n/en'
import { ru } from '../i18n/ru'
import { connectNativeMini, nativeMiniAction, nativeMiniState } from './nativePlayback'
import { createLatestShapeQueue } from './shapeQueue'
import { MINI_SHAPE_EVENT } from './miniLyrics'
import {
  EV_ACTION,
  EV_PEEK,
  EV_READY,
  EV_REANCHOR,
  EV_STATE,
  EV_TICK,
  MINI_COLLAPSED_SIZE,
  MINI_EXPANDED_SIZE,
  MINI_HIDDEN_SIZE,
  OPEN_ANIMATION_MS,
  emitToMain,
  listenFor,
  loadMiniSnapshot,
  positionMiniWindow,
  type MiniPeek,
  type MiniPlayerAction,
  type MiniPlayerState,
} from './contract'

/** Read once, before React mounts: covers the cold start described in contract.ts. */
const boot = loadMiniSnapshot()

/** Ignore incoming ticks for a moment after a seek, they describe the old position. */
const SEEK_LOCK_MS = 1200
const SMOOTH_FACTOR = 0.28
const SMOOTH_SNAP_SEC = 0.9
const READY_PING_ATTEMPTS = 10
const READY_PING_MS = 250
/** Must match the transform transition on `.mini-pill` in the stylesheet. */
const PILL_SLIDE_MS = 220
/** Pill caption cycle: the track name holds longer than the artist. */
const PILL_TITLE_MS = 8000
const PILL_ARTIST_MS = 4000
/** How often the cursor is checked while the mini player is collapsed. */
const HOVER_POLL_MS = 250
/**
 * The reveal zone is virtual - it is only used by the cursor poll, not by the
 * window - so it can be generous without the window swallowing any more clicks.
 */
const TRIGGER_MARGIN_X = 60
const TRIGGER_MIN_HEIGHT = 12
const TRIGGER_BOTTOM_MARGIN = 6
/** How long the pill lingers after an automatic peek, relative to the peek. */
const PILL_LINGER_FACTOR = 1.5

type Shape = 'pill' | 'hidden' | 'card'

/**
 * Two labels sharing one slot: the outgoing one slides left while the incoming
 * one arrives from the right. Both stay absolutely positioned so nothing
 * reflows mid-transition.
 */
function SwapText({
  first,
  second,
  showSecond,
  className,
}: {
  first: string
  second: string
  showSecond: boolean
  className?: string
}) {
  return (
    <span className={className ? `swap ${className}` : 'swap'}>
      <span className={`swap-item${showSecond ? ' is-left' : ''}`}>{first}</span>
      <span className={`swap-item${showSecond ? '' : ' is-right'}`}>{second}</span>
    </span>
  )
}

export default function MiniPlayerApp() {
  const [state, setState] = useState<MiniPlayerState | null>(boot?.state ?? null)
  const [expanded, setExpanded] = useState(false)
  const [renderExpanded, setRenderExpanded] = useState(false)
  /** Manual opens unfold out of the pill; automatic peeks just fade in. */
  const [unfold, setUnfold] = useState(false)
  const [hovering, setHovering] = useState(false)
  /** Keeps the pill on screen for a while after an automatic peek. */
  const [pillHold, setPillHold] = useState(false)
  const [position, setPosition] = useState(boot?.position ?? 0)
  const [visual, setVisual] = useState(boot?.position ?? 0)
  const [volumeOpen, setVolumeOpen] = useState(false)
  const [cover, setCover] = useState<string | null>(boot?.state.track?.artwork ?? null)
  const [nowPlaying, setNowPlaying] = useState(false)
  const [pillPhase, setPillPhase] = useState<'title' | 'artist'>('title')

  // A cached snapshot or an audio event does not confirm the current UI
  // preferences. Only an answer from the main window does.
  const gotStateRef = useRef(false)
  /**
   * Set once the user touches the card. Ignore automatic end-of-track peeks
   * until the card folds away, so playback cannot restart its timer or heading
   * while the user is driving.
   */
  const engagedRef = useRef(false)
  const stateRef = useRef(state)
  stateRef.current = state
  const nativeSnapshotRef = useRef<import('../player/controller').PlayerSnapshot | null>(null)
  const seekLockRef = useRef(0)
  const visualRef = useRef(boot?.position ?? 0)
  const collapseTimerRef = useRef(0)
  const closeTimerRef = useRef(0)
  const nowPlayingTimerRef = useRef(0)
  const pillHoldTimerRef = useRef(0)
  const barRef = useRef<HTMLDivElement | null>(null)
  const volumeRef = useRef<HTMLDivElement | null>(null)
  const scrubbingRef = useRef(false)
  const shapeRef = useRef<Shape>('pill')
  const transitionRef = useRef(0)

  const track = state?.track ?? null
  const duration = track?.durationSec ?? 0
  const artist = track?.artist ?? ''
  const alwaysShowButton = state?.alwaysShowButton === true
  const pillVisible = !renderExpanded && (alwaysShowButton || hovering || pillHold)

  const t = useMemo(() => {
    const dict = state?.lang === 'ru' ? ru : en
    return (key: string) => dict[key] ?? en[key] ?? key
  }, [state?.lang])

  const emitAction = useCallback((action: MiniPlayerAction) => {
    void nativeMiniAction(action, stateRef.current).then(handled => {
      if (!handled) return emitToMain(EV_ACTION, action)
    }).catch(error => console.warn('[tempo mini action]', error))
  }, [])

  useEffect(() => connectNativeMini(snapshot => {
    nativeSnapshotRef.current = snapshot
    setState(current => nativeMiniState(current, snapshot))
    if (Date.now() >= seekLockRef.current) setPosition(snapshot.position)
  }), [])

  // --- window shape -------------------------------------------------------

  const queueShape = useMemo(() => createLatestShapeQueue(async (shape: Shape) => {
    const size =
      shape === 'card' ? MINI_EXPANDED_SIZE : shape === 'pill' ? MINI_COLLAPSED_SIZE : MINI_HIDDEN_SIZE
    try {
      await positionMiniWindow(getCurrentWindow(), size.width, size.height)
      void emitToMain(MINI_SHAPE_EVENT, { height: shape === 'hidden' ? 0 : size.height }).catch(() => {})
    } catch (error) {
      console.warn('[tempo mini position]', shape, error)
    }
  }), [])
  const applyShape = useCallback((shape: Shape) => {
    shapeRef.current = shape
    return queueShape(shape)
  }, [queueShape])

  useEffect(() => {
    const stop = listenFor(EV_REANCHOR, () => void queueShape(shapeRef.current))
    return () => { void stop.then(unlisten => unlisten()) }
  }, [queueShape])

  const clearTimers = useCallback(() => {
    window.clearTimeout(collapseTimerRef.current)
    window.clearTimeout(closeTimerRef.current)
    window.clearTimeout(nowPlayingTimerRef.current)
    window.clearTimeout(pillHoldTimerRef.current)
  }, [])

  const expand = useCallback(
    async (withUnfold: boolean) => {
      const transition = ++transitionRef.current
      clearTimers()
      setNowPlaying(false)
      setPillHold(false)
      setUnfold(withUnfold)
      // a manual open is a deliberate act, so peeks are ignored from then on;
      // a peek-driven open stays peek-driven, so an auto-advance can refresh it
      engagedRef.current = withUnfold
      // grow the window first: mounting the card into a 124px-wide window and
      // resizing afterwards is what made the automatic open feel like a jump
      await applyShape('card')
      if (transitionRef.current !== transition) return
      setRenderExpanded(true)
      // mount, then flip the class a frame later, otherwise the transition is
      // skipped because both changes land in the same commit
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          if (transitionRef.current === transition) setExpanded(true)
        })
      })
    },
    [applyShape, clearTimers],
  )

  const collapse = useCallback(
    (holdPillMs = 0) => {
      if (shapeRef.current !== 'card') return
      ++transitionRef.current
      clearTimers()
      setExpanded(false)
      setNowPlaying(false)
      // shrink the window only after the closing animation has played
      closeTimerRef.current = window.setTimeout(() => {
        setRenderExpanded(false)
        engagedRef.current = false
        void applyShape('pill')
        // after an automatic peek the pill stays put for a while instead of
        // vanishing the moment the card folds away
        if (holdPillMs > 0) {
          setPillHold(true)
          pillHoldTimerRef.current = window.setTimeout(() => setPillHold(false), holdPillMs)
        }
      }, OPEN_ANIMATION_MS)
    },
    [applyShape, clearTimers],
  )

  // The window follows the pill. It grows immediately but only shrinks after
  // the slide-up has finished, so the pill is never clipped mid-animation.
  useEffect(() => {
    if (renderExpanded || shapeRef.current === 'card') return
    if (pillVisible) {
      void applyShape('pill')
      return
    }
    const timer = window.setTimeout(() => {
      if (shapeRef.current !== 'card') void applyShape('hidden')
    }, PILL_SLIDE_MS)
    return () => window.clearTimeout(timer)
  }, [pillVisible, renderExpanded, applyShape])

  /**
   * The hover state comes from polling the OS cursor, not from mouse events.
   *
   * A transparent always-on-top window delivers `mouseenter`/`mouseleave`
   * unreliably on Windows - which is why the pill sometimes failed to appear on
   * hover and never parked again once it had. Polling the cursor against a
   * virtual zone is deterministic, and because the zone lives here rather than
   * in the window geometry it can be generous without the window intercepting
   * any extra clicks.
   */
  useEffect(() => {
    if (renderExpanded) return
    let cancelled = false
    let timer = 0
    const win = getCurrentWindow()
    let wasInside = false
    const tick = async () => {
      if (cancelled) return
      try {
        const [cursor, origin, size] = await Promise.all([
          cursorPosition(),
          win.outerPosition(),
          win.outerSize(),
        ])
        if (cancelled) return
        const inside =
          cursor.x >= origin.x - TRIGGER_MARGIN_X &&
          cursor.x <= origin.x + size.width + TRIGGER_MARGIN_X &&
          cursor.y >= origin.y &&
          cursor.y <=
            origin.y + Math.max(size.height, TRIGGER_MIN_HEIGHT) + TRIGGER_BOTTOM_MARGIN
        // A fullscreen application can leave the window behind the desktop
        // while it still reports "always on top". Lift it on intentional hover.
        if (inside && !wasInside) void emitToMain('mini-player:hover-enter', {}).catch(() => {})
        wasInside = inside
        setHovering(inside)
      } catch {
        /* window may be gone while the app shuts down */
      }
      if (!cancelled) timer = window.setTimeout(tick, HOVER_POLL_MS)
    }
    timer = window.setTimeout(tick, HOVER_POLL_MS)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [renderExpanded])

  // --- events from the main window ---------------------------------------

  useEffect(() => {
    let cancelled = false
    let attempts = 0
    let timer = 0
    const ping = () => {
      if (cancelled || gotStateRef.current) return
      void emitToMain(EV_READY, {}).catch(() => {})
      attempts += 1
      if (!gotStateRef.current && attempts < READY_PING_ATTEMPTS) {
        timer = window.setTimeout(ping, READY_PING_MS)
      }
    }
    // the bridge may not have attached its listeners yet - keep asking until a
    // state arrives, otherwise the window stays empty until the next track
    ping()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [])

  useEffect(() => {
    let unlisten: (() => void) | null = null
    let disposed = false
    void listenFor<MiniPlayerState>(EV_STATE, (next) => {
      gotStateRef.current = true
      const snapshot = nativeSnapshotRef.current
      setState(snapshot ? nativeMiniState(next, snapshot) : next)
      applyTheme(next.theme)
    }).then((fn) => {
      if (disposed) fn()
      else unlisten = fn
    })
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [])

  useEffect(() => {
    let unlisten: (() => void) | null = null
    let disposed = false
    void listenFor<number>(EV_TICK, (seconds) => {
      if (Date.now() < seekLockRef.current) return
      setPosition(seconds)
    }).then((fn) => {
      if (disposed) fn()
      else unlisten = fn
    })
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [])

  useEffect(() => {
    let unlisten: (() => void) | null = null
    let disposed = false
    void listenFor<MiniPeek>(EV_PEEK, (peek) => {
      // the user is driving the card: the track change came from their own
      // click, so leave the card alone
      if (engagedRef.current) return
      const current = stateRef.current
      void expand(false)
      window.clearTimeout(collapseTimerRef.current)
      window.clearTimeout(nowPlayingTimerRef.current)
      if (current?.showNowPlaying) {
        setNowPlaying(true)
        // the heading holds for half the time the card stays open
        nowPlayingTimerRef.current = window.setTimeout(
          () => setNowPlaying(false),
          peek.autoCollapseMs / 2,
        )
      }
      if (peek.autoCollapseMs > 0) {
        collapseTimerRef.current = window.setTimeout(
          () => collapse(peek.autoCollapseMs * PILL_LINGER_FACTOR),
          peek.autoCollapseMs,
        )
      }
    }).then((fn) => {
      if (disposed) fn()
      else unlisten = fn
    })
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [expand, collapse])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') collapse()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [collapse])

  useEffect(
    () => () => {
      clearTimers()
    },
    [clearTimers],
  )

  // --- pill caption: track name and artist take turns ---------------------

  useEffect(() => {
    if (renderExpanded || !artist) {
      setPillPhase('title')
      return
    }
    let cancelled = false
    let timer = 0
    const run = (phase: 'title' | 'artist') => {
      setPillPhase(phase)
      timer = window.setTimeout(
        () => {
          if (!cancelled) run(phase === 'title' ? 'artist' : 'title')
        },
        phase === 'title' ? PILL_TITLE_MS : PILL_ARTIST_MS,
      )
    }
    run('title')
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [renderExpanded, artist, track?.key])

  // --- cover: swap only once the new file has decoded ---------------------

  useEffect(() => {
    const url = track?.artwork ?? null
    if (!url) {
      setCover(null)
      return
    }
    let cancelled = false
    const img = new Image()
    img.onload = () => {
      if (!cancelled) setCover(url)
    }
    img.src = url
    return () => {
      cancelled = true
    }
  }, [track?.artwork])

  useEffect(() => {
    const url = track?.nextArtwork
    if (!url) return
    // warm the next track's cover while the current one plays, so the swap on
    // track change is instant instead of showing an empty square
    const img = new Image()
    img.src = url
  }, [track?.nextArtwork])

  // --- progress smoothing -------------------------------------------------

  useEffect(() => {
    const target = position
    const current = visualRef.current
    if (Math.abs(target - current) > SMOOTH_SNAP_SEC || scrubbingRef.current) {
      visualRef.current = target
      setVisual(target)
      return
    }
    let raf = 0
    const step = () => {
      const diff = target - visualRef.current
      if (Math.abs(diff) <= 0.02) {
        visualRef.current = target
        setVisual(target)
        return
      }
      visualRef.current += diff * SMOOTH_FACTOR
      setVisual(visualRef.current)
      raf = window.requestAnimationFrame(step)
    }
    raf = window.requestAnimationFrame(step)
    return () => window.cancelAnimationFrame(raf)
  }, [position])

  // --- seeking ------------------------------------------------------------

  const seekFromClientX = useCallback(
    (clientX: number, bar: HTMLDivElement | null) => {
      if (!bar || duration <= 0) return
      const rect = bar.getBoundingClientRect()
      const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width))
      const seconds = ratio * duration
      seekLockRef.current = Date.now() + SEEK_LOCK_MS
      visualRef.current = seconds
      setVisual(seconds)
      setPosition(seconds)
      emitAction({ type: 'seek', seconds })
    },
    [duration, emitAction],
  )

  const onBarPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId)
    scrubbingRef.current = true
    seekFromClientX(e.clientX, barRef.current)
  }
  const onBarPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!scrubbingRef.current) return
    seekFromClientX(e.clientX, barRef.current)
  }
  const onBarPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.currentTarget.releasePointerCapture(e.pointerId)
    scrubbingRef.current = false
  }

  const onVolumePointer = (e: ReactPointerEvent<HTMLDivElement>) => {
    const bar = volumeRef.current
    if (!bar) return
    const rect = bar.getBoundingClientRect()
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
    emitAction({ type: 'set_volume', volume: ratio })
  }

  // --- render -------------------------------------------------------------

  const pct = duration > 0 ? Math.min(100, Math.max(0, (visual / duration) * 100)) : 0
  const volume = state?.volume ?? 0
  const repeat = state?.repeat ?? 'off'

  return (
    <div className="mini-root">
      {renderExpanded && (
        <div
          className={`mini-card${expanded ? ' is-open' : ''}${unfold ? ' is-unfold' : ''}`}
          onPointerDown={() => {
            engagedRef.current = true
          }}
        >
          <button type="button" className="mini-grabber" onClick={() => collapse()} title={t('Collapse')}>
            <ChevronUp size={13} />
          </button>

          <div className="mini-head">
            <button
              type="button"
              className="mini-cover"
              onClick={() => emitAction({ type: 'show_main' })}
              title={t('Show Tempo')}
            >
              {cover ? <img src={cover} alt="" draggable={false} /> : <Music size={16} />}
            </button>
            <div className="mini-meta">
              <SwapText
                className="mini-title"
                first={t('Now playing:')}
                second={track?.title ?? t('Nothing playing')}
                showSecond={!nowPlaying}
              />
              <div className="mini-artist" title={artist}>
                {artist || track?.album || '\u00a0'}
              </div>
            </div>
          </div>

          {/* transport sits on its own centred row; the secondary controls and
              the volume flank it and stay above the progress bar */}
          <div className="mini-controls">
            <div className="mini-controls-left">
              <button
                type="button"
                className={`mini-btn mini-btn-sm${state?.shuffle ? ' is-active' : ''}`}
                onClick={() => emitAction({ type: 'toggle_shuffle' })}
                title={t('Shuffle')}
              >
                <Shuffle size={14} />
              </button>
              <button
                type="button"
                className={`mini-btn mini-btn-sm${repeat !== 'off' ? ' is-active' : ''}`}
                onClick={() => emitAction({ type: 'toggle_repeat' })}
                title={t('Repeat')}
              >
                {repeat === 'one' ? <Repeat1 size={14} /> : <Repeat size={14} />}
              </button>
              <button
                type="button"
                className={`mini-btn mini-btn-sm${state?.liked ? ' is-active' : ''}`}
                onClick={() => emitAction({ type: 'toggle_like' })}
                disabled={track?.dbId == null}
                title={t('Like')}
              >
                <Heart size={14} fill={state?.liked ? 'currentColor' : 'none'} />
              </button>
            </div>

            <div className="mini-transport">
              <button
                type="button"
                className="mini-btn"
                onClick={() => emitAction({ type: 'prev' })}
                title={t('Previous')}
              >
                <SkipBack size={17} />
              </button>
              <button
                type="button"
                className="mini-btn mini-btn-play"
                onClick={() => emitAction({ type: 'toggle_play' })}
                title={state?.isPlaying ? t('Pause') : t('Play')}
              >
                {state?.isPlaying ? <Pause size={18} /> : <Play size={18} />}
              </button>
              <button
                type="button"
                className="mini-btn"
                onClick={() => emitAction({ type: 'next' })}
                title={t('Next')}
              >
                <SkipForward size={17} />
              </button>
            </div>

            <div
              className={`mini-volume${volumeOpen ? ' is-open' : ''}`}
              onMouseEnter={() => setVolumeOpen(true)}
              onMouseLeave={() => setVolumeOpen(false)}
            >
              <button
                type="button"
                className="mini-btn mini-btn-sm"
                onClick={() => emitAction({ type: 'toggle_mute' })}
                title={t('Mute')}
              >
                {volume > 0 ? <Volume2 size={14} /> : <VolumeX size={14} />}
              </button>
              <div
                className="mini-volume-bar"
                ref={volumeRef}
                onPointerDown={onVolumePointer}
                onPointerMove={(e) => {
                  if (e.buttons === 1) onVolumePointer(e)
                }}
              >
                <div className="mini-volume-fill" style={{ width: `${Math.round(volume * 100)}%` }} />
              </div>
            </div>
          </div>

          <div className="mini-progress">
            <span className="mini-time">{fmtTime(visual)}</span>
            <div
              className="mini-bar"
              ref={barRef}
              onPointerDown={onBarPointerDown}
              onPointerMove={onBarPointerMove}
              onPointerUp={onBarPointerUp}
              onPointerCancel={onBarPointerUp}
            >
              <div className="mini-bar-fill" style={{ width: `${pct}%` }} />
              <div className="mini-bar-knob" style={{ left: `${pct}%` }} />
            </div>
            <span className="mini-time mini-time-right">{fmtTime(duration)}</span>
          </div>
        </div>
      )}

      {!renderExpanded && (
        <button
          type="button"
          className={`mini-pill${pillVisible ? ' is-shown' : ''}`}
          onClick={() => void expand(true)}
          title={track?.title ?? t('Expand')}
        >
          <span className="mini-pill-fill" style={{ width: `${pct}%` }} />
          <span className="mini-pill-label">
            <SwapText
              className="mini-pill-swap"
              first={track?.title ?? t('Nothing playing')}
              second={artist}
              showSecond={pillPhase === 'artist' && artist !== ''}
            />
            <ChevronDown size={13} />
          </span>
        </button>
      )}
    </div>
  )
}
