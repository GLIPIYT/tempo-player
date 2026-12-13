import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../../styles/global.css'
import '../../components/common/collectionDesign.css'
import { catalog } from './catalog'
import { Header, Transport, useDeck, useSelection } from './controls'
import Library from './Library'
import Artists from './Artists'
import '../../components/library/catalog.css'
import '../../components/library/libraryHero.css'
import './preview.css'

function Preview() {
  const [hash, setHash] = useState(location.hash)
  const favorites = useSelection(['CUPSIZE', 'Валентин Стрыкало', 'Дайте танк (!)'])
  const deck = useDeck()
  useEffect(() => {
    const navigate = () => setHash(location.hash)
    window.addEventListener('hashchange', navigate)
    return () => window.removeEventListener('hashchange', navigate)
  }, [])
  const isArtists = hash.startsWith('#artists')
  const artist = catalog.find(item => hash === '#artists/' + encodeURIComponent(item.name))
  return <div className="collection-preview media-catalog">
    <Header artists={isArtists}/>
    <main key={hash}>
      {isArtists && !artist ? <Artists deck={deck} favorites={favorites}/> : <Library deck={deck} artist={artist}/>}
    </main>
    <Transport deck={deck}/>
  </div>
}

createRoot(document.getElementById('root')!).render(<Preview/>)
