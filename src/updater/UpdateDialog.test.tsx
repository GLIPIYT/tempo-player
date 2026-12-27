import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import UpdateDialog from './UpdateDialog'
import type { ReleaseInfo } from './service'

afterEach(() => vi.unstubAllGlobals())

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
  const choices = markup.match(/<button[^>]*class="version"[^>]*>[\s\S]*?<\/button>/g) ?? []
  const beta = choices.find(choice => choice.includes('>1.7.0-beta</span>'))
  const stable = choices.find(choice => choice.includes('>1.6.2a</span>'))
  expect(markup).toContain('aria-label="Update settings"')
  expect(markup).toContain('aria-label="Search versions"')
  expect(beta).toContain('>Beta</span>')
  expect(beta).not.toContain('>Latest</span>')
  expect(stable).toContain('>Latest</span>')
  expect(markup).toContain('Download and install')
  expect(markup).not.toContain('back up your settings')
})

it('keeps rollback separate from install and skip', () => {
  const markup = renderToStaticMarkup(
    <UpdateDialog releases={[release('1.6.3')]} initialVersion="1.6.3" currentVersion="1.7.0-beta2" onDismiss={() => {}} />,
  )
  expect(markup).toContain('Roll back to 1.6.3')
  expect(markup).toContain('Before rollback, Tempo will back up your settings and library.')
  expect(markup).not.toContain('Confirm rollback')
  expect(markup).not.toContain('Skip version')
  expect(markup).not.toContain('Download and install')
  expect(markup).toContain('data-kind="minor"')
})

it('can hide betas from the browser while still showing an opted-in notification or installed notes', () => {
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => key === 'tempo.updatePreferences.v1' ? '{"hide":true,"notify":true}' : null,
  })
  const props = {
    releases: [release('1.7.0-beta2'), release('1.7.0-beta'), release('1.6.3')],
    initialVersion: '1.7.0-beta2', currentVersion: '1.6.3', onDismiss: () => {},
  }
  expect(renderToStaticMarkup(<UpdateDialog {...props} />)).not.toContain('1.7.0-beta')
  const notified = renderToStaticMarkup(<UpdateDialog {...props} autoOffer />)
  expect(notified).toContain('>1.7.0-beta2</span>')
  expect(notified).not.toContain('>1.7.0-beta</span>')
  expect(renderToStaticMarkup(<UpdateDialog {...props} currentVersion="1.7.0-beta2" installedVersion="1.7.0-beta2" />))
    .toContain('Version installed')
})
