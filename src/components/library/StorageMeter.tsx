import { HardDrive } from 'lucide-react'
import { libraryStorage } from './storage'
import type { Lang } from '../../i18n'
import type { SourceId } from '../../types/models'

export function formatSize(bytes: number, lang: Lang = 'ru') {
  return (bytes / 1024 ** 2).toLocaleString(lang, { maximumFractionDigits: 1 }) + (lang === 'ru' ? ' МБ' : ' MB')
}

const sections = [
  ['soundcloud', 'SoundCloud'],
  ['local', 'Local files'],
  ['youtube', 'YouTube Music'],
] as const

export function StorageMeter({ source, select, cache, lang, t }: {
  source: string
  select: (next: SourceId | 'all') => void
  cache: Parameters<typeof libraryStorage>[0]
  lang: Lang
  t: (key: string) => string
}) {
  const { used, capacity, percent, remaining, scale } = libraryStorage(cache)
  const size = (n: number) => formatSize(n, lang)
  const hint = remaining === null ? t('Unlimited SoundCloud cache') :
    t('SoundCloud cache remaining') + ' ' + size(remaining) + ' ' + t('of') + ' ' + size(cache.limit)
  return <section className="storage-meter" aria-label={t('Disk space')}>
    <div className="storage-summary" title={hint}>
      <HardDrive size={15}/>
      <span>{t('Used')} <strong>{size(used)}</strong>{capacity !== null && <> {t('of')} {size(capacity)}</>}</span>
      <b>{percent !== null ? percent + '%' : t('Unlimited')}</b>
    </div>
    <div className="storage-rail" title={hint} role="img" aria-label={hint}>
      {sections.map(([key]) => <span key={key} className={'space-' + key}
        style={{ width: (100 * cache[key] / scale) + '%' }} />)}
    </div>
    <div className="storage-keys">
      {sections.map(([key, name]) => <button key={key} className={'space-' + key}
        aria-pressed={source === key} onClick={() => select(source === key ? 'all' : key)}
        title={source === key ? t('All sources') : t('Show tracks') + ' • ' + t(name)}>
        <i/>{t(name)} <span>{size(cache[key])}</span>
      </button>)}
    </div>
  </section>
}
