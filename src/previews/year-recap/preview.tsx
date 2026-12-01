import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowRight, Snowflake } from 'lucide-react'
import { fixtureAnalytics } from '../changelog/fixtures'
import YearRecapExperience, { type RecapDesign, type RecapStoryData } from '../../features/year-recap/YearRecapExperience'
import './preview.css'

const designs = [
  { id: 'aurora', name: 'Северное сияние', description: 'Холодные оттенки и лента обложек.' },
  { id: 'letter', name: 'Письмо из декабря', description: 'Тёплый свет и бумажные обложки.' },
  { id: 'snow', name: 'Первый снег', description: 'Светлый фон и голубой календарь.' },
] satisfies { id: RecapDesign; name: string; description: string }[]

const hours = [11.4, 8.6, 12.1, 16.3, 10.1, 9.2, 15, 13.4, 19.8, 24.7, 37.5, 6]
const plays = [411, 325, 413, 621, 390, 328, 552, 492, 708, 904, 1268, 149]
const data: RecapStoryData = {
  seconds: hours.reduce((total, value) => total + value * 3600, 0),
  plays: plays.reduce((total, value) => total + value, 0),
  uniqueTracks: 1189,
  uniqueArtists: 328,
  months: hours.map((value, index) => ({ seconds: value * 3600, plays: plays[index] })),
  tracks: fixtureAnalytics.topTracks.map(({ track, playCount }) => ({
    title: track.title, artist: track.artistName, cover: track.coverPath, plays: playCount,
  })),
  artists: fixtureAnalytics.topArtists.map(({ artist, playCount }) => ({
    name: artist.name, cover: artist.imagePath ?? null, plays: playCount,
  })),
}

function Preview() {
  const [design, setDesign] = useState<RecapDesign>('aurora')
  const [mode, setMode] = useState<'invite' | 'story' | 'closed'>('invite')
  return <main className="winter-preview">
    <header className="winter-preview-header">
      <a href="./" aria-label="Итоги года Tempo"><Snowflake size={20} /> Tempo</a>
      <span>Концепты · пример с тестовыми данными</span>
    </header>
    <div className="winter-preview-layout">
      <aside className="winter-preview-options">
        <h1>Итоги года</h1>
        <p>Выбери вариант и пройди от приглашения до сводки.</p>
        <div className="winter-designs" role="group" aria-label="Оформление">
          {designs.map(option => <button key={option.id} type="button" aria-pressed={option.id === design}
            className={`winter-choice winter-choice-${option.id}`}
            onClick={() => { setDesign(option.id); setMode('invite') }}>
            <i aria-hidden="true" />
            <span><strong>{option.name}</strong><small>{option.description}</small></span>
            <ArrowRight size={17} aria-hidden="true" />
          </button>)}
        </div>
        <button className="winter-reset" type="button" onClick={() => setMode(mode === 'invite' ? 'story' : 'invite')}>
          {mode === 'invite' ? 'Открыть из профиля' : 'Показать приглашение'}
        </button>
      </aside>
      <div className="winter-preview-player">
        <div className="winter-preview-wallpaper" aria-hidden="true" />
        {mode === 'closed'
          ? <button className="winter-profile-action" type="button" onClick={() => setMode('story')} aria-label="Итоги года" title="Итоги года"><Snowflake size={22} /> Итоги года</button>
          : <YearRecapExperience key={design} design={design} mode={mode} year={2026} lang="ru" until={new Date(2027, 0, 14)} data={data}
            onAccept={() => setMode('story')} onDismiss={() => setMode('closed')} />}
      </div>
    </div>
  </main>
}

createRoot(document.getElementById('root')!).render(<Preview />)
