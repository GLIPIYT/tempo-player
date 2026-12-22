export type FlowSong = {
  id: string | number
  flowEntry?: string
  title: string
  artist: string
  image: string | null
  videoId?: string | null
  songUrl?: string
  catalogId?: string | null
  original?: boolean
}

export type FlowMix = { key?: string; title: string; subtitle: string; tint: string; songs: FlowSong[] }

// An upload can become its original in the same slot. Starting a preview
// also assigns a slot without actually changing the displayed recording.
export function captionChanged(previous: FlowSong, next: FlowSong) {
  if (previous.flowEntry && next.flowEntry) return previous.flowEntry !== next.flowEntry
  return previous.id !== next.id
}

export function wrapped(value: number, length: number) {
  return ((value % length) + length) % length
}

// The art crosses the centre in either direction, including the last → first transition.
export function arcSlots(songs: FlowSong[], cursor: number) {
  const edge = songs.length === 2 ? 1 : Math.min(5, Math.floor((songs.length - 1) / 2))
  return Array.from({ length: Math.min(songs.length, edge * 2 + 1) }, (_, slot) => {
    const offset = songs.length === 2 ? slot : slot - edge
    return { offset, song: songs[wrapped(cursor + offset, songs.length)] }
  })
}
