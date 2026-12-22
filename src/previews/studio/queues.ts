import type { Song } from '../collection/catalog'

export type Queue = { name: string; items: Song[]; index: number; time: number; playing: boolean; repeat: boolean }
export type Queues = { active: number; lists: Queue[] }

export function initialQueues(items: Song[]): Queues {
  return {
    active: 0,
    lists: [
      {
        name: 'Очередь',
        items: [...items],
        index: items.length ? 0 : -1,
        time: items.length ? Math.min(items[0].duration, 26) : 0,
        repeat: false,
        playing: items.length > 0,
      },
    ],
  }
}

export type QueueAction =
  | { type: 'add' }
  | { type: 'switch'; index: number }
  | { type: 'rename'; index: number; name: string }
  | { type: 'drop'; index: number }
  | { type: 'start'; items: Song[]; index: number }
  | { type: 'select'; index: number }
  | { type: 'toggle' }
  | { type: 'seek'; time: number }
  | { type: 'tick'; seconds: number }
  | { type: 'repeat' }
  | { type: 'next' }
  | { type: 'previous' }
  | { type: 'remove'; index: number }
  | { type: 'append'; song: Song; next?: boolean }
  | { type: 'clear' }
  | { type: 'shuffle'; seed: number }

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n))
const updateActive = (s: Queues, fn: (q: Queue) => Queue): Queues => ({
  ...s,
  lists: s.lists.map((q, i) => (i === s.active ? fn(q) : q)),
})

export function queueReducer(state: Queues, action: QueueAction): Queues {
  switch (action.type) {
    case 'add':
      return state.lists.length >= 2
        ? state
        : {
            active: 1,
            lists: [
              ...state.lists,
              { name: 'Очередь 2', items: [], index: -1, time: 0, playing: false, repeat: false },
            ],
          }
    case 'switch':
      return action.index < 0 || action.index >= state.lists.length ? state : { ...state, active: action.index }
    case 'rename':
      return {
        ...state,
        lists: state.lists.map((q, i) =>
          i === action.index ? { ...q, name: action.name.trim().slice(0, 28) || q.name } : q
        ),
      }
    case 'drop':
      return action.index !== 1 || state.lists.length < 2 ? state : { active: 0, lists: [state.lists[0]] }
    case 'start':
      return updateActive(state, (q) => ({
        ...q,
        items: [...action.items],
        index: action.items.length ? clamp(action.index, 0, action.items.length - 1) : -1,
        time: 0,
        playing: action.items.length > 0,
      }))
    case 'select':
      return updateActive(state, (q) => ({
        ...q,
        index: q.items.length ? clamp(action.index, 0, q.items.length - 1) : -1,
        time: 0,
        playing: q.items.length > 0,
      }))
    case 'repeat':
      return updateActive(state, (q) => ({ ...q, repeat: !q.repeat }))
    case 'toggle':
      return updateActive(state, (q) => ({
        ...q,
        time: q.index >= 0 && q.time >= q.items[q.index].duration ? 0 : q.time,
        playing: q.index >= 0 && !q.playing,
      }))
    case 'seek':
      return updateActive(state, (q) => ({
        ...q,
        time: q.index < 0 ? 0 : clamp(action.time, 0, q.items[q.index].duration),
      }))
    case 'tick':
      return updateActive(state, (q) => {
        if (!q.playing || q.index < 0) return q
        const time = q.time + Math.max(0, action.seconds)
        if (time < q.items[q.index].duration) return { ...q, time }
        if (q.repeat && q.items[q.index].duration > 0) return { ...q, time: time % q.items[q.index].duration }
        return q.index + 1 < q.items.length
          ? { ...q, index: q.index + 1, time: 0 }
          : { ...q, time: q.items[q.index].duration, playing: false }
      })
    case 'next':
    case 'previous':
      return updateActive(state, (q) => {
        const i = q.index + (action.type === 'next' ? 1 : -1)
        return i < 0 || i >= q.items.length ? q : { ...q, index: i, time: 0, playing: true }
      })
    case 'remove':
      return updateActive(state, (q) => {
        if (action.index < 0 || action.index >= q.items.length) return q
        const items = q.items.filter((_, i) => i !== action.index)
        const index = !items.length ? -1 : q.index > action.index ? q.index - 1 : Math.min(q.index, items.length - 1)
        return {
          ...q,
          items,
          index,
          time: q.index === action.index ? 0 : q.time,
          playing: items.length > 0 && q.playing,
        }
      })
    case 'append':
      return updateActive(state, (q) => {
        const items = [...q.items]
        const pos = action.next && q.index >= 0 ? q.index + 1 : items.length
        items.splice(pos, 0, action.song)
        return {
          ...q,
          items,
          index: q.index < 0 ? 0 : q.index >= pos ? q.index + 1 : q.index,
          playing: q.index < 0 ? true : q.playing,
        }
      })
    case 'clear':
      return updateActive(state, (q) => ({ ...q, items: [], index: -1, time: 0, playing: false }))
    case 'shuffle':
      return updateActive(state, (q) => {
        const items = [...q.items],
          start = q.index + 1
        let seed = action.seed >>> 0
        const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296
        for (let i = items.length - 1; i > start; i--) {
          const j = start + Math.floor(random() * (i - start + 1))
          ;[items[i], items[j]] = [items[j], items[i]]
        }
        return { ...q, items }
      })
  }
}
