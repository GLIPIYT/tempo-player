// Populate once per public SoundCloud set. Store the stable numeric ID here,
// not a title search or a signed sharing URL. Track lists stay on SoundCloud.
// Use the same mood across languages so a vote can generalize to another set.
export interface FlowChannel {
  language?: string
  mood?: string
  genre?: string
  version?: string
}

export const flowPlaylists: Readonly<Record<string, FlowChannel>> = {
  // '<playlist id>': { language: 'ru', mood: 'sad' },
  // '<playlist id>': { language: 'en', mood: 'sad' },
  // '<playlist id>': { genre: 'phonk' },
  // '<playlist id>': { version: 'remix' },
}

export const flowSourceIds = Object.keys(flowPlaylists).filter(id => /^[1-9]\d{0,19}$/.test(id))
