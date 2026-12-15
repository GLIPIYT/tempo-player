// Shuffle the music within each group. Preserve the selected head and
// alternate two and three library tracks between discoveries when possible.
export function spaceFlowPicks<T>(shuffled: T[], isPick: (item: T) => boolean, ownHead = false) {
  const picks = shuffled.filter(isPick)
  if (!picks.length) return shuffled
  const result: T[] = []
  let index = 0, gap = ownHead ? 1 : 2
  for (const track of shuffled) {
    if (isPick(track)) continue
    result.push(track)
    if (--gap === 0 && index < picks.length) {
      result.push(picks[index++])
      gap = index % 2 ? 3 : 2
    }
  }
  // Manual removals can leave too few library tracks. Never discard a song.
  return result.concat(picks.slice(index))
}
