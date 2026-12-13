export function libraryStorage({
  soundcloud,
  local,
  youtube,
  limit,
}: {
  soundcloud: number
  local: number
  youtube: number
  limit: number
}) {
  const used = soundcloud + local + youtube
  const unlimited = limit <= 0
  const capacity = unlimited ? null : limit + local + youtube
  const remaining = capacity === null ? null : Math.max(0, capacity - used)
  const percent = capacity === null
    ? null
    : Math.min(100, Math.round((used / capacity) * 100))
  const scale = Math.max(capacity ?? 0, used, 1)

  return { used, capacity, remaining, percent, scale }
}
