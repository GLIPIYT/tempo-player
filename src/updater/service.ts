import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { getVersion } from '@tauri-apps/api/app'

/**
 * Update checking, backed by the project's GitHub releases.
 *
 * The download and the install happen in Rust; this only decides what to offer
 * and remembers what the user said.
 */

export interface ReleaseInfo {
  version: string
  tag: string
  name: string
  /** The release body, shown as the changelog. */
  notes: string
  publishedAt: string
  /** GitHub marks prereleases independently of the version spelling. */
  prerelease?: boolean
  assetName: string | null
  assetUrl: string | null
  assetSize: number | null
}

/** Minimal version information for the latest stable GitHub release. */
export interface LatestReleaseInfo {
  version: string
}

export interface DownloadProgress {
  version: string
  downloaded: number
  total: number
}

export const UPDATE_PROGRESS_EVENT = 'updater://progress'

const SKIPPED_KEY = 'tempo.skippedVersions.v1'
const PENDING_KEY = 'tempo.pendingUpdate.v1'

/** Every published release, newest first. */
export function listReleases(): Promise<ReleaseInfo[]> {
  return invoke<ReleaseInfo[]>('updater_releases')
}

/** Only the latest release version, for the About page. */
export function latestRelease(): Promise<LatestReleaseInfo | null> {
  return invoke<LatestReleaseInfo | null>('updater_latest')
}

/** The version this build actually is, straight from the bundle. */
export async function appVersion(): Promise<string> {
  const version = await getVersion()
  // The package uses SemVer build metadata for published letter suffixes.
  return version.replace(/^(v?\d+\.\d+\.\d+)\+([a-z])$/i, '$1$2')
}

/**
 * Versions the user asked not to be offered again.
 *
 * Per version rather than permanent: skipping 0.6.0 says nothing about 0.6.1,
 * which is the whole point - a later release has to be able to reach them.
 */
export function skippedVersions(): string[] {
  try {
    const raw = localStorage.getItem(SKIPPED_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : []
  } catch {
    return []
  }
}

export function skipVersion(version: string): void {
  const next = [...new Set([...skippedVersions(), version])]
  try {
    localStorage.setItem(SKIPPED_KEY, JSON.stringify(next))
  } catch {
    /* storage full or unavailable */
  }
}

export function unskipVersion(version: string): void {
  try {
    localStorage.setItem(SKIPPED_KEY, JSON.stringify(skippedVersions().filter(value => value !== version)))
  } catch {
    /* storage full or unavailable */
  }
}

export function forgetSkippedVersions(): void {
  try {
    localStorage.removeItem(SKIPPED_KEY)
  } catch {
    /* nothing to do */
  }
}

/**
 * Records what we are about to install.
 *
 * The webview's storage survives an upgrade - the installer only replaces the
 * program files - so the next launch can read this back and say "you are now on
 * 0.6.0" exactly once.
 */
export function markPendingUpdate(version: string): void {
  try {
    localStorage.setItem(PENDING_KEY, version)
  } catch {
    /* storage full or unavailable */
  }
}

function clearPendingUpdate(version: string): void {
  try {
    if (localStorage.getItem(PENDING_KEY) === version) localStorage.removeItem(PENDING_KEY)
  } catch {
    /* storage unavailable */
  }
}

/** Reads and clears the marker, so the notice can only be shown once. */
export function takePendingUpdate(): string | null {
  try {
    const value = localStorage.getItem(PENDING_KEY)
    if (value) localStorage.removeItem(PENDING_KEY)
    return value
  } catch {
    return null
  }
}

export function downloadUpdate(version: string, rollback = false): Promise<string> {
  return invoke<string>('updater_download', { version, rollback })
}

/** Starts the installer and quits - it cannot replace a running executable. */
export function installUpdate(token: string, preferences?: Record<string, string>): Promise<void> {
  return invoke<void>('updater_install', { token, preferences })
}

/** Keeps the next-launch notice only when the installer command starts successfully. */
export async function installUpdateWithPendingMarker(
  version: string,
  install: () => Promise<void>,
): Promise<void> {
  markPendingUpdate(version)
  try {
    await install()
  } catch (cause) {
    clearPendingUpdate(version)
    throw cause
  }
}

export function discardUpdate(token: string): Promise<void> {
  return invoke<void>('updater_discard', { token })
}

export function onDownloadProgress(handler: (progress: DownloadProgress) => void): Promise<UnlistenFn> {
  return listen<DownloadProgress>(UPDATE_PROGRESS_EVENT, (event) => handler(event.payload))
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return ''
  const mb = bytes / 1048576
  return `${mb >= 100 ? Math.round(mb) : mb.toFixed(1)} MB`
}
