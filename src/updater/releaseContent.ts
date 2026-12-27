import { RELEASE_TYPE_MARKER } from './releaseType'
import type { ReleaseInfo } from './service'
import type { Lang } from '../i18n'

// Several published titles are just the tag. Give those the same short
// descriptions as in the mockup without bundling the changelog history.
const summaries: Record<string, [string, string]> = {
  '1.7.0-beta3': ['Мой поток, поиск и откат', 'My Flow, search and rollback'],
  '1.7.0-beta2': ['Поток в ритме дня', 'My Flow adapts to your day'],
  '1.7.0-beta': ['Мой поток и новые плееры', 'My Flow and new player layouts'],
  '1.6.3': ['Бета-версии в списке', 'Beta releases in the update menu'],
  '1.6.2': ['Обложки в библиотеке', 'Library artwork'],
  '1.6.1': ['Итоги года', 'Year in review'],
  '1.6.0': ['Светлые темы и настройки', 'Light themes and settings'],
  '1.5.1': ['Плавность лирики и главной', 'Smoother lyrics and Home'],
  '1.5.0': ['Свои подборки и статистика', 'Custom mixes and statistics'],
  '1.4.2': ['Исправления лирики', 'Lyrics fixes'],
  '1.4.1': ['Интервалы между словами', 'Word timing'],
  '1.4.0': ['Движение строк', 'Lyric animations'],
}

export function releaseTitle(release: ReleaseInfo, language: Lang): string {
  const name = release.name.trim().replace(/^Tempo\s+v?(?=\d)/i, '').replace(/^v(?=\d)/i, '')
  const title = name.startsWith(release.version)
    ? name.slice(release.version.length).replace(/^[\s:—–\-·|]+/, '') : name
  const summary = summaries[release.version]?.[language === 'ru' ? 0 : 1]
  if (summary || title) return summary || title
  const date = new Date(release.publishedAt)
  return Number.isFinite(date.getTime())
    ? date.toLocaleDateString(language, { day: 'numeric', month: 'long', year: 'numeric' }) : ''
}

export interface ReleaseContent {
  banner: string
  sections: Partial<Record<Lang, string>>
  plain: string
}

// Leave unstructured releases intact. Only split actual section headings,
// including older notes that did not follow the current template.
export function releaseContent(markdown: string): ReleaseContent {
  const raw = markdown.replace(/\r/g, '').replace(RELEASE_TYPE_MARKER, '').trim()
  const headings = [...raw.matchAll(/^#{1,3}[ \t]+(English|Русский|EN|RU)[ \t]*$/gim)]
  const intro = raw.slice(0, headings[0]?.index ?? raw.length)
  const banner = intro.match(/^(?:!\[[^\]\n]*\]\([^\n]+\)|\[!\[[^\]\n]*\]\([^\n]+\)\]\([^\n]+\))[ \t]*$/m)?.[0] ?? ''
  const clean = (text: string) => text.replace(banner, '').trim()
    .replace(/^# Tempo v?[\da-z.+-]+[ \t]*(?:\n|$)/i, '').trim()
    .replace(/^### (?:О релизе|Release overview)[ \t]*(?:\n|$)/i, '').trim()
  if (!headings.length) return { banner, plain: clean(raw), sections: {} }
  const sections: ReleaseContent['sections'] = {}
  for (const [index, heading] of headings.entries()) {
    const lang: Lang = /^en/i.test(heading[1]) ? 'en' : 'ru'
    const text = raw.slice(heading.index + heading[0].length, headings[index + 1]?.index ?? raw.length)
    sections[lang] = [sections[lang], clean(text)].filter(Boolean).join('\n\n')
  }
  return { banner, plain: clean(intro), sections }
}
