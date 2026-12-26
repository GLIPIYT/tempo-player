import { describe, expect, it } from 'vitest'
import type { Track } from '../../types/models'
import type { LanguageEvidence } from '../recommendations/types'
import { buildFlowLanguage, flowLanguageClue } from './flowLanguage'
import { flowBase } from './flowRanking'
import { buildFlowTaste, flowVote } from './flowTaste'

const song = (id: number, title: string) => ({
  id, title, source: 'local', artistName: 'NIGHT FALL', durationSec: 180, fileSize: 1,
  playCount: 0, skipCount: 0, genre: null,
}) as Track
const russian = song(1, 'Номер на стекле (slowed + reverb)')
const english = song(2, 'The Rain')
const evidence = (distribution: Record<string, number>, instrumental = false): LanguageEvidence => ({
  distribution, textHash: 'a', confidence: .9, unknownShare: 0,
  evidence: { algorithm: 'franc-min-6.2.0-blocks-v1', blocks: 3, source: 'local', instrumental },
})

describe('My Flow language preference', () => {
  it('uses the original lyrics ahead of titles and playlists, without assuming the artist language', () => {
    expect(flowLanguageClue(flowVote(russian))?.code).toBe('rus')
    expect(flowLanguageClue(flowVote(english), evidence({ rus: 1 }), 'eng')?.code).toBe('rus')
    expect(flowLanguageClue(flowVote(english), evidence({}, true), 'eng')).toBeNull()
    expect(flowLanguageClue(flowVote(english), evidence({ eng: .51, rus: .49 }))).toBeNull()
    expect(flowLanguageClue(flowVote(song(7, 'XLVII')))).toBeNull()
  })

  it('learns from distinct dislikes, preserves an explicitly liked exception and does not count a repeat twice', () => {
    const votes = ['My Home', 'Alone Again', 'You and Me'].map((title, i) => flowVote(song(10 + i, title)))
    const liked = song(9, 'Stay with Me')
    const taste = buildFlowTaste([flowVote(liked)], votes)
    const auto = buildFlowLanguage('auto', taste, 'rus')
    expect(auto.skip(english)).toBe(true)
    expect(auto.skip(liked)).toBe(false)
    expect(auto.skip(russian)).toBe(false)
    expect(buildFlowLanguage('all', taste, 'rus').score(english)).toBe(0)
    const repeated = buildFlowTaste([], [votes[0], votes[0], votes[0]])
    expect(buildFlowLanguage('auto', repeated, 'rus').skip(english)).toBe(false)
  })

  it('applies new starter labels and filters local picks without stranding a tiny offline library', () => {
    const taste = buildFlowTaste([], [])
    const filter = buildFlowLanguage('rus', taste, null)
    const unknown = { ...song(7, 'XLVII'), source: 'soundcloud', externalId: '44' } as Track
    expect(filter.skip(unknown)).toBe(false)
    filter.addSets(new Map([['2346407010', { tracks: [{ id: '44' }] }]]))
    expect(filter.skip(unknown)).toBe(true)
    const pick = (songs: Track[]) => flowBase([], songs, new Set(), taste, 'abc', [], undefined, [], filter)
    expect(pick([russian, english])).toEqual([russian])
    expect(pick([english])).toEqual([english])
  })
})
