// Public sets by bot-otletai. IDs remain stable when tracks or titles change.
// A hit can also be sad or energetic, so collection is a separate axis.
export interface FlowChannel {
  language?: string
  mood?: string
  collection?: string
  genre?: string
  version?: string
}

export const flowPlaylists: Readonly<Record<string, FlowChannel>> = {
  '2346407010': { language: 'en', mood: 'sad' },         // en-sad
  '2346404820': { language: 'en', collection: 'hits' },  // en-hipe
  '2346401220': { language: 'ru', collection: 'hits' },  // hipe-ru
  '2346397341': { language: 'ru', mood: 'energy' },      // ru-energy
  '2346395715': { language: 'ru', mood: 'chill' },       // ru-chill
  '2346394827': { language: 'ru', mood: 'sad' },         // ru-sad
}

export const flowSourceIds = Object.keys(flowPlaylists).filter(id => /^[1-9]\d{0,19}$/.test(id))
