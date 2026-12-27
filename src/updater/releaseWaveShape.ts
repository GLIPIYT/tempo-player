const tau = Math.PI * 2
const steps = 36
const samples = 80
const spacing = 320 / samples
type Focus = { x: number; y: number; strength: number }

// Sample a closed loop once. Each column holds the height of the envelope
// or the signed displacement of one of the two thin lines.
function sample(step: number, layer: number, beta: boolean) {
  const angle = tau * step / steps
  const phase = beta ? angle + .11 * Math.sin(2 * angle) + .025 * Math.sin(4 * angle) : angle
  return Float32Array.from({ length: samples + 1 }, (_, index) => {
    const t = index / samples
    const bell = (center: number, width: number) => Math.exp(-(((t - center) / width) ** 2))
    const amplitude = 1.8 + 34 * bell(.59 + Math.sin(phase) * .058, .166)
      + 10 * bell(.31 + .04 * Math.cos(phase), .14) + 10 * bell(.83, .092)
    const a = t * tau
    const wave = .72 * Math.sin(7 * a - phase * 3 + layer)
      + .26 * Math.sin(11 * a - phase * 2 - layer) + .11 * Math.sin(4 * a + phase)
    return layer ? amplitude * wave * .78 : amplitude * (.23 + .86 * Math.abs(wave))
  })
}

// Interpolate the same keyframes as SVG. The cursor changes only the heights
// within its radius, with zero displacement and slope at the edge.
function pathAt(from: Float32Array, filled: boolean, to = from, mix = 0, focus?: Focus) {
  function line(side: number) {
    let path = '', lastX = 0, lastY = 0
    for (let i = 0; i <= samples; i++) {
      const col = side < 0 ? samples - i : i
      const x = col * spacing
      const height = side * (from[col] + (to[col] - from[col]) * mix)
      let y = 48 + height
      if (focus) {
        const distance = (x - focus.x) / 54
        if (Math.abs(distance) < 1) {
          const weight = focus.strength * (1 - distance * distance) ** 2
          const pull = (focus.y - 48) * (filled ? .22 : .32)
          const crest = (filled ? side * 3 : 0) + 9 * height / (5 + Math.abs(height))
          y += weight * (pull + crest) * Math.max(.18, 1 - Math.abs(height) / 48)
        }
      }
      y = Math.round(y * 100) / 100
      if (!i) path = (side < 0 ? 'L' : 'M') + x + ' ' + y
      else path += 'Q' + lastX + ' ' + lastY + ' ' + (lastX + x) / 2 + ' ' + Math.round((lastY + y) * 50) / 100
      lastX = x
      lastY = y
    }
    return path + 'L' + lastX + ' ' + lastY
  }
  return line(1) + (filled ? line(-1) + 'Z' : '')
}

function makeLayer(layer: number, beta: boolean, animate: boolean) {
  const duration = beta ? (layer ? 4.9 : 4.1) : (layer ? 5.2 : 4.4)
  const heights = Array.from({ length: animate ? steps + 1 : 1 }, (_, step) => sample(step, layer, beta))
  const paths = heights.map(frame => pathAt(frame, !layer))
  return {
    duration, start: paths[0], frames: paths.join(';'),
    at(time: number, focus: Focus) {
      if (!animate) return paths[0]
      const step = (time / duration % 1) * steps
      const i = Math.floor(step)
      return pathAt(heights[i], !layer, heights[i + 1], step - i, focus)
    },
  }
}

const cache = new Map<string, ReturnType<typeof makeLayer>[]>()
export function waveLayers(beta: boolean, animate: boolean) {
  const key = !animate ? 'still' : beta ? 'beta' : 'regular'
  const saved = cache.get(key)
  if (saved) return saved
  const paths = [0, 1.65, 3.35].map(layer => makeLayer(layer, beta, animate))
  cache.set(key, paths)
  return paths
}
