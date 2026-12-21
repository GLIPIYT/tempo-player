// Only break close scores. A recompute for the same preview must not reshuffle
// the wheel, but new sessions and a different last listen should vary the order.
const salt = Math.floor(Math.random() * 0x7fffffff)
export function flowVariation(key: string) {
  let hash = salt
  for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 16777619)
  hash = Math.imul(hash ^ (hash >>> 16), 0x45d9f3b)
  return (hash >>> 0) / 0x100000000
}
