import type { SettingsSectionId } from './SettingsNavigation'

// One row per setting. Option names and synonyms share its hit count.
// Keep the index independent of mounted panels, file pickers and previews.
type Entry = string | readonly string[]
type Group = { cards: string[]; entries: readonly Entry[] }
const card = (name: string, ...entries: Entry[]): Group => ({ cards: name.split('/'), entries })
export interface SettingHit {
  field: string
  label: string
  cards: string[]
}

const fields: Record<SettingsSectionId, readonly Group[]> = {
  startup: [
    card('Language', 'Language'),
    card('Startup', 'Startup page', 'Group favorites in sidebar'),
    card('System integration', ['Launch at startup', 'автозапуск автозагрузка'], ['Keep running in the tray', 'трей закрытие']),
  ],
  audio: [card('Volume normalization', ['Normalize volume', 'Volume normalization', 'ReplayGain громкость нормализация звука'])],
  processing: [card('Lyrics analysis', ['Refine timing from vocals', 'вокал тайминги лирика'],
    ['Refine word timing', 'слова тайминги лирика'])],
  integrations: [
    card('Discord Rich Presence', ['Discord Rich Presence', 'дискорд статус'], ['Discord lyric merge gap', 'дискорд']),
    card('Mini player', ['Floating mini player', 'миниплеер мини плеер поверх окон'],
      ['On-screen lyrics', 'строка на экране бегущая строка']),
    card('Mini player/Mini player visibility', 'Always show the expand button', 'Show it when the track changes',
      'Stay open for', 'Show "Now playing" when it opens'),
    card('Mini player/Position and movement', ['Lyric position', 'Below mini player'], ['Line movement', 'Smooth', 'Accelerated']),
    card('Mini player/Text and glow', 'Text color', 'Lyrics text size', ['Text opacity', 'прозрачность текста'], 'Glow strength'),
    card('Mini player/Text fill', ['Enable fill', 'Text fill'], ['Fill animation', 'Continuous', 'By word'],
      ['Progress color', 'Theme color', 'Custom color', 'цвет заполнения'], ['Progress opacity', 'прозрачность заполнения']),
  ],
  soundcloud: [
    card('SoundCloud', ['Sign in to SoundCloud', 'Sign out of SoundCloud', 'аккаунт авторизация']),
    card('My flow', ['Mix SoundCloud recommendations into My flow', 'Мой поток рекомендации саундклауд'],
      ['Library tracks per SoundCloud pick', 'частота треков в потоке'],
      ['Song language in My flow', 'язык песен потока русский английский фильтр русские английские language filter'],
      ['Look up tracks on MusicBrainz', 'жанры теги метаданные ISRC'],
      ['Excluded from My flow', 'Restore to My flow', 'дизлайки исключения']),
    card('SoundCloud capture', 'Choose capture blocks automatically', 'Concurrent capture blocks'),
  ],
  themes: [
    card('Theme', ['Theme', 'светлые темные темы']),
    card('App icon', 'App icon'),
    card('Custom theme', ['Theme mode', 'Custom theme', 'Auto detect', 'Dark', 'Light'],
      ['Palette', 'Gradient palette', 'Solid colors'], 'First color', 'Second color', 'Accent', 'Background', 'Surface',
      'Play button', 'Advanced', 'Reset theme'),
    card('Font', ['Source', 'Font', 'System'], 'Installed fonts', 'Custom CSS stack', 'Import font file',
      ['Size', 'размер шрифта'], 'UI scale'),
  ],
  wallpaper: [
    card('Background image', ['Background image', 'обои заставка'], 'Saved backgrounds'),
    card('Background effects', 'Dim', 'Blur'),
    card('Snowfall', ['Falling snow', 'Snowfall'], 'Snow opacity'),
    card('Search for background images', ['Search for background images', 'поиск обоев'],
      'Minimum resolution', 'Orientation', 'Color', ['Safe images only', 'NSFW images only']),
  ],
  player: [
    card('Player', ['Player layout', 'Horizontal', 'Floating', 'Vertical'], ['Waveform progress bar', 'волна звука'],
      ['Cache waveform data', 'YouTube Music'], ['Player bar layout', 'Classic', 'Modern'], ['Crossfade', 'плавный переход']),
    card('Companion', ['Enable companion', 'кот']),
  ],
  arrangement: [card('Customize controls', ['Customize controls', 'расположение кнопок'], ['Sidebar', 'боковая панель'],
    ['Player', 'кнопки плеера'], ['Context menus', 'Menu preview', 'контекстное меню трека плейлиста альбома исполнителя'], 'Reset section')],
  lyrics: [
    card('Lyrics artwork', ['Vinyl record', 'Lyrics artwork', 'винил пластинка'], 'Cover visualizer',
      ['Style', 'Bars', 'Line', 'Wave'], 'Maximum height', 'Smoothing', 'Use theme color', 'Frequency gradient',
      ['Color', 'Low to high frequencies']),
    card('Lyrics display', 'White text in light theme', 'Capitalize lyric lines',
      'Enlarge lyrics when player is hidden', 'Lyrics alignment', 'Lyrics text size',
      ['Line movement', 'Smooth', 'Accelerated'], ['Text fill', 'Continuous', 'By word']),
    card('Highlighting and progress', 'Animate progress line', 'Progress direction',
      ['Progress color', 'Custom progress color'], 'Progress opacity', 'Progress thickness', 'Clip progress to text'),
    card('Lyrics cache', 'Save lyrics to cache', 'Search cached lyrics'),
  ],
  visualizers: [
    card('Basic parameters', ['Visualizer mode', 'Bars', 'Wave', 'Line'], 'Detail', 'Height', 'Opacity'),
    card('Motion and color', 'Smoothing', 'Theme colour', 'Match background', 'Mirror'),
  ],
  folders: [card('Music folders', 'Add folder', 'Remove'), card('Scanning', ['Rescan library', 'Scanning', 'сканирование пересканировать'])],
  hidden: [card('Hidden tracks', ['Hidden tracks', 'Restore', 'вернуть скрытые песни'])],
  'music-cache': [card('Cache settings', 'Cache before playing', 'Do not cache My Flow songs', 'Analyze online recommendations', 'Cache limit', 'Change folder', 'Clear cache')],
  'covers-cache': [card('Disk usage', 'Disk usage', 'Clear covers')],
  updates: [card('Updates', 'Current version', 'Latest available', ['Open update menu', 'проверить обновления'])],
  'service-status': [card('Connectivity', ['Check connections', 'Service status', 'диагностика сети соединение API'])],
  application: [card('About', 'Author', 'Beta tester', ['Show the welcome tour', 'знакомство обучение гайд'], 'GitHub repository')],
}

