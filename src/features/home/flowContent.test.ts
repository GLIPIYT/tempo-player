import { describe, expect, it } from 'vitest'
import { flowContentReason, isKidsMusic } from './flowContent'
import type { FlowVote } from './flowTaste'

const row = (overrides: Partial<FlowVote>): FlowVote => ({
  key: 'test:1', title: 'Ordinary Song', artist: 'Example Artist', genre: 'Pop', seconds: 180, ...overrides,
})

describe('flow content classification', () => {
  it('filters explicit kids music and honors the user interest override', () => {
    const malyshariki = row({ title: 'Малышарики — Песенка', artist: 'Малышарики', genre: "Children's Music", seconds: 57 })
    expect(isKidsMusic(malyshariki)).toBe(true)
    expect(flowContentReason(malyshariki)).toBe('kids')
    expect(flowContentReason(malyshariki, true)).toBeUndefined()
    expect(flowContentReason({ ...malyshariki, genre: null })).toBe('kids')
    expect(flowContentReason(row({ tags: ['Детские песни'] }))).toBe('kids')
    expect(flowContentReason(row({ title: 'Baby', genre: null }))).toBeUndefined()
    expect(flowContentReason(row({ title: 'The Kids', genre: null }))).toBeUndefined()
  })

  it('identifies Podlodka episodes with sparse and absent genre metadata', () => {
    const episode = row({ title: 'Podlodka #3 - IoC, DI и DIP', artist: 'Podlodka Podcast',
      genre: null, tags: ['programming', 'ios', 'android'], seconds: 7214 })
    expect(flowContentReason(episode)).toBe('speech')
    expect(flowContentReason({ ...episode, seconds: 14 })).toBe('speech')
    expect(flowContentReason({ ...episode, tags: undefined })).toBe('speech')
    expect(flowContentReason({ ...episode, artist: 'Podlodka', tags: ['programming', 'ios'] })).toBe('speech')
  })

  it('uses explicit speech labels across title, genre and tags', () => {
    expect(flowContentReason(row({ title: 'Chapter 1', genre: 'Audiobook' }))).toBe('speech')
    expect(flowContentReason(row({ title: 'Аудиокнига. Глава 3' }))).toBe('speech')
    expect(flowContentReason(row({ title: 'Текст', artist: 'Подкаст о музыке' }))).toBe('speech')
    expect(flowContentReason(row({ title: 'Intro to code', genre: null, tags: ['lecture'] }))).toBe('speech')
    expect(flowContentReason(row({ title: 'Разговор о музыке', genre: null }))).toBe('speech')
  })

  it('rejects collections and very long unmarked items while allowing long music recordings', () => {
    expect(flowContentReason(row({ title: 'Best of the band — compilation', seconds: 300 }))).toBe('long')
    expect(flowContentReason(row({ title: 'DJ Mix 2025', seconds: 500 }))).toBe('long')
    expect(flowContentReason(row({ title: 'Untitled', genre: null, seconds: 1300 }))).toBe('long')
    expect(flowContentReason(row({ title: 'Symphony No. 1', genre: 'Classical', seconds: 2700 }))).toBeUndefined()
    expect(flowContentReason(row({ title: 'Song (Remix)', seconds: 240 }))).toBeUndefined()
  })

  it('filters only positive durations below twenty seconds and ignores missing or invalid durations', () => {
    expect(flowContentReason(row({ seconds: 19 }))).toBe('short')
    expect(flowContentReason(row({ seconds: 20 }))).toBeUndefined()
    expect(flowContentReason(row({ seconds: null }))).toBeUndefined()
    expect(flowContentReason(row({ seconds: Number.NaN }))).toBeUndefined()
  })
})
