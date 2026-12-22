import { describe, expect, it } from 'vitest'
import { soundCloudLyricsQuery } from '../../soundcloud/uploadTitle'

describe('SoundCloud automatic lyrics query', () => {
  it.each([
    ['CUPSIZE - песня', 'Uploader', 'CUPSIZE', 'песня'],
    ['CUPSIZE-я люблю котят', 'Uploader', 'CUPSIZE', 'я люблю котят'],
    ['Artist -- Track', 'Uploader', 'Artist', 'Track'],
    ['artist — Song', 'Artist', 'artist', 'Song'],
    ['Леха сдох от передоза (muzada.net).mp3', 'muzada.net', '', 'Леха сдох от передоза'],
    ['CUPSIZE - песня (muzada.net).mp3', 'Uploader', 'CUPSIZE', 'песня'],
    ['Song - muzada.net', 'Artist', 'Artist', 'Song'],
    ['Spider-Man', 'Artist', 'Artist', 'Spider-Man'],
    ['POST-rock', 'Artist', 'Artist', 'POST-rock'],
    ['HIP-hop', 'Artist', 'Artist', 'HIP-hop'],
    ['Love - Hate', 'Artist', 'Artist', 'Love - Hate'],
    ['Song - Remix', 'Artist', 'Artist', 'Song - Remix'],
    ['Artist - Song (Live)', 'Artist', 'Artist', 'Song (Live)'],
    ['AC-DC - Thunder', 'AC-DC', 'AC-DC', 'Thunder'],
    ['Artist - Live Forever', 'Artist', 'Artist', 'Live Forever'],
    ['Song - Live at Wembley', 'Artist', 'Artist', 'Song - Live at Wembley'],
    ['Artist -- Song (Slowed + Reverb)', 'Uploader', 'Artist', 'Song (Slowed + Reverb)'],
    ['Song [Official Audio]', 'Artist', 'Artist', 'Song'],
  ])('prepares %s without losing version labels', (title, artist, expectedArtist, expectedTitle) => {
    expect(soundCloudLyricsQuery(title, artist)).toEqual({ artist: expectedArtist, title: expectedTitle })
  })
})
