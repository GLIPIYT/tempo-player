// Preserve the full frequency range. At the ends of the analyser there may
// be almost no energy, so widen the listening band towards the nearest
// audible neighbours and follow a little of the overall beat.
export function spectrumPower(frame: Float32Array) {
  let sum = 0
  for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i]
  return Math.sqrt(sum / Math.max(1, frame.length))
}

export function visualBand(frame: Float32Array, frequency: number, power: number) {
  const end = frame.length - 1
  if (end < 0) return 0
  const source = frequency * end
  const lo = Math.floor(source)
  const mix = source - lo
  const value = frame[lo] * (1 - mix) + frame[Math.min(end, lo + 1)] * mix
  const edge = Math.max(0, 1 - Math.min(frequency, 1 - frequency) * 5)
  const inward = frequency < 0.5 ? 1 : -1
  const near = frame[Math.max(0, Math.min(end, lo + inward * 3))]
  const wide = frame[Math.max(0, Math.min(end, lo + inward * 7))]
  const boosted = value * (0.83 + frequency * 0.54)
  return Math.min(1, Math.max(boosted, edge * (near * 0.36 + wide * 0.24 + power * 0.55)))
}
