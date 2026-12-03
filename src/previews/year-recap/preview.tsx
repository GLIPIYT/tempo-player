import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Snowflake } from 'lucide-react'
import { fixtureAnalytics } from '../changelog/fixtures'
import YearRecapExperience, { type RecapStoryData } from '../../features/year-recap/YearRecapExperience'
import './preview.css'

const year = 2026
const hours = [11.4, 8.6, 12.1, 16.3, 10.1, 9.2, 15, 13.4, 19.8, 24.7, 37.5, 6]
const plays = [411, 325, 413, 621, 390, 328, 552, 492, 708, 1446, 1268, 149]
const genre = new URLSearchParams(location.search).get('genre') ?? 'Indie Rock'
const tracks = fixtureAnalytics.topTracks.map(({ track, playCount }, index) => ({
  title: track.title, artist: track.artistName, cover: track.coverPath,
  genre: index < 3 ? genre : track.genre, plays: playCount,
}))
const totalSeconds = hours.reduce((total, value) => total + value * 3600, 0)
const stamp = (month: number, day: number) => new Date(year, month - 1, day, 17).getTime() / 1000
const cover = { ...tracks[3], title: 'Пожалуйста, только не домой (cover)', artist: 'пэс', plays: 24 }
const data: RecapStoryData = {
  seconds: totalSeconds,
  plays: plays.reduce((total, value) => total + value, 0),
  uniqueTracks: 1189,
  uniqueArtists: 328,
  months: hours.map((value, index) => ({ seconds: value * 3600, plays: plays[index] })),
  tracks,
  artists: fixtureAnalytics.topArtists.map(({ artist, playCount }) => ({
    name: artist.name, cover: artist.imagePath ?? null, plays: playCount,
  })),
  genres: genre ? [
    { genre, listenedSec: 51.8 * 3600, plays: 1774, uniqueTracks: 138, sharePct: 51.8 * 3600 / totalSeconds * 100 },
    ...['Shoegaze', 'Post-punk', 'Alternative Rock'].filter(name => name !== genre).slice(0, 2).map((name, index) => {
      const listenedSec = (index === 0 ? 37.2 : 25.9) * 3600
      return { genre: name, listenedSec, plays: 1020 - index * 205, uniqueTracks: 79 - index * 15, sharePct: listenedSec / totalSeconds * 100 }
    }),
  ] : [],
  replayTrack: [...tracks].sort((a, b) => b.plays - a.plays)[0],
  coverPlays: 59,
  topCoverTrack: cover,
  firstPlay: { track: tracks[4], playedAt: stamp(1, 3), previousAt: null },
  returnPlay: { track: tracks[2], playedAt: stamp(11, 23), previousAt: stamp(2, 9) },
  trackActivity: tracks.slice(0, 4).map((track, index) => ({
    title: track.title,
    plays: plays.map((count, month) => (Math.floor(count * (index + 2) / 22) + month * (4 - index)) % (35 * (index + 2))),
  })),
  leadingArtistGenre: { genre: 'Alternative Rock', listenedSec: 14.5 * 3600, plays: 543, uniqueTracks: 47, sharePct: 58 },
}

function Preview() {
  const [mode, setMode] = useState<'invite' | 'story' | 'closed'>('story')
  return <main className="winter-preview">
    <header className="winter-preview-header">
      <a href="./" aria-label="Итоги года Tempo"><Snowflake size={20} /> Tempo</a>
      <div>
        <span>Итоги года · Пример</span>
        <button type="button" className="winter-reset" onClick={() => setMode(mode === 'invite' ? 'story' : 'invite')}>
          {mode === 'invite' ? 'К итогам' : 'Показать приглашение'}
        </button>
      </div>
    </header>
    <div className="winter-preview-player">
      {mode === 'closed'
        ? <button className="winter-profile-action" type="button" onClick={() => setMode('story')} aria-label="Итоги года" title="Итоги года"><Snowflake size={22} /> Итоги года</button>
        : <YearRecapExperience key={mode} mode={mode} year={year} lang="ru" until={new Date(year + 1, 0, 14)} data={data}
          onAccept={() => setMode('story')} onDismiss={() => setMode('closed')} />}
    </div>
  </main>
}

createRoot(document.getElementById('root')!).render(<Preview />)
