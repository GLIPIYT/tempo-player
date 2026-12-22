import { Heart } from 'lucide-react'
import { toggleFlowArtist, useFlowArtists } from '../../features/home/flowFeedback'
import { flowArtistName, sameFlowArtist, type FlowArtist } from '../../features/home/flowTaste'
import { useT } from '../../i18n'
import { toast } from './Toast'

export default function ArtistLikeButton(artist: FlowArtist) {
  const t = useT()
  const active = useFlowArtists().some(item => sameFlowArtist(item, artist))
  if (!flowArtistName(artist.name)) return null
  const label = t(active ? 'Unlike artist in My flow' : 'Like artist to hear them more in My flow')
  return <button type="button" className={`collection-icon-action collection-favorite${active ? ' is-active' : ''}`}
    title={label} aria-label={label} aria-pressed={active} onClick={() => {
      try { toggleFlowArtist({ name: artist.name, scId: artist.scId }) }
      catch { toast.show(t('Could not save your rating'), 'error') }
    }}>
    <Heart size={21} fill={active ? 'currentColor' : 'none'} aria-hidden="true" />
  </button>
}
