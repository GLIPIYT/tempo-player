import type { SettingsSectionId } from './SettingsNavigation'

// One row per setting. Option names and synonyms share its hit count.
// Keep the index independent of mounted panels, file pickers and previews.
type Entry = string | readonly string[]
const fields: Record<SettingsSectionId, readonly Entry[]> = {
  startup: ['Language', 'Startup page', 'Group favorites in sidebar',
    ['Launch at startup', 'автозапуск автозагрузка'], ['Keep running in the tray', 'трей закрытие']],
  audio: [['Normalize volume', 'Volume normalization', 'ReplayGain громкость нормализация звука']],
  processing: [['Refine timing from vocals', 'Lyrics analysis', 'вокал тайминги лирика'],
    ['Refine word timing', 'Lyrics analysis', 'слова тайминги лирика']],
  integrations: [
    ['Discord Rich Presence', 'дискорд статус'], ['Discord lyric merge gap', 'дискорд'],
    ['Floating mini player', 'Mini player', 'миниплеер мини плеер поверх окон'], ['Always show the expand button', 'Mini player visibility'],
    'Show it when the track changes', 'Stay open for', 'Show "Now playing" when it opens',
    ['On-screen lyrics', 'строка на экране бегущая строка'], ['Lyric position', 'Position and movement', 'Below mini player'],
    ['Line movement', 'Smooth', 'Accelerated'], ['Text color', 'Text and glow'], 'Lyrics text size',
    ['Text opacity', 'прозрачность текста'], 'Glow strength', ['Enable fill', 'Text fill'],
    ['Fill animation', 'Continuous', 'By word'], ['Progress color', 'Theme color', 'Custom color', 'цвет заполнения'],
    ['Progress opacity', 'прозрачность заполнения'],
  ],
  soundcloud: [['Sign in to SoundCloud', 'Sign out of SoundCloud', 'аккаунт авторизация'],
    ['Mix SoundCloud recommendations into My flow', 'Мой поток рекомендации саундклауд'],
    ['Library tracks per SoundCloud pick', 'частота треков в потоке'],
    ['Excluded from My flow', 'Restore to My flow', 'дизлайки исключения'],
    ['Choose capture blocks automatically', 'SoundCloud capture'], 'Concurrent capture blocks'],
  themes: [['Theme', 'Palette', 'светлые темные темы'], 'App icon',
    ['Custom theme', 'Theme mode', 'Auto detect', 'Dark', 'Light'],
    ['Gradient palette', 'Solid colors'], 'First color', 'Second color', 'Accent', 'Background', 'Surface',
    'Play button', 'Advanced', 'Reset theme', ['Font', 'Installed fonts', 'System'],
    'Custom CSS stack', 'Import font file', ['Size', 'размер шрифта'], 'UI scale'],
  wallpaper: [['Background image', 'обои заставка'], 'Saved backgrounds', 'Dim', 'Blur',
    ['Falling snow', 'Snowfall'], 'Snow opacity', ['Search for background images', 'поиск обоев'],
    'Minimum resolution', 'Orientation', 'Color', ['Safe images only', 'NSFW images only']],
  player: [['Player layout', 'Horizontal', 'Floating', 'Vertical'], ['Waveform progress bar', 'волна звука'],
    ['Cache waveform data', 'YouTube Music'], ['Player bar layout', 'Classic', 'Modern'],
    ['Crossfade', 'плавный переход'], ['Enable companion', 'кот']],
  arrangement: [['Customize controls', 'расположение кнопок'], ['Sidebar', 'боковая панель'],
    ['Player', 'кнопки плеера'], ['Menu preview', 'контекстное меню трека плейлиста альбома исполнителя'], 'Reset section'],
  lyrics: [['Vinyl record', 'Lyrics artwork', 'винил пластинка'], 'Cover visualizer',
    ['Style', 'Bars', 'Line', 'Wave'], 'Maximum height', 'Smoothing', 'Use theme color', 'Frequency gradient',
    ['Color', 'Low to high frequencies'], 'White text in light theme', 'Capitalize lyric lines',
    'Enlarge lyrics when player is hidden', 'Lyrics alignment', 'Lyrics text size', 'Animate progress line',
    'Progress direction', ['Progress color', 'Custom progress color'], 'Progress opacity', 'Progress thickness',
    'Clip progress to text', 'Save lyrics to cache', 'Search cached lyrics'],
  visualizers: [['Visualizer mode', 'Bars', 'Wave', 'Line'], 'Detail', 'Height', 'Opacity',
    'Smoothing', 'Theme colour', 'Match background', 'Mirror'],
  folders: ['Add folder', ['Rescan', 'Scanning', 'сканирование пересканировать'], 'Remove'],
  hidden: [['Hidden tracks', 'Restore', 'вернуть скрытые песни']],
  'music-cache': ['Cache before playing', 'Analyze online recommendations', 'Cache limit', 'Change folder', 'Clear cache'],
  'covers-cache': ['Disk usage', 'Clear covers'],
  updates: ['Current version', 'Latest available', ['Open update menu', 'проверить обновления']],
  'service-status': [['Check connections', 'Service status', 'диагностика сети соединение API']],
  application: ['Author', 'Beta tester', ['Show the welcome tour', 'знакомство обучение гайд'], 'GitHub repository'],
}

const clean = (text: string) => text.toLowerCase().replace(/ё/g, 'е').replace(/кэш/g, 'кеш').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

export function searchSettings(query: string, t: (key: string) => string,
  navigation: readonly { label: string; sections: readonly { id: SettingsSectionId; label: string }[] }[]) {
  const tokens = clean(query).split(' ').filter(Boolean)
  if (!tokens.length) return null
  const hits = new Map<SettingsSectionId, string[]>()
  const matches = (text: string) => tokens.every(word => text.includes(word))
  const words = (s: string) => clean(s + ' ' + t(s))
  for (const area of navigation) {
    for (const section of area.sections) {
      const parent = words(area.label) + ' ' + words(section.label)
      const labels: string[] = []
      for (const field of fields[section.id]) {
        const [label, ...extra] = typeof field === 'string' ? [field] : field
        const text = [label, ...extra].map(words).join(' ')
        const context = section.id === 'integrations' && !label.startsWith('Discord')
          ? parent + ' ' + words('Mini player') + ' миниплеер' : parent
        if (matches(text) || (tokens.length > 1 && matches(context + ' ' + text) && tokens.some(word => text.includes(word)))) {
          labels.push(t(label))
        }
      }
      if (!labels.length && matches(parent)) labels.push(t(section.label))
      if (labels.length) hits.set(section.id, labels)
    }
  }
  return hits
}
