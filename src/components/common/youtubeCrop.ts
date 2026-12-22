// Some YouTube thumbnails are a square album inside a 16:9 video, itself
// letterboxed to 4:3. Inspect only the square that object-fit:cover displays.
const side = 64
const scales = new Map<string, number>()

function inset(pixels: Uint8ClampedArray, vertical: boolean, reverse: boolean) {
  const offset = (row: number, along: number) => {
    const pos = reverse ? side - row - 1 : row
    return 4 * (vertical ? along * side + pos : pos * side + along)
  }
  const ref = offset(0, side / 2)
  const r = pixels[ref], g = pixels[ref + 1], b = pixels[ref + 2]
  if (Math.max(r, g, b) > 85 || Math.max(r, g, b) - Math.min(r, g, b) > 42) return 0
  for (let row = 0; row <= 13; row++) {
    let different = 0
    for (let i = 9; i < side - 9; i++) {
      const j = offset(row, i)
      if (Math.abs(pixels[j] - r) + Math.abs(pixels[j + 1] - g) + Math.abs(pixels[j + 2] - b) > 42) different++
    }
    if (different > 5) return row
  }
  return 0
}

function detect(image: HTMLImageElement) {
  const w = image.naturalWidth, h = image.naturalHeight
  const square = Math.min(w, h)
  const fallback = w * 3 === h * 4 ? 4 / 3 : 1
  if (!square) return 1
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = side
  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return fallback
    ctx.drawImage(image, (w - square) / 2, (h - square) / 2, square, square, 0, 0, side, side)
    const pixels = ctx.getImageData(0, 0, side, side).data
    let crop = 0
    for (const axis of [true, false]) {
      const a = inset(pixels, axis, false), b = inset(pixels, axis, true)
      if (a >= 2 && b >= 2 && Math.abs(a - b) <= 2) crop = Math.max(crop, a, b)
    }
    // Often the side borders are a tinted, blurred copy of the artwork.
    // Two letterbox bars alone suffice to recover the central square.
    return crop ? side / (side - 2 * crop - 1) : fallback
  } catch {
    // Opaque CDN response. Only known letterboxed video renditions are safe.
    return fallback
  } finally { canvas.width = canvas.height = 0 }
}

const pending = new Map<HTMLImageElement, string>()
let scheduled = false

function apply(image: HTMLImageElement, scale: number) {
  image.style.transform = scale > 1 ? 'scale(' + scale + ')' : ''
}

// Avoid many synchronous readbacks in the frame that mounts the queue.
// The player can also prime the scale on a detached, decoded Image.
function schedule() {
  if (scheduled || !pending.size) return
  scheduled = true
  const run = () => {
    scheduled = false
    const next = pending.entries().next().value
    if (!next) return
    const [image, key] = next
    pending.delete(image)
    if ((image.currentSrc || image.src) === key && image.complete && image.naturalWidth) {
      let scale = scales.get(key)
      if (scale === undefined) {
        scale = detect(image)
        if (scales.size >= 384) scales.delete(scales.keys().next().value!)
        scales.set(key, scale)
      }
      apply(image, scale)
    }
    schedule()
  }
  if (window.requestIdleCallback) window.requestIdleCallback(run, { timeout: 100 })
  else window.setTimeout(run, 16)
}

export function cropYoutubeCover(image: HTMLImageElement) {
  const key = image.currentSrc || image.src
  const known = scales.get(key)
  if (known !== undefined) { apply(image, known); return }
  apply(image, image.naturalWidth * 3 === image.naturalHeight * 4 ? 4 / 3 : 1)
  if (pending.size >= 48) pending.delete(pending.keys().next().value!)
  pending.set(image, key)
  schedule()
}
