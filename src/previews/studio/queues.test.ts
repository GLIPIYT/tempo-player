import { describe, expect, it } from 'vitest'
import { initialQueues, queueReducer, type Queue, type Queues } from './queues'
import type { Song } from '../collection/catalog'

const song = (id: number, duration = 100): Song => ({
  id,
  title: `${id}`,
  artist: 'a',
  album: '',
  image: '',
  source: '',
  plays: 0,
  duration,
  added: 0,
})
const run = (s: Queues, a: Parameters<typeof queueReducer>[1]) => queueReducer(s, a)

describe('queueReducer', () => {
  it('initializes one playing queue at 26 seconds', () => {
    expect(initialQueues([song(1)])).toMatchObject({ active: 0, lists: [{ index: 0, time: 26, playing: true }] })
    expect(initialQueues([]).lists[0]).toMatchObject({ index: -1, time: 0, playing: false })
  })
  it('adds, switches, preserves position, and drops the second queue', () => {
    let s = run(initialQueues([song(1)]), { type: 'add' })
    expect(s).toMatchObject({ active: 1, lists: [{ name: 'Очередь' }, { name: 'Очередь 2', index: -1 }] })
    s = run(s, { type: 'append', song: song(2) })
    s = run(s, { type: 'switch', index: 0 })
    expect(s.lists[1]).toMatchObject({ index: 0, playing: true })
    s = run(s, { type: 'tick', seconds: 4 })
    expect(s.lists[0].time).toBe(30)
    expect(s.lists[1].time).toBe(0)
    s = run(s, { type: 'drop', index: 1 })
    expect(s.lists).toHaveLength(1)
  })
  it('selects, seeks, advances, repeats and stops at the end', () => {
    let s = initialQueues([song(1), song(2)])
    s = run(s, { type: 'seek', time: 98 })
    s = run(s, { type: 'tick', seconds: 5 })
    expect(s.lists[0]).toMatchObject({ index: 1, time: 0, playing: true })
    s = run(s, { type: 'repeat' })
    s = run(s, { type: 'tick', seconds: 105 })
    s = run(s, { type: 'repeat' })
    expect(s.lists[0].time).toBe(5)
    s = run(s, { type: 'tick', seconds: 200 })
    expect(s.lists[0]).toMatchObject({ time: 100, playing: false })
  })
  it('keeps current track and position while seeded shuffle changes only future songs', () => {
    const s = run(
      {
        active: 0,
        lists: [
          { name: 'q', items: [1, 2, 3, 4, 5].map((x) => song(x)), index: 1, time: 12, playing: true, repeat: false },
        ] as Queue[],
      },
      { type: 'shuffle', seed: 7 }
    )
    expect(s.lists[0]).toMatchObject({ index: 1, time: 12, playing: true })
    expect(s.lists[0].items.slice(0, 2).map((x) => x.id)).toEqual([1, 2])
  })
  it('supports start, append next, remove, clear and rename', () => {
    let s = initialQueues([song(1)])
    s = run(s, { type: 'start', items: [song(2), song(3)], index: 0 })
    expect(s.lists[0].index).toBe(0)
    s = run(s, { type: 'append', song: song(4), next: true })
    expect(s.lists[0].items.map((x) => x.id)).toEqual([2, 4, 3])
    s = run(s, { type: 'remove', index: 1 })
    expect(s.lists[0].index).toBe(0)
    s = run(s, { type: 'rename', index: 0, name: 'Mix' })
    s = run(s, { type: 'clear' })
    expect(s.lists[0]).toMatchObject({ name: 'Mix', index: -1, playing: false })
  })

  it('keeps elapsed time, play state, names and repeat independent and limits the session to two queues', () => {
    let s = initialQueues([song(1), song(2)])
    s = run(s, { type: 'select', index: 1 })
    s = run(s, { type: 'seek', time: 77.5 })
    s = run(s, { type: 'rename', name: ' Ночь ', index: 0 })
    s = run(s, { type: 'repeat' })
    s = run(s, { type: 'add' })
    expect(run(s, { type: 'add' })).toBe(s)
    expect(s.lists[1]).toMatchObject({ items: [], index: -1, playing: false, repeat: false })
    s = run(s, { type: 'start', items: [song(3), song(4)], index: 0 })
    s = run(s, { type: 'seek', time: 12 })
    s = run(s, { type: 'toggle' })
    s = run(s, { type: 'switch', index: 0 })
    expect(s.lists[0]).toMatchObject({ name: 'Ночь', playing: true, repeat: true, time: 77.5, index: 1 })
    s = run(s, { type: 'tick', seconds: 1 })
    s = run(s, { type: 'remove', index: 0 })
    expect(s.lists[0]).toMatchObject({ index: 0, time: 78.5, items: [{ id: 2 }] })
    s = run(s, { type: 'switch', index: 1 })
    expect(s.lists[1]).toMatchObject({ playing: false, time: 12, repeat: false, items: [{ id: 3 }, { id: 4 }] })
    expect(run(s, { type: 'drop', index: 0 })).toBe(s)
    s = run(s, { type: 'drop', index: 1 })
    expect(s.active).toBe(0)
    expect(run(s, { type: 'rename', name: '  ', index: 0 }).lists[0].name).toBe('Ночь')
  })
})
