import type { ReleaseInfo } from './service'
import { releaseType, type ReleaseType } from './releaseType'
import { isPrerelease } from './version'

export type ReleaseTypeFilter = 'all' | 'beta' | ReleaseType

export function matchesReleaseType(beta: boolean, type: ReleaseType | null, filter: ReleaseTypeFilter) {
  return filter === 'all' || (filter === 'beta' ? beta : type === filter)
}

export function filterReleasesByType(choices: readonly ReleaseInfo[], releases: readonly ReleaseInfo[], filter: ReleaseTypeFilter): ReleaseInfo[] {
  return choices.filter(release => matchesReleaseType(isPrerelease(release), releaseType(release, releases), filter))
}
