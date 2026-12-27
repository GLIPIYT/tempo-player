import type { ReleaseInfo } from '../../updater/service'
import { isPrereleaseVersion } from '../../updater/version'
// A stable installation looking at the beta channel. No updater calls.
export const installed = '1.6.3'
const files = import.meta.glob<string>('../../../docs/releases/v1.*.md', {
  eager: true, import: 'default', query: '?raw',
})

const versions = [
  '1.7.0-beta3', '1.7.0-beta2', '1.7.0-beta', '1.6.3', '1.6.2', '1.6.1', '1.6.0',
  '1.5.1', '1.5.0', '1.4.2', '1.4.1', '1.4.0',
]
export const releases: ReleaseInfo[] = versions.map(version => ({
  version, name: '', tag: 'v' + version, prerelease: isPrereleaseVersion(version),
  notes: files['../../../docs/releases/v' + version + '.md'],
  publishedAt: '', assetUrl: null, assetSize: null, assetName: null,
}))
