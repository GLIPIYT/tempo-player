import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import UpdateDialog from './UpdateDialog'
import type { ReleaseInfo } from './service'

function release(version: string, prerelease = false): ReleaseInfo {
  return {
    version,
    prerelease,
    tag: `v${version}`,
    name: '',
    notes: '',
    publishedAt: '',
    assetName: `${version}.exe`,
    assetUrl: `https://example.test/${version}.exe`,
    assetSize: null,
  }
}

it('marks beta versions while keeping Latest on the stable release', () => {
  const markup = renderToStaticMarkup(
    <UpdateDialog
      releases={[release('1.7.0-beta', true), release('1.6.2a')]}
      initialVersion="1.7.0-beta"
      currentVersion="1.6.2"
      onDismiss={() => {}}
    />,
  )
  const choices = markup.match(/<button[^>]*class="update-version-choice[^"]*"[^>]*>[\s\S]*?<\/button>/g) ?? []
  const beta = choices.find(choice => choice.includes('<strong>1.7.0-beta</strong>'))
  const stable = choices.find(choice => choice.includes('<strong>1.6.2a</strong>'))
  expect(markup).toContain('<option value="beta">Beta</option>')
  expect(beta).toContain('>Beta</span>')
  expect(beta).not.toContain('>Latest</span>')
  expect(stable).toContain('>Latest</span>')
  expect(markup).toContain('Download and install')
})
