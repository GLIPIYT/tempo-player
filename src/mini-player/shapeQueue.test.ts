import { describe, expect, it, vi } from 'vitest'
import { createLatestShapeQueue } from './shapeQueue'

describe('mini-player window shape queue', () => {
  it('applies the newest requested shape after an in-flight geometry change', async () => {
    let finishFirst!: () => void
    let started!: () => void
    const firstStarted = new Promise<void>(resolve => { started = resolve })
    const apply = vi.fn((shape: string) => shape === 'hidden'
      ? new Promise<void>(resolve => { finishFirst = resolve; started() })
      : Promise.resolve())
    const request = createLatestShapeQueue(apply)

    const hidden = request('hidden')
    await firstStarted
    const pill = request('pill')
    finishFirst()
    await Promise.all([hidden, pill])

    expect(apply.mock.calls.map(([shape]) => shape)).toEqual(['hidden', 'pill'])
  })

  it('skips obsolete queued shapes', async () => {
    const apply = vi.fn(async (_shape: string) => {})
    const request = createLatestShapeQueue(apply)

    const first = request('first')
    const obsolete = request('obsolete')
    const latest = request('latest')
    await Promise.all([first, obsolete, latest])

    expect(apply.mock.calls.map(([shape]) => shape)).toEqual(['latest'])
  })

  it('continues after an in-flight positioning error', async () => {
    const apply = vi.fn(async (shape: string) => {
      if (shape === 'hidden') throw new Error('window unavailable')
    })
    const request = createLatestShapeQueue(apply)
    await expect(request('hidden')).rejects.toThrow('window unavailable')
    await request('pill')
    expect(apply.mock.calls.map(([shape]) => shape)).toEqual(['hidden', 'pill'])
  })
})
