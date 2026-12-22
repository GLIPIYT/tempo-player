import { expect, it } from 'vitest'
import { spectrumPower, visualBand } from './visualBands'

it('supports weak outer bands without drawing a false signal in silence', () => {
  const frame = new Float32Array(64)
  for (const f of [0, 0.5, 1]) expect(visualBand(frame, f, spectrumPower(frame))).toBe(0)
  frame.fill(0.75, 9, 48)
  const power = spectrumPower(frame)
  expect(visualBand(frame, 0, power)).toBeGreaterThan(0.1)
  expect(visualBand(frame, 1, power)).toBeGreaterThan(0.1)
  expect(visualBand(frame, 0.5, power)).toBeGreaterThan(visualBand(frame, 1, power))
  frame.fill(1)
  for (let i = 0; i <= 132; i++) expect(visualBand(frame, i / 132, 1)).toBeLessThanOrEqual(1)
})
