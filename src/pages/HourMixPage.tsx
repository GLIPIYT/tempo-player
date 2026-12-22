import { useFormatCount } from '../i18n/count'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useFlowTaste } from '../features/home/flowFeedback'
import { save } from '@tauri-apps/plugin-dialog'
import { Clock3, FileDown, ListMusic, Play, Pencil, RefreshCw, Shuffle } from 'lucide-react'
import { api } from '../api/client'
import { CollectionTrackHeading } from '../components/common/CollectionCatalog'
import CollectionArtwork from '../components/common/CollectionArtwork'
import EditorialDetailLayout from '../components/common/EditorialDetailLayout'
import TrackList from '../components/common/TrackList'
import { toast } from '../components/common/Toast'
import { useT } from '../i18n'
import { usePlayerActions, usePlayerField } from '../player'
import { useNav } from '../state/nav'
import { mixTracksToUnified } from '../utils/unified'
import { selectMixTrack } from '../features/home/mixPlayback'
import type { HourMix } from '../utils/hourMixes'
import CustomMixEditor from '../components/home/CustomMixEditor'
import { customMixService } from '../features/mixes/service'
import { presetFromMix } from '../features/mixes/presets'
import { useAsync } from '../hooks/useAsync'
import { bumpLibraryVersion } from '../utils/libraryVersion'
import type {
  CustomMixGenerationReason,
  CustomMixRule,
} from '../features/mixes/types'
import { mixMessage } from '../features/mixes/messages'
import { normalizeSearchText } from '../utils/searchText'

