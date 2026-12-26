import type { AppSettings } from '../../state/settings'
import { cleanUploadTitle, uploadCredit } from '../../soundcloud/uploadTitle'
import type { LanguageEvidence } from '../recommendations/types'
import type { FlowInput, FlowTaste, FlowVote } from './flowTaste'
import { flowPlaylists } from './flowPlaylists'

export type FlowLanguageMode = AppSettings['soundcloud']['flowLanguage']
type Clue = { code: string; confidence: number }
type EvidenceReader = (key: string) => LanguageEvidence | undefined
type Sets = ReadonlyMap<string, { tracks: readonly { id: string }[] }>
const englishWords = new Set(('a an the this that my me i we our your you it its he she her him they us them for of on to ' +
  'at and with from or by out up in is am are was were do did not just more never can will be dont im cant ' +
  'how why what when where who all one first last youre about again still time every love like night day ' +
  'heart alone life way without only away song place dream dreams happy sad back take hold want stay ' +
  'heat wave street eyes rain fall feel rock forever home summer too little dark now good bad new').split(' '))

// Ignore account names and production labels. A Latin artist handle does
// not tell us the language of a song, and a single word is often a name.
const metadata = new WeakMap<FlowVote, Clue | null>()
function fromTitle(row: FlowVote): Clue | null {
  for (const tag of row.tags ?? []) {
    const name = tag.toLowerCase().trim().replace(/^(?:#|(?:language|lang|язык)\s*[:=]\s*)/u, '')
    if (/^(?:eng|english|английский|англ)(?: vocals?| lyrics?)?$/u.test(name)) return { code: 'eng', confidence: .9 }
    if (/^(?:rus|russian|русский|рус)(?: vocals?| lyrics?)?$/u.test(name)) return { code: 'rus', confidence: .9 }
  }
  const raw = cleanUploadTitle(row.title)
  const title = (uploadCredit(raw, row.artist, true)?.title ?? raw).toLowerCase()
  if (/(?:^|[^\p{L}])(?:instrumental|инструментал|минусовка|karaoke)(?:$|[^\p{L}])/u.test(title)) return null
  const text = title.replace(/\b(?:feat|ft|prod|remix by|mashup by)\b.*$/u, '')
    .replace(/\b(?:slowed|speed\s*up|sped\s*up|reverb|remix|nightcore|edit|version|cover|live|mashup|extended|original mix|deluxe|bass boosted)\b/gu, '')
    .replace(/['’]/gu, '')
  const letters = text.match(/\p{L}/gu)?.length ?? 0
  if (letters < 3) return null
  if ((text.match(/\p{Script=Cyrillic}/gu)?.length ?? 0) / letters >= .62) {
    if (/[іїєґ]/u.test(text)) return { code: 'ukr', confidence: .72 }
    if (/ў/u.test(text)) return { code: 'bel', confidence: .72 }
    return { code: 'rus', confidence: .68 }
  }
  const words = text.match(/[a-z]+/gu) ?? []
  if (words.join('').length < letters * .88 || words.length < 2) return null
  const known = words.filter(word => englishWords.has(word)).length
  return known >= 2 || (known && words.length >= 3) ? { code: 'eng', confidence: .72 }
    : known ? { code: 'eng', confidence: .52 } : null
}

export function flowLanguageClue(row: FlowVote, evidence?: LanguageEvidence, curated?: string): Clue | null {
  if (evidence?.evidence?.instrumental) return null
  if (evidence && !evidence.evidence?.translated && evidence.confidence >= .2) {
    const [top, next] = Object.entries(evidence.distribution ?? {}).sort((a, b) => b[1] - a[1])
    if (top && top[1] >= .45 && top[1] - (next?.[1] ?? 0) >= .2) {
      return { code: top[0], confidence: Math.min(1, .6 + evidence.confidence) }
    }
    if (next && next[1] >= .25) return null
  }
  if (curated) return { code: curated, confidence: .95 }
  if (!metadata.has(row)) metadata.set(row, fromTitle(row))
  return metadata.get(row) ?? null
}

export function buildFlowLanguage(mode: FlowLanguageMode, taste: FlowTaste, locale: string | null,
  read?: EvidenceReader, sets?: Sets) {
  const curated = new Map<string, string>()
  let ratings = new WeakMap<FlowInput, number>()
  function addSets(pages?: Sets) {
    if (!pages || mode === 'all') return
    ratings = new WeakMap()
    for (const [id, page] of pages) {
      const code = flowPlaylists[id]?.language
      if (!code) continue
      for (const track of page.tracks) curated.set('soundcloud:' + track.id, code === 'ru' ? 'rus' : 'eng')
    }
  }
  addSets(sets)
  const identify = (row: FlowVote) => flowLanguageClue(row, read?.(row.key), curated.get(row.key))
  const scores = new Map<string, { positive: number; negative: number }>()
  const seen = new Set<string>()
  if (mode === 'auto') for (const { row, value } of taste.languageVotes) {
    // Explicit reactions arrive first. Neither double-clicks nor replays
    // should make one recording decide the whole language mix.
    const key = row.group || row.key
    if (seen.has(key)) continue
    seen.add(key)
    const clue = identify(row)
    if (!clue) continue
    const entry = scores.get(clue.code) ?? { positive: 0, negative: 0 }
    if (value > 0) entry.positive += value * clue.confidence
    else entry.negative += -value * clue.confidence * (value < -1 ? 1 : .65)
    scores.set(clue.code, entry)
  }
  const total = [...scores.values()].reduce((sum, item) => sum + item.positive, 0)
  const best = [...scores.entries()].sort((a, b) =>
    (b[1].positive - b[1].negative * .3) - (a[1].positive - a[1].negative * .3))[0]
  const primary = mode === 'all' ? null : mode !== 'auto' ? mode
    : best && best[1].positive >= 1.5 ? best[0] : locale
  const avoided = new Set<string>()
  for (const [code, { positive, negative }] of scores) {
    if (code === primary && positive >= 1.5 && positive >= total * .4) continue
    if (negative >= 2 && negative > 1.25 * positive + 1
      || (primary !== code && total >= 7 && positive / total < .12 && negative >= 1)) avoided.add(code)
  }
  function rejects(code: string) {
    return mode === 'auto' ? avoided.has(code) : mode !== 'all' && code !== mode
  }
  function preference(code: string) {
    if (mode === 'all') return 0
    if (rejects(code)) return -2
    if (primary === code) return mode === 'auto' ? (total < 2 ? .18 : .58) : 1.2
    const weight = scores.get(code)
    if (!weight) return 0
    return Math.max(-.8, Math.min(.25, (weight.positive - weight.negative) / (3 + weight.positive + weight.negative)))
  }
  function score(track: FlowInput) {
    if (mode === 'all') return 0
    const cached = ratings.get(track)
    if (cached != null) return cached
    const row = taste.rowFor(track)
    const clue = identify(row)
    let value = clue ? preference(clue.code) * clue.confidence : 0
    if (mode === 'auto' && taste.liked.has(row.key)) value = Math.max(0, value)
    ratings.set(track, value)
    return value
  }
  const skip = (track: FlowInput) => score(track) <= -1
  const signature = [mode, ...[...avoided].sort()].join('/')
  return { mode, score, skip, signature, preference, addSets }
}

export type FlowLanguage = ReturnType<typeof buildFlowLanguage>
