import { describe, expect, it } from 'vitest'
import { DAY } from '../recommendations/listeningSignals'
import type { FlowListen } from './flowLearning'
import { buildSeedMemory } from './flowSeedMemory'

const now = 40 * DAY

function listen(id: string, seeds: string[], value: number, options: {
  at?: number; exposure?: FlowListen['exposure']; group?: string
} = {}): FlowListen {
  const key = 'soundcloud:' + id
  return {
    key, at: options.at ?? now, value, exposure: options.exposure ?? 'known',
    row: { key, title: id, artist: 'Artist ' + id, genre: null, seconds: 180,
      group: options.group, seedIds: seeds },
    revision: 1, manual: false, day: 1, until: options.at ?? now,
  }
}

describe('buildSeedMemory', () => {
  it('rewards successful distinct sibling recordings and ignores replays', () => {
    const sibling = listen('child', ['soundcloud:seed'], 1)
    const memory = buildSeedMemory([sibling, { ...sibling, at: now - DAY }, sibling], now)
    expect(memory(['soundcloud:seed'])).toBeGreaterThan(0)
    expect(memory(['soundcloud:seed'])).toBeCloseTo(buildSeedMemory([sibling], now)(['soundcloud:seed']))
    expect(memory(['soundcloud:child'])).toBe(0)
  })

  it('requires flow exposure and SoundCloud keys, while allowing legacy exposure', () => {
    const sibling = listen('child', ['soundcloud:seed'], 1)
    const absent = { ...sibling, exposure: undefined }
    const nonSoundCloud = { ...sibling, key: 'local:child', row: { ...sibling.row, key: 'local:child' } }
    expect(buildSeedMemory([absent, nonSoundCloud as FlowListen], now)(['soundcloud:seed'])).toBe(0)
    expect(buildSeedMemory([{ ...sibling, exposure: 'legacy' }], now)(['soundcloud:seed'])).toBeGreaterThan(0)
  })

  it('shares evidence across multiple sources and folds reposts into one recording group', () => {
    const one = listen('upload-a', ['soundcloud:seed-a', 'soundcloud:seed-b'], 1, { group: 'soundcloud:recording' })
    const repost = listen('upload-b', ['soundcloud:seed-a'], 1, { group: 'soundcloud:recording' })
    const memory = buildSeedMemory([one, repost], now)
    expect(memory(['soundcloud:seed-a'])).toBeCloseTo(memory(['soundcloud:seed-b']))
    expect(memory(['soundcloud:seed-a'])).toBeLessThan(buildSeedMemory([one], now)(['soundcloud:seed-a']) * 1.01)
  })

  it('decays over about a week and returns a bounded moderate adjustment', () => {
    const fresh = listen('fresh', ['soundcloud:seed'], 1)
    const weekOld = listen('old', ['soundcloud:seed'], 1, { at: now - 7 * DAY })
    const a = buildSeedMemory([fresh], now)(['soundcloud:seed'])
    const b = buildSeedMemory([weekOld], now)(['soundcloud:seed'])
    expect(b).toBeGreaterThan(0)
    expect(b).toBeLessThan(a * .45)
    const many = Array.from({ length: 40 }, (_, i) => listen('child' + i, ['soundcloud:seed'], 1))
    expect(buildSeedMemory(many, now)(['soundcloud:seed'])).toBeLessThanOrEqual(.28)
  })

  it('keeps an isolated skip weak and reduces manual skim penalties', () => {
    const deliberate = listen('skip', ['soundcloud:seed'], -1)
    const skimmed = listen('skim', ['soundcloud:seed'], -.25)
    const deliberateScore = buildSeedMemory([deliberate], now)(['soundcloud:seed'])
    const skimScore = buildSeedMemory([skimmed], now)(['soundcloud:seed'])
    expect(deliberateScore).toBeGreaterThan(-.08)
    expect(skimScore).toBeGreaterThan(deliberateScore)
    expect(skimScore).toBeLessThan(0)
  })

  it('ignores non SoundCloud seeds and duplicate query seeds', () => {
    const memory = buildSeedMemory([listen('child', ['soundcloud:seed'], 1)], now)
    expect(memory(['local:seed'])).toBe(0)
    expect(memory(['soundcloud:seed', 'soundcloud:seed'])).toBeCloseTo(memory(['soundcloud:seed']))
  })
})
