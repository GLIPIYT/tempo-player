import { expect, it } from 'vitest'
import { waveLayers } from './releaseWaveShape'

const focus = { x: 160, y: 22, strength: 1 }

it.each([true, false])('bends only nearby crests without moving the rest of the wave (beta %s)', beta => {
  for (const layer of waveLayers(beta, true)) {
    const time = layer.duration * .31
    const idle = layer.at(time, { ...focus, strength: 0 }).split('Q')
    const active = layer.at(time, focus).split('Q')
    expect(active.slice(0, 25)).toEqual(idle.slice(0, 25))
    expect(active.slice(38, 43)).not.toEqual(idle.slice(38, 43))
    expect(active.slice(56, 80)).toEqual(idle.slice(56, 80))
    expect(layer.at(layer.duration, { ...focus, strength: 0 })).toBe(layer.start)
  }
})

it('keeps the outline still when motion is reduced', () => {
  for (const layer of waveLayers(true, false)) expect(layer.at(2, focus)).toBe(layer.start)
})
