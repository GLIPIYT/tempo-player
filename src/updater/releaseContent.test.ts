import { expect, it } from 'vitest'
import { releaseContent } from './releaseContent'

it('separates bilingual notes, keeps links and exposes a linked banner once', () => {
  const banner = '[![Tempo](https://example.org/preview.webp)](https://example.org/poster.webp)'
  const markdown = [
    '<!-- tempo:release-type=major -->', '# Tempo v1.6.0', banner,
    '## English', '### Release overview', 'First', '### Download', '[Link](https://example.org)',
    '## Русский', '### О релизе', 'Второй', '### Скачать', '[Ссылка](https://example.org)',
  ].join('\r\n\r\n')
  const result = releaseContent(markdown)
  expect(result.banner).toBe(banner)
  expect(result.plain).toBe('')
  expect(result.sections.en).toBe('First\n\n### Download\n\n[Link](https://example.org)')
  expect(result.sections.ru).toBe('Второй\n\n### Скачать\n\n[Ссылка](https://example.org)')
})

it('preserves older single-language notes and non-bilingual markdown', () => {
  expect(releaseContent('## EN\nOnly').sections).toEqual({ en: 'Only' })
  const raw = 'A summary\n### New\n- Text'
  expect(releaseContent(raw)).toEqual({ sections: {}, plain: raw, banner: '' })
  const first = releaseContent('![Banner](https://example.org/poster.webp)\n# Tempo v1.5.0\n## Русский\nТекст')
  expect(first.banner).toContain('![Banner]')
  expect(first.sections).toEqual({ ru: 'Текст' })
})
