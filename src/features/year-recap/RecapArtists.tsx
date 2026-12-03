import { AudioLines, Headphones } from 'lucide-react'
import { Artwork, CoverCorner } from './RecapArtwork'
import type { RecapGenre, RecapLanguage } from './genreScenes'
import type { RecapTrack } from './YearRecapExperience'

type Artist = { name: string; cover: string | null; plays: number }

export function RecapArtists({ artist, others, genre, lang, count }: {
  artist: Artist
  others: Artist[]
  genre?: RecapGenre | null
  lang: RecapLanguage
  count: (value: number) => string
}) {
  const ru = lang === 'ru'
  return <div className="yr-artist">
    {artist.cover && <div className="yr-artist-portrait" aria-hidden="true">
      <Artwork name={artist.name} path={artist.cover} size={488} />
    </div>}
    <div className="yr-artist-copy">
      <span className="yr-label"><Headphones size={17} />{ru ? 'Исполнитель года' : 'Artist of the year'}</span>
      <h1 className="yr-headline">{artist.name}</h1>
      {genre && <p className="yr-artist-genre"><AudioLines size={17} />
        <span>{ru ? 'Главный жанр с этим артистом' : 'Your main genre with this artist'} <strong>{genre.genre}</strong></span>
      </p>}
    </div>
    <div className="yr-artist-tally"><b>{count(artist.plays)}</b>{ru ? 'прослушиваний' : 'plays'}</div>
    {others.length > 0 && <div className="yr-artist-others">
      <p>{ru ? 'Кого ещё ты часто слушал' : 'Who else you listened to'}</p>
      <ul className="yr-artist-credits">
        {others.map((entry, index) => <li key={index}>
          <Artwork name={entry.name} path={entry.cover} size={54} />
          <span><strong title={entry.name}>{entry.name}</strong><small>{count(entry.plays)} {ru ? 'просл.' : 'plays'}</small></span>
        </li>)}
      </ul>
    </div>}
  </div>
}

export function ArtistTracks({ artist, tracks, lang, formatTime }: {
  artist: Artist
  tracks: RecapTrack[]
  lang: RecapLanguage
  formatTime: (value: number) => string
}) {
  const ru = lang === 'ru'
  return <div className="yr-artist-tracks">
    <div className="yr-artist-tracks-intro">
      <Artwork name={artist.name} path={artist.cover} size={112} />
      <span className="yr-label"><AudioLines size={17} />{artist.name}</span>
      <h1 className="yr-headline">{ru ? 'Любимые треки артиста' : 'Your favorite tracks by this artist'}</h1>
    </div>
    <ol className="yr-artist-ranking">
      {tracks.map((track, index) => <li key={index}>
        <span className="yr-rank">{index + 1}</span>
        <Artwork name={track.title} path={track.cover} size={46} />
        <strong title={track.title}>{track.title}</strong>
        <span>{track.listenedSec ? formatTime(track.listenedSec) : `${track.plays}×`}</span>
      </li>)}
    </ol>
    <CoverCorner tracks={tracks} lang={lang} corner="bottom-left" />
  </div>
}
