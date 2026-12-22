type Area = { position: { x: number; y: number }; size: { width: number; height: number } }

// The text is anchored inside the window too, so reserving room for a
// wrapped line never moves a short phrase away from the screen edge.
export function lyricBounds(area: Area, scale: number, position: number, fontSize: number, miniHeight: number) {
  const aw = area.size.width / scale,
    ah = area.size.height / scale
  const col = position % 3,
    row = Math.floor(position / 3)
  const width = Math.min(700, aw - 12)
  // Two 1.4em line boxes plus space for descenders and the outer shadow.
  const height = Math.ceil(2.8 * fontSize) + 24
  const x = area.position.x / scale + (col === 0 ? 6 : col === 1 ? (aw - width) / 2 : aw - width - 6)
  const y =
    area.position.y / scale +
    (row === 0 ? (position === 1 ? miniHeight : 0) : row === 1 ? (ah - height) / 2 : ah - height)
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height }
}