const clean = (text: string) => text.toLowerCase().replace(/ё/g, 'е').replace(/кэш/g, 'кеш').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

export function searchSettings(query: string, t: (key: string) => string,
  navigation: readonly { label: string; sections: readonly { id: SettingsSectionId; label: string }[] }[]) {
  const phrase = clean(query)
  const tokens = phrase.split(' ').filter(Boolean)
  if (!tokens.length) return null
  const hits = new Map<SettingsSectionId, SettingHit[]>()
  const matches = (text: string) => tokens.every(word => text.includes(word))
  const words = (s: string) => clean(s + ' ' + t(s))
  for (const area of navigation) {
    for (const section of area.sections) {
      const parent = words(area.label) + ' ' + words(section.label)
      const results: SettingHit[] = []
      const headings: SettingHit[] = []
      for (const { cards, entries } of fields[section.id]) {
        const path = cards.map(t)
        const title = cards[cards.length - 1]
        const context = [parent, ...cards.map(words), cards[0] === 'Mini player' ? 'миниплеер' : ''].join(' ')
        for (const entry of entries) {
          const names = typeof entry === 'string' ? [entry] : entry
          const text = names.map(words).join(' ')
          if (!matches(text) && !(tokens.length > 1 && matches(context + ' ' + text) && tokens.some(word => text.includes(word)))) continue
          const field = names[0]
          const hit = { field, label: t(field), cards: path }
          if (clean(hit.label) === phrase || clean(field) === phrase) results.unshift(hit)
          else results.push(hit)
        }
        if (matches(words(title))) headings.push({ field: title, label: t(title), cards: path })
      }
      const found = results.length ? results : headings
      if (!found.length && matches(parent)) found.push({ field: section.label, label: t(section.label), cards: [] })
      if (found.length) hits.set(section.id, found)
    }
  }
  return hits
}
