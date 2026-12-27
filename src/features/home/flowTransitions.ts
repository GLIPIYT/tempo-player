import type { UnifiedTrack } from '../../types/models'
import { flowVote, voteTraits, type FlowVote } from './flowTaste'

// All four measurements come from the same two cached Sonara windows.
export type FlowAudioRead = (key: string) => {
  energy: number; valence: number; tempo: number; danceability: number
} | undefined

type Hint = { family?: string; energy?: number; tone?: number }
export type FlowMood = Hint & { tempo?: number; dance?: number; measured?: boolean }

// Broad styles are weak cues. A specific mood tag or a curated set can
// override the energy of the style without changing its instrumentation.
const hints = new Map<string, Hint>()
function cue(words: string, energy?: number, tone?: number, family?: string) {
  const hint = { family, energy, tone }
  for (const word of words.split(' ')) hints.set(word, hint)
}
cue('indie indierock alternative инди индипоп индирок', .48, undefined, 'guitar')
cue('rock alternativerock русскийрок рок grunge', .67, undefined, 'guitar')
cue('punk punkrock poppunk metal metalcore hardrock панк панкрок метал', .9, undefined, 'guitar')
cue('postpunk russianpostpunk doomer russiandoomer постпанк shoegaze emorock', .44, .23, 'guitar')
cue('hiphop hiphoprap rap рэп реп trap', .59, undefined, 'beats')
cue('emorap emotrap sadrap', .41, .18, 'beats')
cue('phonk фонк drill', .83, undefined, 'beats')
cue('lofi hiphoplofi lofihiphop chillhop downtempo', .23, undefined, 'beats')
cue('pop synthpop поп попмузыка', .57, undefined, 'pop')
cue('dreampop indiepop', .42, undefined, 'pop')
cue('electronic electronica электроника', undefined, undefined, 'electronic')
cue('deephouse dubtechno melodictechno', .51, undefined, 'electronic')
cue('techno house dance edm trance клубная хаус техно', .76, undefined, 'electronic')
cue('rave dnb drumandbass drumbass hardstyle breakcore hardcore', .94, undefined, 'electronic')
cue('ambient эмбиент piano acoustic акустика', .21, undefined, 'acoustic')
cue('chill calm mellow relaxing chillout спокойная чилл расслабляющая', .2)
cue('sad melancholy melancholic sadcore грусть грустная грустное печаль меланхолия', .35, .1)
cue('happy upbeat cheerful веселая радость позитив', .67, .9)
cue('party danceparty вечеринка', .86, .8)
cue('energy energetic aggressive workout драйв энергичная агрессивная', .93)

const clamp = (n: number) => Math.min(1, Math.max(0, n))
function tempoBand(bpm?: number) {
  if (!bpm || bpm < 45 || bpm > 230) return
  const folded = bpm < 60 ? bpm * 2 : bpm > 180 ? bpm / 2 : bpm
  return Math.log(folded / 60) / Math.log(3)
}

export function trackMood(row: FlowVote, read?: FlowAudioRead, channels?: readonly string[]): FlowMood {
  const { genres, tags, versions } = voteTraits(row)
  let family: string | undefined
  let energySum = 0, energyWeight = 0, toneSum = 0, toneWeight = 0
  const seen = new Set<Hint>()
  for (const word of [...genres, ...tags, ...(channels ?? [])]) {
    const hint = hints.get(word)
    if (!hint || seen.has(hint)) continue
    seen.add(hint)
    family ??= hint.family
    const weight = hint.family ? 1 : 4
    if (hint.energy != null) { energySum += hint.energy * weight; energyWeight += weight }
    if (hint.tone != null) { toneSum += hint.tone * weight; toneWeight += weight }
  }
  const audio = read?.(row.key)
  if (audio) {
    // The central part of Sonara's range is much narrower than tag estimates.
    // Keep an explicit mood label relevant even for a loud, sad song.
    energySum += clamp(.5 + (audio.energy - .53) * 2) * 7
    energyWeight += 7
    toneSum += clamp(.5 + (audio.valence - .5) * 2) * 4
    toneWeight += 4
  }
  const fast = versions.includes('fast'), slow = versions.includes('slow')
  const shift = audio || fast === slow ? 0 : fast ? .13 : -.13
  return {
    family, measured: !!audio, tempo: audio?.tempo ?? tempoBand(row.bpm), dance: audio?.danceability,
    energy: energyWeight ? clamp(energySum / energyWeight + shift) : shift ? .5 + shift : undefined,
    tone: toneWeight ? toneSum / toneWeight : undefined,
  }
}

