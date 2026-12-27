import type { FlowVote } from './flowTaste'

export type FlowContentReason = 'speech' | 'kids' | 'long' | 'short'

// Use whitespace boundaries after normalization. JS \b misses Cyrillic words.
const words = (value: string) => value.toLowerCase().replace(/ё/g, 'е')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

function metadata(row: FlowVote) {
  return {
    title: words(row.title || ''),
    artist: words([row.artist, ...(row.aliases ?? [])].filter(Boolean).join(' ')),
    genre: words(row.genre || ''),
    tags: words((row.tags ?? []).join(' ')),
  }
}

const kids = /(?:^| )(?:children s(?: music| songs)?|childrens(?: music)?|kids (?:music|songs)|nursery rhymes?|детск(?:ая (?:музыка|песня)|ие песни)|песни для детей|колыбельная для детей|малышарики)(?: |$)/u
const spoken = /(?:^| )(?:podcasts?|подкаст(?:ы|а|ов)?|audio ?books?|аудиокниг(?:а|и|у|ой)?|лекци(?:я|и|ю|й)|lectures?|webinars?|вебинар(?:ы|а)?|радиоэфир(?:ы|а)?|radio shows?|talk shows?|interviews?|интервью)(?: |$)/u
const episode = /(?:^| )(?:эпизод|выпуск|episode|ep|глава|chapter)? *\d+(?: |$)/u
const talk = /(?:^| )(?:programming|программирование|technology|технологии|разработка|developer|news politics|business|storytelling|беседы|разговорный)(?: |$)/u
const collection = /(?:^| )(?:compilation|greatest hits|complete collection|full album|сборник(?:и|а)?|дискография|continuous mix|dj mix|megamix|музыкальный микс|live broadcast|прямой эфир)(?: |$)/u
const music = /(?:^| )(?:music|музыка|song|песня|album|альбом|rock|pop|jazz|classical|electronic|soundtrack|ambient|metal|techno|house|symphony|opera|саундтрек|рок|классика|джаз)(?: |$)/u

function childContent({ title, artist, genre, tags }: ReturnType<typeof metadata>) {
  return kids.test(genre) || kids.test(tags) || kids.test(title) || kids.test(artist)
}

const kidsVotes = new WeakMap<FlowVote, boolean>()
export function isKidsMusic(row: FlowVote) {
  let result = kidsVotes.get(row)
  if (result === undefined) {
    result = childContent(metadata(row))
    kidsVotes.set(row, result)
  }
  return result
}

export function flowContentReason(row: FlowVote, allowKids = false): FlowContentReason | undefined {
  const fields = metadata(row)
  const { title, artist, genre, tags } = fields
  const seconds = row.seconds ?? 0
  if (spoken.test(genre) || spoken.test(tags) || spoken.test(artist) || spoken.test(title)
    || (!genre && /^(?:разговор|беседа) (?:с|о|об|про) /u.test(title))
    || ((talk.test(genre) || talk.test(tags)) && (episode.test(title) || seconds > 600))) return 'speech'
  if (!allowKids && childContent(fields)) return 'kids'
  if (seconds > 0 && seconds < 20) return 'short'
  if (seconds > 3600 || (seconds > 1200 && !music.test(genre) && !music.test(tags))
    || collection.test(title) || (seconds >= 600 && collection.test(tags))) return 'long'
}
