// Shuffle the music within each group. Preserve the selected head and
// honour the configured interval, including across a reshuffle.
export function spaceFlowPicks<T>(shuffled: T[], isPick: (item: T) => boolean, ownHead = false, spacing?: number) {
  const picks = shuffled.filter(isPick)
  if (!picks.length || (spacing != null && spacing <= 0)) return shuffled
  const result: T[] = []
  let index = 0, gap = (spacing ?? 2) - Number(ownHead)
  if (gap === 0) { result.push(picks[index++]); gap = spacing ?? 2 }
  for (const track of shuffled) {
    if (isPick(track)) continue
    result.push(track)
    if (--gap === 0 && index < picks.length) {
      result.push(picks[index++])
      gap = spacing ?? (index % 2 ? 3 : 2)
    }
  }
  // Manual removals can leave too few library tracks. Never discard a song.
  return result.concat(picks.slice(index))
}
