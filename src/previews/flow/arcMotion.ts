import { wrapped } from './music'

// A track is one unit of travel. Keep the centre under the pointer at every
// breakpoint, then decrease the horizontal spacing as the arc curves upwards.
export function arcPitch(width: number, height: number) {
  if (width < 620) return width * .26
  return width < height * 2.2 ? width * .16 : height * .32
}

export function arcPose(offset: number, length: number) {
  const d = Math.abs(offset)
  const t = Math.max(0, 1 - d)
  const focus = t * t * (3 - 2 * t)
  return {
    '--wide-x': offset * (33.75 - d * 1.8),
    '--narrow-x': offset * (16.6 - d * .9),
    '--mobile-x': offset * (28.5 - d * 2.5),
    '--rise': d * (2.5 * d + 1.5 * Math.min(d, 1)),
    '--scale': .676 + .324 * focus,
    '--light': Math.max(.45, .89 - .025 * d * d),
    '--focus': focus,
    // Small mixes wrap inside the frame. Fade the outgoing edge before the
    // same track re-enters on the other side.
    opacity: length < 3 || length > 10 ? 1 : Math.min(1, 2 * (Math.floor((length - 1) / 2) + .5 - d)),
    zIndex: 60 - Math.round(d * 10),
  }
}

export function closestTurn(position: number, index: number, length: number) {
  const centre = Math.round(position)
  const forward = wrapped(index - centre, length)
  return centre + (forward > length / 2 ? forward - length : forward)
}

export function coastTarget(position: number, speed: number, length: number) {
  // Speed is in covers/second. A held drag has zero velocity on release.
  const limit = Math.min(2, (length - 1) / 2)
  return Math.round(position + Math.max(-limit, Math.min(limit, speed * .15)))
}
