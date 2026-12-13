export const maxSlots = 8
export const cruise = 1 / 6 // covers per second
const friction = 2.4
const mod = (value: number, size: number) => ((value % size) + size) % size

export const wheelLayer = (slot: number, step: number, size: number) => mod(slot - step, size)

export function wheelIndex(slot: number, step: number, pool: number) {
  return mod(step + wheelLayer(slot, step, Math.min(pool, maxSlots)), pool)
}

export function wheelLayout(width: number, height: number, size: number) {
  const side = Math.min(width * .24, height * .64, 232)
  const pitch = Math.min(width * .78 / size, side * .53)
  return { side, pitch, size, height }
}

// One slot wraps at each half-step. Both ends are below the clipping edge,
// even at maximum rotation, so replacing a sleeve never requires a fade.
export function wheelPose(layout: ReturnType<typeof wheelLayout>, distance: number) {
  const { side, pitch, size, height } = layout
  const t = 2 * distance / size
  const drop = height * .56 + side * .8 + 22
  const y = height * .44 + drop * (.2 * t ** 2 + .8 * t ** 6)
  return { x: distance * pitch, y, angle: t * 34, visible: y - side * .71 < height }
}

// Integrate the falloff analytically so a flick travels the same distance at
// different refresh rates. A reverse flick slows down before resuming cruise.
export function glide(speed: number, seconds: number) {
  const decay = Math.exp(-friction * seconds)
  return {
    distance: cruise * seconds + (speed - cruise) * (1 - decay) / friction,
    speed: cruise + (speed - cruise) * decay,
  }
}

export class WheelGrab {
  private lastX: number
  private lastMove: number
  private speed = 0
  private moved = false

  constructor(readonly pointer: number, x: number, private start: number, private pitch: number, private startY = 0) {
    this.lastX = x
    this.lastMove = start
  }

  move(x: number, time: number, y = this.startY) {
    const delta = this.lastX - x
    if (!this.moved && Math.hypot(delta, y - this.startY) < 5) return 0
    this.moved = true
    if (!delta) return 0
    const elapsed = Math.max(8, time - this.lastMove)
    const distance = delta / this.pitch
    const velocity = Math.min(12, Math.max(-12, distance * 1000 / elapsed))
    this.speed += (velocity - this.speed) * (1 - Math.exp(-elapsed / 35))
    this.lastX = x
    this.lastMove = time
    return distance
  }

  release(time: number) {
    const click = !this.moved && time - this.start < 300
    const idle = time - this.lastMove
    const speed = idle >= 100 ? 0 : this.speed * (1 - idle / 100)
    return { click, speed: click ? cruise : speed }
  }
}
