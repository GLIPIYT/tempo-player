import { describe, expect, it } from 'vitest'
import { cloudSections, searchScope, type SearchTab } from './scope'

describe('search filters', () => {
  const tabs: SearchTab[] = ['all', 'tracks', 'artists', 'albums', 'playlists']
  it.each(tabs)('keeps library searches offline on %s', tab => {
    expect(searchScope('library', tab)).toEqual({
      library: true, soundcloud: false, youtube: false, lyrics: tab === 'all' || tab === 'tracks',
    })
  })

  it('only searches the selected streaming provider', () => {
    expect(searchScope('soundcloud', 'all')).toEqual({ library: false, lyrics: false, soundcloud: true, youtube: false })
    expect(searchScope('youtube', 'tracks')).toEqual({ library: false, lyrics: false, soundcloud: false, youtube: true })
  })

  it('requests albums and playlists through the same SoundCloud endpoint', () => {
    expect(cloudSections('playlists')).toEqual(cloudSections('albums'))
    expect(cloudSections('albums')).toEqual({ tracks: false, artists: false, playlists: true })
    expect(cloudSections('artists')).toEqual({ tracks: false, artists: true, playlists: false })
    expect(cloudSections('tracks')).toEqual({ tracks: true, artists: false, playlists: false })
    expect(cloudSections('all')).toEqual({ tracks: true, artists: true, playlists: true })
  })
})
