import type { ReleaseInfo } from '../../updater/service'
import { isPrereleaseVersion } from '../../updater/version'
import { RELEASE_TYPE_MARKER, type ReleaseType } from '../../updater/releaseType'
import poster150 from '../../updater/assets/v1.5.0-changelog-preview.webp'
import poster160 from '../../updater/assets/v1.6.0-changelog-preview.webp'

// A stable installation looking at the beta channel. No updater calls.
export const installed = '1.6.3'
const files = import.meta.glob<string>('../../../docs/releases/v1.*.md', {
  eager: true, import: 'default', query: '?raw',
})

const titles: [string, string, ReleaseType, string?][] = [
  ['1.7.0-beta2', 'Поток в ритме дня', 'average'],
  ['1.7.0-beta', 'Мой поток и новые плееры', 'average'],
  ['1.6.3', 'Бета-версии в списке', 'minor'],
  ['1.6.2', 'Обложки в библиотеке', 'minor'],
  ['1.6.1', 'Итоги года', 'minor'],
  ['1.6.0', 'Светлые темы и настройки', 'major', poster160],
  ['1.5.1', 'Плавность лирики и главной', 'bugfix'],
  ['1.5.0', 'Свои подборки и статистика', 'major', poster150],
  ['1.4.2', 'Исправления лирики', 'bugfix'],
  ['1.4.1', 'Интервалы между словами', 'bugfix'],
  ['1.4.0', 'Движение строк', 'average'],
]
export const releases = titles.map(([version, name, fallback, poster]) => {
  const notes = files['../../../docs/releases/v' + version + '.md'].replace(/\r/g, '')
  const kind = RELEASE_TYPE_MARKER.exec(notes)?.[1] as ReleaseType | undefined
  return {
    version, name, tag: 'v' + version, prerelease: isPrereleaseVersion(version), notes,
    kind: kind ?? fallback, poster, publishedAt: '', assetUrl: null, assetSize: null, assetName: null,
  } satisfies ReleaseInfo & { kind: ReleaseType; poster?: string }
})
export type PreviewRelease = typeof releases[number]

export function body(release: PreviewRelease, language: 'ru' | 'en') {
  const [english, russian] = release.notes.split(/^## Русский\s*$/m)
  const text = language === 'ru' ? russian : english.split(/^## English\s*$/m)[1]
  return text.split(/^### (?:Скачать|Download)\s*$/m)[0].trim()
    .replace(/^### (?:О релизе|Release overview)\s*/i, '')
    .replace(/^### /gm, '## ')
}
