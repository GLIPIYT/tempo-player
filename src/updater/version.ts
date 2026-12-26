/**
 * Version comparison for the updater.
 *
 * Supports numeric versions, SemVer prereleases and the project's letter
 * suffixes. A single-letter build suffix is the package version representation
 * of a letter suffix, such as `1.6.2+a` for `1.6.2a`.
 */

/**
 * Numeric parts of a version, with a leading `v` and any pre-release tag
 * dropped, so `v0.6.0` and `0.6.0-rc1` both read as `[0, 6, 0]`.
 */
export function parseVersion(value: string): number[] {
  const core = value.trim().replace(/^v/i, '').split('-')[0]
  return core.split('.').map((part) => {
    const n = Number.parseInt(part, 10)
    return Number.isFinite(n) ? n : 0
  })
}

interface VersionParts {
  core: number[]
  letter: string
  prerelease: string[]
}

function versionParts(value: string): VersionParts {
  const match = /^v?(\d+(?:\.\d+)*)([a-z]+)?(?:-([\da-z-]+(?:\.[\da-z-]+)*))?(?:\+([\da-z-]+(?:\.[\da-z-]+)*))?$/i.exec(value.trim())
  if (!match) return { core: parseVersion(value), letter: '', prerelease: [] }
  const [, core, letter, prerelease, build] = match
  // The package version uses +a to represent a published version ending in a.
  const packageLetter = !letter && !prerelease && build && /^[a-z]$/i.test(build) ? build : ''
  return {
    core: core.split('.').map(Number),
    letter: (letter || packageLetter || '').toLowerCase(),
    prerelease: prerelease ? prerelease.split('.') : [],
  }
}

/** Whether the version has a SemVer prerelease identifier. */
export function isPrereleaseVersion(version: string): boolean {
  return versionParts(version).prerelease.length > 0
}

/** GitHub's flag also covers releases without a prerelease suffix. */
export function isPrerelease(release: { version: string; prerelease?: boolean }): boolean {
  return release.prerelease === true || isPrereleaseVersion(release.version)
}

function compareIdentifier(a: string, b: string): number {
  if (a === b) return 0
  const numericA = /^\d+$/.test(a)
  const numericB = /^\d+$/.test(b)
  if (numericA && numericB) {
    // Compare as strings to preserve precision for large identifiers.
    const x = a.replace(/^0+(?=\d)/, '')
    const y = b.replace(/^0+(?=\d)/, '')
    if (x.length !== y.length) return x.length < y.length ? -1 : 1
    return x === y ? 0 : x < y ? -1 : 1
  }
  if (numericA !== numericB) return numericA ? -1 : 1
  return a < b ? -1 : 1
}

/** -1 when `a` is older, 0 when they match, 1 when `a` is newer. */
export function compareVersions(a: string, b: string): number {
  const left = versionParts(a)
  const right = versionParts(b)
  const length = Math.max(left.core.length, right.core.length)
  for (let i = 0; i < length; i += 1) {
    // a missing part is zero, so `0.6` and `0.6.0` are the same version
    const x = left.core[i] ?? 0
    const y = right.core[i] ?? 0
    if (x !== y) return x < y ? -1 : 1
  }
  if (left.letter !== right.letter) return left.letter < right.letter ? -1 : 1
  if (!left.prerelease.length && !right.prerelease.length) return 0
  if (!left.prerelease.length) return 1
  if (!right.prerelease.length) return -1
  for (let i = 0; i < Math.min(left.prerelease.length, right.prerelease.length); i += 1) {
    const order = compareIdentifier(left.prerelease[i], right.prerelease[i])
    if (order) return order
  }
  if (left.prerelease.length !== right.prerelease.length) {
    return left.prerelease.length < right.prerelease.length ? -1 : 1
  }
  return 0
}

/** The newest stable release, even when a newer prerelease is published. */
export function latestStableRelease<T extends { version: string; prerelease?: boolean }>(releases: readonly T[]): T | null {
  return [...releases].filter(release => !isPrerelease(release))
    .sort((a, b) => compareVersions(b.version, a.version))[0] ?? null
}

/** Selects the newest installable, unskipped release for startup notifications. */
export function latestNotSkippedRelease<T extends { version: string; assetUrl: string | null }>(
  releases: readonly T[], skipped: ReadonlySet<string>,
): T | null {
  return [...releases].filter(release => release.assetUrl !== null && !skipped.has(release.version))
    .sort((a, b) => compareVersions(b.version, a.version))[0] ?? null
}

/**
 * Releases strictly newer than `current`, newest first.
 *
 * Strictly: the running version is not offered as an update to itself.
 */
export function newerThan<T extends { version: string }>(releases: T[], current: string): T[] {
  return releases
    .filter((release) => compareVersions(release.version, current) > 0)
    .sort((a, b) => compareVersions(b.version, a.version))
}

export type ReleaseAvailability<T> =
  | { status: 'update-available' | 'installer-missing'; latest: T }
  | { status: 'up-to-date'; latest: T }
  | { status: 'no-releases'; latest: null }

export type LatestVersionAvailability =
  | { status: 'update-available'; latestVersion: string }
  | { status: 'up-to-date'; latestVersion: string }
  | { status: 'no-releases'; latestVersion: null }

/** Classifies a version-only latest-release response against the running version. */
export function checkLatestVersionAvailability(
  latestVersion: string | null,
  currentVersion: string,
): LatestVersionAvailability {
  if (!latestVersion || isPrereleaseVersion(latestVersion)) return { status: 'no-releases', latestVersion: null }
  return {
    status: compareVersions(latestVersion, currentVersion) > 0 ? 'update-available' : 'up-to-date',
    latestVersion,
  }
}

/** Classifies the newest published release against the running version. */
export function checkReleaseAvailability<T extends { version: string; assetUrl: string | null; prerelease?: boolean }>(
  releases: T[],
  current: string,
): ReleaseAvailability<T> {
  const latest = latestStableRelease(releases)
  if (!latest) return { status: 'no-releases', latest: null }
  if (compareVersions(latest.version, current) <= 0) return { status: 'up-to-date', latest }
  return {
    status: latest.assetUrl === null ? 'installer-missing' : 'update-available',
    latest,
  }
}
