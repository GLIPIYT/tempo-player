import { describe, expect, it } from 'vitest'
import type { FlowListen } from './flowLearning'
import { flowRecovery } from './flowRecovery'

const now = 5_000_000
const play = (id: number, patch: Partial<FlowListen> = {}): FlowListen => {
  const key = 'soundcloud:' + id
  const at = now - (10 - id) * 10_000
  return { key, at, until: at + 5000, value: -.35, day: 1, revision: 1, manual: false, exposure: 'new',
    row: { key, title: 'Track ' + id, artist: 'Band ' + id, genre: 'rock', seconds: 180 }, ...patch }
}
const skips = [play(1), play(2), play(3)]
const level = (items: FlowListen[]) => flowRecovery(items, [], new Set(), now)(now)

describe('Short Flow recovery', () => {
  it('backs off after one success and releases after two, including a local Flow song', () => {
    const heard = play(4, { value: .3 })
    expect(level(skips.slice(0, 2))).toBe(0)
    expect(level([...skips].reverse())).toBe(2)
    expect(level([...skips, heard])).toBe(1)
    expect(level([...skips, heard, play(5, { exposure: undefined, inFlow: true, value: .2 })])).toBe(0)
    expect(flowRecovery(skips, [], new Set(), now)(now + 15 * 60_000)).toBe(0)
  })

  it('excludes duplicates, wheel skims, liked skips and unrelated listening', () => {
    for (const other of [play(2), play(3, { skim: true }), play(3, { value: 0 }), play(3, { exposure: undefined })]) {
      expect(level([play(1), play(2), other])).toBe(0)
    }
    expect(level([...skips, play(4, { exposure: undefined })])).toBe(0)
    expect(flowRecovery(skips, [], new Set([play(2).key]), now)(now)).toBe(0)
    expect(level(skips.map(item => ({ ...item, row: { ...item.row, group: 'same' } })))).toBe(0)
  })

  it('counts explicit Flow dislikes even before a playback event, without counting one action twice', () => {
    const dislike = { row: play(3).row, at: now - 100, value: -1, flow: true }
    expect(flowRecovery(skips.slice(0, 2), [dislike], new Set(), now)(now)).toBe(2)
    expect(flowRecovery(skips.slice(1), [dislike], new Set(), now)(now)).toBe(0)
    expect(flowRecovery(skips.slice(0, 2), [{ ...dislike, flow: false }], new Set(), now)(now)).toBe(0)
  })
})