export default function HourMixPage({ mix: initialMix }: { mix: HourMix }) {
  const t = useT()
  const count = useFormatCount()
  const player = usePlayerActions()
  const shuffle = usePlayerField('shuffle')
  const { navigate } = useNav()
  const [query, setQuery] = useState('')
  const [exportBusy, setExportBusy] = useState(false)
  const [editing, setEditing] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [resolvedMix, setResolvedMix] = useState<HourMix | null>(null)
  const feedback = useFlowTaste()
  const sourceMix = resolvedMix?.key === initialMix.key ? resolvedMix : initialMix
  const mix = useMemo(() => sourceMix.kind === 'flow'
    ? { ...sourceMix, tracks: sourceMix.tracks.filter(track => !feedback.isBlocked(track)) }
    : sourceMix, [sourceMix, feedback])
  const currentMix = useRef(mix)
  currentMix.current = mix
  const inputMix = useRef(initialMix)
  inputMix.current = initialMix
  const request = useRef(0)
  const generationActive = useRef(false)
  const invalidateGeneration = useCallback(() => { request.current++ }, [])
  const generatedAt = useRef<number | null>(null)
  const [generationEnded, setGenerationEnded] = useState(0)
  const generate = useCallback(
    async (rule: CustomMixRule, reason: CustomMixGenerationReason) => {
      const token = ++request.current
      generationActive.current = true
      setGenerating(true)
      try {
        const cached = reason === 'open' ? await customMixService.getReusableSnapshot(rule) : null
        const result = cached ?? await customMixService.generate(rule, await customMixService.getCandidates(), { reason })
        if (token !== request.current) return
        generatedAt.current = result.generatedAt
        setResolvedMix({
          key: `custom:${rule.id}`,
          kind: 'custom',
          title: rule.name,
          description: rule.description,
          tracks: result.tracks,
          warnings: result.warnings,
          generatedAt: result.generatedAt,
          rule,
        })
      } finally {
        if (token === request.current) {
          generationActive.current = false
          setGenerating(false)
          setGenerationEnded((value) => value + 1)
        }
      }
    },
    [],
  )
  useEffect(() => {
    generatedAt.current = null
    setQuery('')
    const rule = inputMix.current.rule
    if (rule)
      void generate(rule, 'open').catch((error) =>
        toast.show(String(error), 'error'),
      )
    return invalidateGeneration
  }, [initialMix.key, generate, invalidateGeneration])
  const search = normalizeSearchText(query.trim())
  const shownTracks = mix.tracks.filter(track => normalizeSearchText(`${track.title} ${track.artistName ?? ''}`).includes(search))
  const refreshMinutes = mix.rule?.refreshIntervalMinutes ?? 0
  useEffect(() => {
    if (refreshMinutes <= 0) return
    const dueIn =
      generatedAt.current == null
        ? 0
        : (generatedAt.current + refreshMinutes * 60) * 1000 - Date.now()
    const timer = setTimeout(
      () => {
        if (generationActive.current) return
        const rule = currentMix.current.rule
        if (rule)
          void generate(rule, 'scheduled').catch((error) =>
            toast.show(String(error), 'error'),
          )
      },
      dueIn > 0 ? Math.max(1000, dueIn) : 60_000,
    )
    return () => clearTimeout(timer)
  }, [initialMix.key, refreshMinutes, generationEnded, generate])
  const rules = useAsync(
    () => (editing ? customMixService.list() : Promise.resolve([])),
    [editing],
  )
  const candidates = useAsync(
    () => (editing ? customMixService.getCandidates() : Promise.resolve([])),
    [editing],
  )
  const regenerate = async (rule: CustomMixRule, saveRule = false) => {
    const saved = saveRule ? await customMixService.save(rule) : rule
    await generate(saved, 'refresh')
    if (saveRule) bumpLibraryVersion()
  }

  const exportMix = async () => {
    setExportBusy(true)
    try {
      const filename =
        (mix.title.replace(/[<>:"/\\|?*]/g, '').trim() || 'Tempo mix') + '.m3u8'
      const path = await save({
        defaultPath: filename,
        filters: [{ name: 'M3U playlist', extensions: ['m3u8'] }],
      })
      if (typeof path !== 'string') return
      const count = await api.exportTracksM3u8(
        mix.tracks.map((track) => track.id),
        path,
      )
      toast.show(`${t('Exported')}: ${count}`)
    } catch (error: unknown) {
      toast.show(
        error instanceof Error ? error.message : String(error),
        'error',
      )
    } finally {
      setExportBusy(false)
    }
  }

  return (
    <>
      {editing && mix.rule ? (
        <CustomMixEditor
          initial={mix.rule}
          genres={(candidates.data ?? []).flatMap(
            (c) =>
              c.track.genre
                ?.split(/[;,|]/u)
                .map((s) => s.trim())
                .filter(Boolean) ?? [],
          )}
          presets={[
            {
              name: mix.title,
              rule: presetFromMix(mix),
              cover: mix.tracks[0]?.coverPath,
            },
            ...(rules.data ?? [])
              .filter((rule) => rule.id !== mix.rule?.id)
              .map((rule) => ({ name: rule.name, rule })),
          ]}
          onSave={(rule) => regenerate(rule, true)}
          onDelete={async () => {
            await customMixService.delete(mix.rule!.id!)
            bumpLibraryVersion()
            navigate({ name: 'home' })
          }}
          onClose={() => setEditing(false)}
        />
      ) : null}
      <EditorialDetailLayout
        className="local-playlist-page hour-mix-page"
        variant="panorama"
        artworkPath={mix.tracks.find(track => track.coverPath)?.coverPath}
        artworkLabel={mix.title}
        artworkSize={300}
        artworkPreview={<CollectionArtwork paths={mix.tracks.map(track => track.coverPath)} label={mix.title} eager preferOriginal />}
        kindIcon={mix.kind === 'hour' ? <Clock3 size={13} /> : <ListMusic size={13} />}
        onBack={() => navigate({ name: 'home' })}
        backLabel={t('Home')}
        art={<CollectionArtwork paths={mix.tracks.map(track => track.coverPath)} label={mix.title} eager fetchPriority="high" />}
        kind={t(
          mix.kind === 'custom'
            ? 'Custom mix'
            : mix.kind === 'flow' ? 'Endless playback'
            : mix.kind === 'hour'
              ? 'For this hour'
              : mix.kind === 'artist'
                ? 'Artist mix'
                : 'From your library',
        )}
        title={mix.title}
        description={
          mix.kind === 'custom' ? mix.description : t(mix.description)
        }
        meta={
          <span>
            {count(mix.tracks.length, 'track')}
            {mix.kind !== 'custom' && !mix.tracks.some(track => track.id < 0) ? ` · ${t('From your library')}` : ''}
          </span>
        }
        actions={
          <>
            <button
              className="btn btn-primary"
              disabled={!mix.tracks.length}
              onClick={() => player.playTracks(mixTracksToUnified(mix.tracks, mix.key), 0)}
            >
              <Play size={14} fill="currentColor" />
              {t('Play mix')}
            </button>
            <button type="button" className={`collection-icon-action${shuffle ? ' is-active' : ''}`} disabled={!mix.tracks.length} title={t('Shuffle')} aria-label={t('Shuffle')} onClick={() => { if (!shuffle) player.toggleShuffle(); player.playTracks(mixTracksToUnified(mix.tracks, mix.key), 0) }}><Shuffle size={19} /></button>
            {mix.rule ? (
              <>
                <button className="collection-icon-action" title={t('Edit rule')} aria-label={t('Edit rule')} onClick={() => setEditing(true)}>
                  <Pencil size={14} />
                </button>
                <button
                  className="collection-icon-action"
                  aria-label={t('Refresh')}
                  title={t('Refresh')}
                  disabled={generating}
                  onClick={() =>
                    void regenerate(mix.rule!).catch((e) =>
                      toast.show(String(e), 'error'),
                    )
                  }
                >
                  <RefreshCw
                    size={14}
                    className={generating ? 'spin' : undefined}
                  />
                </button>
              </>
            ) : null}
            <button
              className="collection-icon-action"
              aria-label={t('Export playlist (m3u8)')}
              disabled={exportBusy}
              title={t('Export playlist (m3u8)')}
              onClick={() => void exportMix()}
            >
              <FileDown size={14} />
            </button>
          </>
        }
      >
        {mix.warnings?.map((warning) => (
          <p className="muted" key={warning}>
            {mixMessage(t, warning)}
          </p>
        ))}
        {!mix.tracks.length ? (
          <p className="muted">
            {t(mix.kind === 'flow' ? 'No flow tracks yet. Add music or change your flow settings.' : 'No tracks match this rule. Try widening the filters.')}
          </p>
        ) : null}
        <CollectionTrackHeading count={shownTracks.length} query={query} onQuery={setQuery} />
        {mix.tracks.length > 0 && !shownTracks.length ? <p className="muted">{t('No tracks found')}</p> : <TrackList showSource tracks={shownTracks} showHeader
          onPlayAt={index => selectMixTrack(mix, shownTracks, index)} />}
      </EditorialDetailLayout>
    </>
  )
}
