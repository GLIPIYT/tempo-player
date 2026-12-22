import { describe, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import * as settings from '../../state/settings'
import type { ScTrack } from '../../types/models'
import { api } from '../../api/client'
import { scTrackToUnified } from '../../providers/soundcloudProvider'
import { transientSoundCloudTrack } from '../../utils/transientTracks'
import { catalogMatch, flowCatalogTags, mergeCatalogTrack, warmFlowCatalog, type CatalogRecording } from './flowCatalog'
import { chooseOriginal, soundCloudSongLink } from './flowCredits'
import { originalFor, originalLink, originalPreview, originalTail, resolvePoolOriginals, warmOriginals } from './flowOriginals'
import { buildFlowTaste, flowVote } from './flowTaste'

vi.mock('@tauri-apps/api/core', async importOriginal => ({
  ...await importOriginal<typeof import('@tauri-apps/api/core')>(), invoke: vi.fn(),
}))

const repost: ScTrack = {
  id: '11', title: 'CUPSIZE — опиат', artist: 'fan', uploaderName: 'fan', uploaderId: '1',
  durationMs: 180000, streamable: true, hasHls: true, hasProgressive: false, artworkUrl: null,
  artistAvatarUrl: null, permalinkUrl: 'https://soundcloud.com/fan/track',
}
const original: ScTrack = {
  ...repost, id: '22', artist: 'CUPSIZE', uploaderName: 'CUPSIZE', title: 'опиат',
  uploaderId: '2', uploaderVerified: true, permalinkUrl: 'https://soundcloud.com/cupsize/track',
}
const code = 'GBABC0100001'
const taste = buildFlowTaste([], [])
const entry = (track: ScTrack) => ({
  ...scTrackToUnified(track), homeMixKey: 'mix', flowEntry: 'entry-' + track.id, flowPick: true, flowSpacing: 2,
})
const candidate = (track: ScTrack, match: ScTrack) => ({
  track, group: 'soundcloud:' + track.id, seeds: ['local:1'], origins: ['local:1'], affinity: 1, alternates: [match],
})

describe('SoundCloud recording credits in My flow', () => {
  it('accepts a verified owner or matching release credits and ISRC, never a username by itself', () => {
    const similar = { ...original, uploaderVerified: false }
    expect(chooseOriginal(repost, [similar])).toBeUndefined()
    expect(chooseOriginal(repost, [similar, original])).toBe(original)
    expect(chooseOriginal({ ...repost, isrc: code }, [{ ...similar, isrc: code, metadataArtist: 'CUPSIZE' }])?.id).toBe('22')
    expect(chooseOriginal({ ...repost, uploaderVerified: true }, [original])).toBeUndefined()
    expect(chooseOriginal({ ...repost, metadataArtist: 'Another artist' }, [original])).toBeUndefined()
    expect(chooseOriginal(repost, [original, { ...original, id: '23', uploaderId: '3' }])).toBeUndefined()
  })

  it('rejects different recordings, edits, ambiguous credits and nonpublic links', () => {
    for (const change of [{ durationMs: 184000 }, { title: 'опиат (remix)' }, { title: 'опиат (live)' },
      { title: 'опиат (кавер)' }, { isrc: 'GBABC0100002' }, { metadataArtist: 'Other' },
      { permalinkUrl: 'https://soundcloud.com/fan/track/s-id' }]) {
      expect(chooseOriginal({ ...repost, isrc: code }, [{ ...original, ...change }])).toBeUndefined()
    }
    expect(soundCloudSongLink('https://soundcloud.com/fan/track?secret_token=hidden')).toBeUndefined()
    expect(soundCloudSongLink('https://soundcloud.com.example.net/fan/track')).toBeUndefined()
    expect(soundCloudSongLink(original.permalinkUrl + '?si=123')).toBe(original.permalinkUrl)
  })

  it('keeps the active entry and seed, rechecks exclusions, leaves mixed and saved queues alone', () => {
    const item = candidate(repost, original)
    expect(resolvePoolOriginals([item], row => row.track.id !== original.id)).toEqual([])
    expect(resolvePoolOriginals([item], () => true)[0]).toMatchObject({ group: item.group, seeds: item.seeds, track: original })
    const queue = [entry({ ...repost, id: '33' }), entry(repost)]
    const next = originalTail(queue, 0, taste, () => false)
    expect(next).toHaveLength(1)
    expect(next?.[0]).toMatchObject({ flowEntry: 'entry-11', sourceId: '22', flowSpacing: 2, artistSourceId: '2' })
    expect(queue.map(t => t.sourceId)).toEqual(['33', '11'])
    expect(originalTail(queue, 1, taste, () => false)).toBeUndefined()
    expect(originalTail(queue, 0, taste, () => true)).toEqual([])
    expect(originalTail([entry(original), entry(repost)], 0, taste, () => false)).toEqual([])
    expect(originalTail([...queue, scTrackToUnified(original)], 0, taste, () => false)).toBeUndefined()
    expect(originalTail([queue[0], { ...queue[1], dbId: 7 }], 0, taste, () => false)).toBeUndefined()
    expect(originalTail(queue, 0, buildFlowTaste([], [flowVote(original)]), () => false)).toEqual([])
    expect(originalPreview([transientSoundCloudTrack(repost)], taste)[0].externalId).toBe(original.id)
    expect(originalPreview([transientSoundCloudTrack(repost)], taste, track => track.id === original.id)).toEqual([])
  })

  it('links to protected originals without putting them into the playback queue', () => {
    const copy = { ...repost, id: '44' }
    const protectedTrack = { ...original, id: '45', hasHls: false, hasProtected: true }
    expect(resolvePoolOriginals([candidate(copy, protectedTrack)], () => true)[0].track.id).toBe(copy.id)
    expect(originalLink(transientSoundCloudTrack(copy))).toBe(protectedTrack.permalinkUrl)
    expect(originalTail([entry(repost), entry(copy)], 0, taste, () => false)).toBeUndefined()
    expect(originalPreview([transientSoundCloudTrack(copy)], taste)[0].externalId).toBe(copy.id)
  })

  it('coalesces requests during rapid skips and accepts a verified background result', async () => {
    const copy = entry({ ...repost, id: '55' })
    const search = vi.spyOn(api, 'scSearchTracks').mockResolvedValue([original])
    try {
      for (let i = 0; i < 50; i++) warmOriginals([copy])
      await vi.waitFor(() => expect(originalFor('55')?.id).toBe(original.id))
      expect(search).toHaveBeenCalledTimes(1)
    } finally { search.mockRestore() }
  })
})

describe('MusicBrainz metadata matches', () => {
  const row: CatalogRecording = { id: 'id', title: 'Опиат', artist: 'CUPSIZE', durationMs: 180500,
    isrcs: [code], detail: '', tags: ['alternative'] }
  it('honours opt-out and only looks up public picks without sending the file or uploader URL', async () => {
    const prefs = settings.getSettings()
    const read = vi.spyOn(settings, 'getSettings')
    const disabled = { ...prefs, soundcloud: { ...prefs.soundcloud, flowMusicBrainz: false } }
    vi.mocked(invoke).mockResolvedValue([row])
    try {
      read.mockReturnValue(disabled)
      warmFlowCatalog([repost])
      expect(invoke).not.toHaveBeenCalled()
      read.mockReturnValue(prefs)
      warmFlowCatalog([{ ...repost, permalinkUrl: null }, { ...repost, permalinkUrl: repost.permalinkUrl + '/s-secret' }])
      expect(invoke).not.toHaveBeenCalled()
      warmFlowCatalog([repost])
      warmFlowCatalog([repost])
      expect(invoke).toHaveBeenCalledExactlyOnceWith('flow_catalog', { artist: 'CUPSIZE', title: 'опиат', isrc: null, mbid: null })
      await vi.waitFor(() => expect(flowCatalogTags(repost.id)).toEqual(row.tags))
      read.mockReturnValue(disabled)
      expect(flowCatalogTags(repost.id)).toBeUndefined()
    } finally { read.mockRestore(); vi.mocked(invoke).mockReset() }
  })
  it('can recover a missing artist by exact ISRC without overriding explicit credits', () => {
    const copy = { ...repost, title: 'опиат', isrc: code }
    expect(catalogMatch({ ...copy, isrc: null }, [row])).toBeUndefined()
    expect(catalogMatch({ ...copy, uploaderVerified: true }, [row])).toBeUndefined()
    expect(catalogMatch({ ...copy, metadataArtist: 'Other' }, [row])).toBeUndefined()
    expect(catalogMatch(copy, [row])).toBe(row)
    expect(chooseOriginal(mergeCatalogTrack(copy, row), [original])).toBe(original)
  })
  it('uses only one unambiguous recording and preserves SoundCloud tags', () => {
    expect(catalogMatch(repost, [row])).toBe(row)
    expect(mergeCatalogTrack({ ...repost, tags: ['rock'] }, row)).toMatchObject({ tags: ['alternative', 'rock'], isrc: code })
    expect(catalogMatch(repost, [row, { ...row, id: 'id2' }])).toBeUndefined()
    expect(catalogMatch(repost, [{ ...row, detail: 'live' }])).toBeUndefined()
    expect(catalogMatch(repost, [{ ...row, durationMs: 190000 }])).toBeUndefined()
    expect(catalogMatch({ ...repost, title: 'CUPSIZE — опиат (slowed)' }, [row])).toBeUndefined()
    expect(catalogMatch({ ...repost, isrc: 'GBABC0100002' }, [row])).toBeUndefined()
    expect(catalogMatch({ ...repost, isrc: code }, [{ ...row, isrcs: [] }])).toBeUndefined()
  })
})