function proximity(a?: number, b?: number) {
  if (a == null || b == null) return 0
  // A small change is as good as an exact match. Large jumps cost more
  // than the reward for staying still. Unknown attributes stay neutral.
  return Math.max(-1.6, Math.min(.65, 1.15 - Math.abs(a - b) * 4.5))
}

function fit(a: FlowMood, b?: FlowMood) {
  if (!b) return 0
  const style = !a.family || !b.family ? 0 : a.family === b.family ? .22 : -.1
  return style + .7 * proximity(a.energy, b.energy) + .5 * proximity(a.tone, b.tone)
    + .24 * proximity(a.tempo, b.tempo) + .16 * proximity(a.dance, b.dance)
}

// This trail belongs to a single selection pass. Never train preferences on
// tracks that were only queued, or carry unrelated playback into a new flow.
export class FlowTransitions {
  private last?: FlowMood
  private prior?: FlowMood
  private run = 0

  constructor(previous: readonly UnifiedTrack[], private readonly read?: FlowAudioRead,
    private readonly moods?: ReadonlyMap<string, readonly string[]>) {
    for (const entry of previous.slice(-3)) {
      if (entry.homeMixKey !== 'mix' || !entry.title || !Array.isArray(entry.artists)) {
        this.last = this.prior = undefined
        this.run = 0
        continue
      }
      this.add(this.describe(flowVote(entry)))
    }
  }

  describe(row: FlowVote) {
    return trackMood(row, this.read, this.moods?.get(row.key))
  }

  add(mood: FlowMood) {
    this.run = mood.family && mood.family === this.last?.family ? this.run + 1 : 1
    this.prior = this.last
    this.last = mood
  }

  score(mood: FlowMood, next?: FlowMood) {
    let score = fit(mood, this.last)
    if (this.prior) score = score * .74 + fit(mood, this.prior) * .26
    // For an insertion, prefer a bridge to the next fixed library track.
    if (next) score = this.last ? score * .62 + fit(mood, next) * .38 : fit(mood, next)
    if (score > 0 && this.run >= 3 && mood.family === this.last?.family) score *= .25
    return Math.max(-1.45, Math.min(.8, score))
  }
}

// Compare the winning slot with and without continuity, holding all other
// choices fixed. A change of artist / discovery tier resets both winners.
export class FlowSlot<T> {
  tier = -1
  best?: T
  private baseline?: T
  private top = -Infinity
  private raw = -Infinity
  private withoutMemory?: T
  private noMemoryScore = -Infinity
  private considered = false

  consider(item: T, tier: number, score: number, adjustment: number, memory = 0) {
    if (tier < this.tier) return
    if (tier > this.tier) {
      this.tier = tier
      this.top = this.raw = this.noMemoryScore = -Infinity
      this.considered = false
    }
    if (adjustment !== 0) this.considered = true
    if (score + adjustment > this.noMemoryScore) {
      this.noMemoryScore = score + adjustment
      this.withoutMemory = item
    }
    if (score + memory > this.raw) { this.raw = score + memory; this.baseline = item }
    if (score + memory + adjustment > this.top) { this.top = score + memory + adjustment; this.best = item }
  }

  memoryChanged() { return this.best !== this.withoutMemory }

  impact(mood: FlowMood) {
    return { transition: this.considered, redirected: this.best !== this.baseline,
      measured: this.considered && !!mood.measured }
  }
}
