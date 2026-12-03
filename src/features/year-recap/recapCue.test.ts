import { describe, expect, it } from 'vitest'
import { findRecapCue } from './recapCue'

describe('year recap cue', () => {
  it('finds the start of the repeated section closest to the middle', () => {
    expect(findRecapCue(180, [
      { timeSec: 30, text: 'Там, где снег тает' },
      { timeSec: 34, text: 'Музыка всё играет' },
      { timeSec: 63, text: 'Другой куплет' },
      { timeSec: 89, text: 'Там, где снег тает!' },
      { timeSec: 93, text: 'Музыка всё играет.' },
    ])).toBe(89)
  })

  it('prefers a phrase after an explicit pause and falls back to midpoint', () => {
    expect(findRecapCue(120, [
      { timeSec: 49, text: 'Ещё одна строка' },
      { timeSec: 54, text: '', explicitPause: true },
      { timeSec: 56, text: 'Начало куплета' },
      { timeSec: 60, text: 'Дальше ещё слова' },
    ])).toBe(56)
    expect(findRecapCue(125)).toBe(62.5)
  })
})
