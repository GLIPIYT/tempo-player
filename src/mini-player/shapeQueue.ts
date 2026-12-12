/** Serializes native window geometry changes and drops requests made stale
 * before they start. A previous setPosition/setSize can otherwise finish after
 * a newer hover or expand request and leave the window parked off-screen.
 */
export function createLatestShapeQueue<T>(apply: (shape: T) => Promise<void>) {
  let version = 0
  let pending = Promise.resolve()

  return (shape: T): Promise<void> => {
    const request = ++version
    pending = pending
      .catch(() => {})
      .then(async () => {
        if (request === version) await apply(shape)
      })
    return pending
  }
}
