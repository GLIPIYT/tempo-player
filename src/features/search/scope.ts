export type SearchTab = 'all' | 'tracks' | 'albums' | 'playlists' | 'artists'
export type SearchSource = 'all' | 'library' | 'soundcloud' | 'youtube'
export type SearchStatus = 'idle' | 'loading' | 'error' | 'done'

export function searchScope(source: SearchSource, tab: SearchTab) {
  const library = source === 'all' || source === 'library'
  return {
    library,
    lyrics: library && (tab === 'all' || tab === 'tracks'),
    soundcloud: source === 'all' || source === 'soundcloud',
    youtube: source === 'all' || source === 'youtube',
  }
}

export function cloudSections(tab: SearchTab) {
  return {
    tracks: tab === 'all' || tab === 'tracks',
    artists: tab === 'all' || tab === 'artists',
    playlists: tab === 'all' || tab === 'playlists' || tab === 'albums',
  }
}
