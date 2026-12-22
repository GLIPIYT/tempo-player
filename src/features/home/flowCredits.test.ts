import { describe, expect, it } from 'vitest'
import type { ScTrack } from '../../types/models'
import { chooseOriginal, flowCredit, originalConfidence } from './flowCredits'
import { resolvePoolOriginals } from './flowOriginals'

const copy: ScTrack = {
  id: '601', title: 'Band – Northern Lights', artist: 'fan', uploaderName: 'fan', uploaderId: 'fan',
  durationMs: 180000, streamable: true, hasHls: true, hasProgressive: false,
  artworkUrl: null, artistAvatarUrl: null, permalinkUrl: 'https://soundcloud.com/fan/northern-lights',
}
const original: ScTrack = {
  ...copy, id: '602', title: 'Northern Lights', artist: 'Band', uploaderName: 'Band Official',
  uploaderId: 'band', uploaderVerified: true, permalinkUrl: 'https://soundcloud.com/band/northern-lights',
}
const isrc = 'GBABC0100001'

describe('SoundCloud flow credits', () => {
  it('recognizes explicit upload labels and separators while keeping the song title', () => {
    for (const title of [
      'Band – Northern Lights [re-upload]', 'Band—Northern Lights (reposted by fan)',
      'Band|Northern Lights [Official Audio]', 'Band / Northern Lights',
      'Band • Northern Lights', 'Band: Northern Lights', '[repost] Band - Northern Lights',
      'reupload: Band - Northern Lights', 'Band - Northern Lights - перезалив',
    ]) {
      const source = { ...copy, title, metadataArtist: 'fan' }
      expect(flowCredit(source)).toMatchObject({ artist: 'Band', title: 'Northern Lights', suspect: true, conflict: false })
      expect(chooseOriginal(source, [original])?.id).toBe(original.id)
    }
    const metadataOnly = { ...copy, title: 'Northern Lights (перезалито)', metadataArtist: 'Band' }
    expect(chooseOriginal(metadataOnly, [original])?.id).toBe(original.id)
  })

  it('keeps versions, named remixes, covers and actual title punctuation distinct', () => {
    for (const suffix of ['(remix)', '(live)', '(cover)', '(slowed)', '(кавер)', '(ремикс)', ' - замедлено']) {
      const source = { ...copy, title: 'Band - Northern Lights ' + suffix }
      expect(chooseOriginal(source, [original])).toBeUndefined()
    }
    const remix = { ...original, title: 'Northern Lights (DJ One Remix)' }
    expect(chooseOriginal({ ...copy, title: 'Band - Northern Lights [DJ One Remix]' }, [remix])).toBe(remix)
    expect(chooseOriginal({ ...copy, title: 'Band - Northern Lights [DJ Two Remix]' }, [remix])).toBeUndefined()
    const cover = { ...original, title: 'Northern Lights (cover)' }
    expect(chooseOriginal({ ...copy, title: 'Band - Northern Lights (кавер)' }, [cover])).toBe(cover)
    expect(chooseOriginal({ ...copy, title: 'Band - Southern Lights' }, [original])).toBeUndefined()
    expect(flowCredit({ ...original, title: 'Love - Forever', uploaderName: 'Band' }).title).toBe('Love - Forever')
    expect(flowCredit({ ...copy, title: 'Northern Lights - remix' }).title).toBe('Northern Lights - remix')
  })

  it('requires matching evidence and rejects ambiguous uploads or conflicting credits', () => {
    expect(originalConfidence(copy, { ...original, uploaderVerified: false })).toBe(1)
    expect(chooseOriginal(copy, [{ ...original, uploaderVerified: false }])).toBeUndefined()
    expect(chooseOriginal({ ...copy, isrc }, [{ ...original, isrc, metadataArtist: 'Band', uploaderVerified: false }])?.id)
      .toBe(original.id)
    expect(chooseOriginal(copy, [original, { ...original, id: '603' }])).toBeUndefined()
    expect(chooseOriginal({ ...copy, isrc }, [
      { ...original, isrc }, { ...original, id: '603', isrc },
    ])?.id).toBe(original.id)
    expect(chooseOriginal({ ...copy, metadataArtist: 'Other' }, [original])).toBeUndefined()
    expect(chooseOriginal(copy, [{ ...original, durationMs: 190000 }])).toBeUndefined()
  })

  it('finds an official account alias in the existing pool without requests', () => {
    const item = { track: copy, group: 'g', seeds: ['s'], origins: ['s'], affinity: 1, alternates: [original] }
    expect(resolvePoolOriginals([item], () => true)[0].track.id).toBe(original.id)
  })
})
