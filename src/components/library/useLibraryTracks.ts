import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../../api/client'
import { usePlayerActions } from '../../player'
import type { SourceId, Track } from '../../types/models'
import { tracksToUnified } from '../../utils/unified'

const PAGE = 160
const SORT_KEY = 'tempo.library.sort'
const sorts = ['added', 'title', 'artist', 'duration', 'plays'] as const
type Sort = typeof sorts[number]
type View = 'all' | 'recent' | 'popular' | 'unplayed' | 'likes'

function readSort(): Sort {
  const saved = localStorage.getItem(SORT_KEY)
  return sorts.find(key => key === saved) ?? 'added'
}

export function useLibraryTracks(version: number, refresh: number) {
  const player = usePlayerActions()
  const [sort, setSort] = useState(readSort)
  const [query, search] = useState('')
  const [view, setView] = useState<View>('all')
  const [source, setSource] = useState<SourceId | 'all'>('all')
  const [tracks, setTracks] = useState<Track[]>([])
  const [more, setMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [queuing, setQueuing] = useState(false)
  const [error, setError] = useState('')
  const generation = useRef(0)
  const playRequest = useRef(0)
  const criteria = useMemo(() => ({ q: query.trim(), source, view, sort }), [query, source, view, sort])
  const previous = useRef(criteria)
  const visible = useRef(PAGE)
  const fetchRows = useMemo(() => (offset: number, limit: number) =>
    api.libraryTracks(criteria.q, limit, offset, criteria.sort, criteria.source, criteria.view), [criteria])

  useEffect(() => {
    const id = ++generation.current
    const reset = previous.current !== criteria
    if (reset) visible.current = PAGE
    previous.current = criteria
    setLoadingMore(false)
    setQueuing(false)
    setError('')
    if (reset) setLoading(true)
    const load = async () => {
      try {
        // Keep the user's loaded rows after liking a song or refreshing the scan.
        const rows: Track[] = []
        while (id === generation.current) {
          const limit = Math.min(500, visible.current + 1 - rows.length)
          const page = await fetchRows(rows.length, limit)
          rows.push(...page)
          if (page.length < limit || rows.length > visible.current) break
        }
        if (id !== generation.current) return
        setTracks(rows.slice(0, visible.current))
        setMore(rows.length > visible.current)
      } catch (e) {
        if (id !== generation.current) return
        setError(String(e))
        setTracks([])
        setMore(false)
      } finally {
        if (id === generation.current) setLoading(false)
      }
    }
    const timer = window.setTimeout(() => void load(), reset && criteria.q ? 140 : 0)
    return () => {
      generation.current = id + 1
      window.clearTimeout(timer)
    }
  }, [criteria, fetchRows, version, refresh])

  const loadMore = async () => {
    const id = generation.current
    setLoadingMore(true)
    try {
      const next = await fetchRows(tracks.length, PAGE + 1)
      if (id !== generation.current) return
      visible.current += PAGE
      setTracks([...tracks, ...next.slice(0, PAGE)])
      setMore(next.length > PAGE)
      setError('')
    } catch (e) {
      if (id === generation.current) setError(String(e))
    } finally {
      if (id === generation.current) setLoadingMore(false)
    }
  }

  const play = (queue: Track[], index: number, resume: boolean) => {
    ++playRequest.current
    setQueuing(false)
    if (resume) player.toggle()
    else player.playTracks(tracksToUnified(queue), index)
  }

  const playAll = async (shuffle: boolean) => {
    const id = generation.current
    const request = ++playRequest.current
    const current = () => generation.current === id && request === playRequest.current
    setQueuing(true)
    try {
      // Only a full-queue action needs tracks beyond the displayed page.
      const queue = [...tracks]
      if (more) {
        while (current()) {
          const page = await fetchRows(queue.length, 500)
          queue.push(...page)
          if (page.length < 500) break
        }
      }
      if (!current() || !queue.length) return
      if (shuffle) {
        for (let i = queue.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1))
          ;[queue[i], queue[j]] = [queue[j], queue[i]]
        }
      }
      player.playTracks(tracksToUnified(queue), 0)
    } catch (e) {
      if (current()) setError(String(e))
    } finally {
      if (current()) setQueuing(false)
    }
  }

  const changeSort = (next: Sort) => {
    localStorage.setItem(SORT_KEY, next)
    setSort(next)
  }
  const chooseView = (next: View) => {
    setView(next)
    changeSort(next === 'popular' ? 'plays' : 'added')
  }

  return { query, search, source, setSource, view, chooseView, sort, changeSort, tracks, error,
    loading, more, loadingMore, loadMore, queuing, play, playAll }
}
