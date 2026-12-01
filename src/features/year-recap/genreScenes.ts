export type RecapLanguage = 'ru' | 'en'

export interface RecapGenre {
  genre: string
  listenedSec: number
  plays: number
  uniqueTracks: number
  sharePct: number
}

type Scene = {
  id: string
  aliases: string[]
  palette: readonly [paper: string, ink: string, accent: string]
  line: readonly [ru: string, en: string]
  art: 'prints' | 'haze' | 'flyer' | 'signal' | 'spotlight' | 'sleeve' | 'paper'
}

const scenes: Scene[] = [
  {
    id: 'indie',
    aliases: ['indie rock', 'indie', 'indie pop', 'инди', 'инди рок', 'инди поп'],
    palette: ['#dccda8', '#282c22', '#4b5c35'], art: 'prints',
    line: ['Три гитарных аккорда, одна мятая футболка и целый год на повторе.', 'Three guitar chords, one crumpled shirt, and a year on repeat.'],
  },
  {
    id: 'shoegaze',
    aliases: ['shoegaze', 'dream pop', 'dream rock', 'slowcore', 'шугейз', 'дрим поп'],
    palette: ['#d3c7e5', '#282337', '#775b98'], art: 'haze',
    line: ['Вокал где-то в тумане. Гитары передают привет из соседней комнаты.', 'The vocals are somewhere in the fog. The guitars send their regards.'],
  },
  {
    id: 'alternative',
    aliases: ['rock', 'alternative rock', 'alternative', 'alt rock', 'grunge', 'punk', 'punk rock', 'pop punk', 'пост панк', 'post punk', 'рок', 'альтернативный рок'],
    palette: ['#e1ac55', '#251e19', '#8e3927'], art: 'prints',
    line: ['Кажется, гитару в этом году чаще просили сделать погромче.', 'The guitars seem to have spent this year asking for more volume.'],
  },
  {
    id: 'metal',
    aliases: ['metal', 'heavy metal', 'metalcore', 'death metal', 'black metal', 'nu metal', 'hardcore punk', 'метал', 'металл', 'металкор'],
    palette: ['#1a1b21', '#f4eee8', '#f1a74f'], art: 'flyer',
    line: ['Если день был тяжёлым, у барабанов всё равно получалось тяжелее.', 'However heavy the day got, the drums could always go heavier.'],
  },
  {
    id: 'trap',
    aliases: ['trap', 'plugg', 'pluggnb', 'rage', 'drill', 'jerk', 'трэп', 'трап', 'дрилл'],
    palette: ['#21291d', '#eff0cc', '#cfe77b'], art: 'flyer',
    line: ['Хэты дробят секунды, 808-й ведёт счёт. Так и прошёл год.', 'Hi-hats split the seconds. The 808 keeps count. There goes the year.'],
  },
  {
    id: 'rap',
    aliases: ['hip hop', 'hip hop & rap', 'hip hop/rap', 'hiphop', 'rap', 'underground rap', 'cloud rap', 'хип хоп', 'рэп', 'реп'],
    palette: ['#d0dbad', '#20281f', '#4d633d'], art: 'flyer',
    line: ['У календаря было двенадцать месяцев. У этих битов — шестнадцать тактов.', 'The calendar had twelve months. These beats had sixteen bars.'],
  },
  {
    id: 'sad',
    aliases: ['sad rap', 'emo rap', 'sad trap', 'эмо рэп', 'грустный рэп'],
    palette: ['#312839', '#f5e6f4', '#d2aeca'], art: 'haze',
    line: ['Для сообщений, которые остались в черновиках, нашёлся саундтрек.', 'A soundtrack for all the messages that stayed in drafts.'],
  },
  {
    id: 'phonk',
    aliases: ['phonk', 'drift phonk', 'brazilian phonk', 'funk phonk', 'фонк', 'дрифт фонк'],
    palette: ['#251820', '#ffe8d9', '#ff884c'], art: 'signal',
    line: ['Обычная прогулка? Теперь это ночная гонка под ковбелл.', 'A normal walk? It’s a night race with cowbells now.'],
  },
  {
    id: 'dance',
    aliases: ['electronic', 'electronica', 'edm', 'dance', 'dance & edm', 'house', 'tech house', 'techno', 'uk garage', 'ukg', 'trance', 'dubstep', 'электроника', 'хаус', 'техно', 'дабстеп'],
    palette: ['#252147', '#f3eefe', '#c3fa94'], art: 'signal',
    line: ['Здесь даже тихий вечер мог закончиться дропом.', 'Even a quiet evening could end in a drop.'],
  },
  {
    id: 'breaks',
    aliases: ['drum and bass', 'drum & bass', 'drum n bass', 'drum bass', 'dnb', 'jungle', 'breakcore', 'breakbeat', 'liquid dnb', 'драм энд бейс', 'драм н бейс'],
    palette: ['#203738', '#f9f4d8', '#ffa954'], art: 'signal',
    line: ['По календарю прошёл один год. По темпу, кажется, чуть больше.', 'One year on the calendar. At this tempo, it felt like more.'],
  },
  {
    id: 'pop',
    aliases: ['pop', 'hyperpop', 'synthpop', 'dance pop', 'k pop', 'j pop', 'disco', 'поп', 'гиперпоп'],
    palette: ['#f5c2d7', '#3b263c', '#9d3871'], art: 'spotlight',
    line: ['У припева опять получилось поселиться в голове без спроса.', 'The chorus moved into your head without asking again.'],
  },
  {
    id: 'hardcore',
    aliases: ['happy hardcore', 'happy hardstyle', 'euphoric hardstyle', 'eurodance', 'хэппи хардкор'],
    palette: ['#f2cdbd', '#302343', '#875bb0'], art: 'spotlight',
    line: ['Даже декабрь тут звучит так, будто кто-то включил каникулы.', 'Even December sounds like somebody switched the holidays on.'],
  },
  {
    id: 'soul',
    aliases: ['r&b', 'rnb', 'r&b & soul', 'r&b/soul', 'soul', 'neo soul', 'jazz', 'blues', 'джаз', 'соул', 'блюз'],
    palette: ['#432c30', '#fff1db', '#efbe8c'], art: 'sleeve',
    line: ['Для звука, под который даже свет хочется сделать потише.', 'The kind of sound that makes you want to dim the lights.'],
  },
  {
    id: 'ambient',
    aliases: ['ambient', 'lo fi', 'lofi', 'lo fi hip hop', 'chillhop', 'chillout', 'instrumental', 'эмбиент', 'лоу фай'],
    palette: ['#dce4e1', '#263c3a', '#447671'], art: 'haze',
    line: ['Пока вокруг всё спешило, в этих треках можно было выдохнуть.', 'While everything else was rushing, these tracks left room to breathe.'],
  },
  {
    id: 'latin',
    aliases: ['latin', 'latin music', 'reggaeton', 'dembow', 'brazilian funk', 'funk carioca', 'латино', 'реггетон'],
    palette: ['#e9b46b', '#3c222d', '#942a45'], art: 'spotlight',
    line: ['Календарь менял сезоны, а ритм держал своё лето.', 'The calendar changed seasons. The rhythm kept its own summer.'],
  },
  {
    id: 'acoustic',
    aliases: ['folk', 'acoustic', 'singer songwriter', 'country', 'classical', 'folk & singer songwriter', 'фолк', 'акустика', 'классика'],
    palette: ['#e7d6ba', '#3d302a', '#805d46'], art: 'sleeve',
    line: ['Иногда целому оркестру достаточно одной комнаты.', 'Sometimes a whole orchestra only needs one room.'],
  },
]

export const openScene: Scene = {
  id: 'open', aliases: [], palette: ['#dbd3e6', '#292235', '#684d87'], art: 'paper',
  line: ['Собрали то, к чему музыка возвращала тебя чаще всего.', 'Here’s what your music kept bringing you back to.'],
}

export function normalizeSceneGenre(genre: string) {
  return genre.toLocaleLowerCase().normalize('NFKC').replaceAll('ё', 'е')
    .replace(/[-‐‑–—_]/g, ' ').replace(/\s*&\s*/g, ' & ').replace(/\s*\/\s*/g, '/').replace(/\s+/g, ' ').trim()
}

const byGenre = new Map(scenes.flatMap(scene => scene.aliases.map(alias => [normalizeSceneGenre(alias), scene] as const)))

export function findGenreScene(genre: string) {
  return byGenre.get(normalizeSceneGenre(genre)) ?? openScene
}

export function strongestGenre(genres: readonly RecapGenre[]): RecapGenre | null {
  return genres.find(genre => genre.uniqueTracks >= 2 && genre.plays >= 3 && genre.listenedSec > 0) ?? null
}
