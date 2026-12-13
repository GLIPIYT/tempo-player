import { cruise, glide, WheelGrab, wheelLayer, wheelLayout, wheelPose } from './wheelMotion'

export function attachWheelMotion(track: HTMLDivElement, onStep: (step: number) => void) {
  const slots = Array.from(track.querySelectorAll<HTMLButtonElement>('.wheel-hit'), button => ({
    button, art: button.nextElementSibling as HTMLElement,
  }))
  const size = slots.length
  if (!size) return
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
  let layout = wheelLayout(track.clientWidth, track.clientHeight, size)
  let position = 0
  let step = 0
  let speed = cruise
  let grab: WheelGrab | null = null
  let suppressClick = false
  let visible = false
  let frame = 0
  let lastTime = 0

  function paint() {
    const next = Math.floor(position + .5)
    if (step !== next) {
      step = next
      onStep(step)
    }
    slots.forEach(({ button, art }, slot) => {
      const distance = wheelLayer(slot, step, size) - (size - 1) / 2 - (position - step)
      const { x, y, angle, visible } = wheelPose(layout, distance)
      const transform = `translate3d(${x}px,${y}px,0) rotate(${angle}deg)`
      button.style.transform = art.style.transform = transform
      const tabIndex = visible ? 0 : -1
      if (button.tabIndex !== tabIndex) button.tabIndex = tabIndex
    })
  }

  function tick(now: number) {
    const elapsed = Math.max(0, now - lastTime)
    // Slow automatic motion only needs ~30 fps. Use every frame for a flick.
    if (elapsed >= 30 || Math.abs(speed - cruise) > .1) {
      lastTime = now
      const motion = glide(speed, Math.min(100, elapsed) / 1000)
      speed = motion.speed
      position += motion.distance
      paint()
    }
    frame = requestAnimationFrame(tick)
  }

  function update() {
    const running = size > 1 && visible && !grab && !reduced.matches && !document.hidden &&
      !track.querySelector(':focus-visible')
    if (running && !frame) {
      lastTime = performance.now()
      frame = requestAnimationFrame(tick)
    } else if (!running && frame) {
      cancelAnimationFrame(frame)
      frame = 0
    }
  }

  function resize() {
    layout = wheelLayout(track.clientWidth, track.clientHeight, size)
    track.style.setProperty('--sleeve-size', layout.side + 'px')
    paint()
  }

  function down(event: PointerEvent) {
    const button = event.target
    if (grab || !event.isPrimary || event.button !== 0 || !(button instanceof HTMLButtonElement)) return
    const scale = track.getBoundingClientRect().width / track.clientWidth
    button.setPointerCapture(event.pointerId)
    grab = new WheelGrab(event.pointerId, event.clientX, event.timeStamp, Math.max(1, layout.pitch * scale), event.clientY)
    suppressClick = false
    track.dataset.held = 'true'
    update()
  }

  function move(event: PointerEvent) {
    if (event.pointerId !== grab?.pointer) return
    const distance = grab.move(event.clientX, event.timeStamp, event.clientY)
    if (!distance || size < 2) return
    if (!track.dataset.dragging) track.dataset.dragging = 'true'
    position += distance
    paint()
  }

  function finish(event?: PointerEvent) {
    if (!grab || (event && event.pointerId !== grab.pointer)) return
    const up = event?.type === 'pointerup'
    if (up) move(event)
    const result = up ? grab.release(event.timeStamp) : { click: false, speed: cruise }
    suppressClick = !result.click
    speed = reduced.matches ? cruise : result.speed
    grab = null
    delete track.dataset.held
    delete track.dataset.dragging
    update()
  }

  const events = new AbortController()
  const { signal } = events
  track.addEventListener('pointerdown', down, { signal })
  track.addEventListener('pointermove', move, { signal })
  track.addEventListener('pointerup', finish, { signal })
  track.addEventListener('pointercancel', finish, { signal })
  track.addEventListener('lostpointercapture', finish, { signal })
  track.addEventListener('click', event => {
    // Native buttons still emit a click after pointer capture. Keep keyboard activation.
    if (suppressClick && event.detail) event.stopPropagation()
  }, { capture: true, signal })
  track.addEventListener('focusin', update, { signal })
  track.addEventListener('focusout', update, { signal })
  window.addEventListener('blur', () => finish(), { signal })
  document.addEventListener('visibilitychange', update, { signal })
  reduced.addEventListener('change', update, { signal })
  const intersection = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting
    update()
  })
  const observer = new ResizeObserver(resize)
  resize()
  observer.observe(track)
  intersection.observe(track)
  return () => {
    events.abort()
    cancelAnimationFrame(frame)
    observer.disconnect()
    intersection.disconnect()
  }
}
