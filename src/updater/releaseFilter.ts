import type { ReleaseInfo } from './service'
import { releaseType, type ReleaseType } from './releaseType'
import { isPrerelease } from './version'

export type ReleaseTypeFilter = 'all' | 'beta' | ReleaseType

export function filterReleasesByType(choices: readonly ReleaseInfo[], releases: readonly ReleaseInfo[], filter: ReleaseTypeFilter): ReleaseInfo[] {
  if (filter === 'all') return [...choices]
  if (filter === 'beta') return choices.filter(isPrerelease)
  return choices.filter(release => releaseType(release, releases) === filter)
}
