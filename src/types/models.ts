import type { LyricsEditorDocument } from '../features/lyrics/editorDocument'
import type { RecommendationProvenance, ListeningStartReason } from '../features/recommendations/types'

export type SourceId = 'local' | 'soundcloud' | 'youtube'

export interface ScTrack {
  id: string
  title: string
  artist: string
  durationMs: number
  artworkUrl: string | null
  artistAvatarUrl: string | null
  permalinkUrl: string | null
  streamable: boolean
  hasProgressive: boolean
  hasHls: boolean
  /** SoundCloud returned an explicit protected stream variant for browser playback. */
  hasProtected?: boolean
  uploaderId?: string | null
  uploaderName?: string | null
  uploaderVerified?: boolean
  metadataArtist?: string | null
  genre?: string | null
  tags?: string[] | null
  description?: string | null
  bpm?: number | null
  isrc?: string | null
}

export interface ScPlaylist {
  id: string
  title: string
  user: string
  trackCount: number
  durationMs: number
  /** SoundCloud's own marker for a release, as opposed to a hand-made playlist. */
  isAlbum: boolean
  artworkUrl: string | null
  permalinkUrl: string | null
}

export interface ScArtist {
  id: string
  username: string
  trackCount: number
  avatarUrl: string | null
  permalinkUrl: string | null
  verified: boolean
}

/** A playlist read straight from SoundCloud, with nothing written to the library. */
export interface ScPlaylistDetail {
  playlist: ScPlaylist
  tracks: ScTrack[]
}

/** What the app knows about the yt-dlp binary the user pointed it at. */
export interface YtdlpStatus {
  found: boolean
  path: string
  version: string | null
  /** True when this is the copy the app fetched for itself. */
  managed: boolean
  /** Why a fetch or refresh failed, when one did. */
  error: string | null
}

/** One YouTube Music result, with yt-dlp as a fallback. */
export interface YtSearchHit {
  id: string
  title: string
  /** May be empty when the fallback search needs enrichment. */
  artist: string
  album: string | null
  metadataComplete?: boolean
  durationMs: number
  thumbnailUrl: string | null
  url: string
}

/**
 * A YouTube Music album, artist or playlist. Fallback hits need enrichment.
 */
export interface YtCollectionHit {
  id: string
  url: string
  title?: string | null
  uploader?: string | null
  count?: number | null
  metadataComplete?: boolean
  thumbnailUrl: string | null
  thumbnailUrls: string[]
}

/** What a collection's page says about itself, once it has been opened. */
export interface YtCollectionInfo {
  jobId: string
  id: string
  title: string | null
  uploader: string | null
  count: number | null
  thumbnailUrl: string | null
  thumbnailUrls: string[]
}

/** A collection opened for preview, with everything it holds. */
export interface YtCollectionDetail {
  id: string
  /** As the page reports it: an album arrives as "Album - <name>". */
  title: string | null
  uploader: string | null
  count: number | null
  thumbnailUrl: string | null
  thumbnailUrls: string[]
  tracks: YtSearchHit[]
}

/** What a full extraction adds on top of a flat search. */
export interface YtEnrichment {
  /** Which search it belongs to, so results for a replaced query are dropped. */
  jobId: string
  id: string
  artist: string | null
  album: string | null
  durationMs: number | null
}

export interface LibraryFolder {
  id: number
  path: string
  enabled: boolean
  addedAt: number
  trackCount?: number
}

export interface Artist {
  id: number
  name: string
  albumCount?: number
  trackCount?: number
  imagePath?: string | null
}

export interface ArtistImageCandidate {
  artistId: string
  name: string
  thumbnailUrl: string
}

export interface Album {
  id: number
  title: string
  artistId: number | null
  artistName?: string | null
  year: number | null
  coverPath: string | null
  trackCount?: number
}

export interface LibraryOverview {
  localCount: number
  youtubeCount: number
  soundcloudCount: number
  trackCount: number
  artistCount: number
  durationSec: number
  localBytes: number
  youtubeBytes: number
  soundcloudBytes: number
  limitBytes: number
  covers: Track[]
}

export interface Track {
  flowEntry?: string
  /** Kept on temporary discoveries so plays can inform future recommendations. */
  provenance?: RecommendationProvenance
  id: number
  path: string
  title: string
  artistId: number | null
  artistName: string | null
  albumId: number | null
  albumTitle: string | null
  trackNumber: number | null
  discNumber: number | null
  durationSec: number | null
  year: number | null
  genre: string | null
  coverPath: string | null
  fileSize: number
  modifiedAt: number
  addedAt: number
  source: SourceId
  externalId: string | null
  lastPlayedAt: number | null
  playCount: number
  skipCount: number
  /** Loudness correction in dB from ReplayGain tags or the analyser; null if unmeasured. */
  gainDb: number | null
  peakDb: number | null
}

export type LibraryElementKind = 'track' | 'album' | 'artist' | 'playlist'

export type TrackArtworkEdit =
  | { action: 'keep' }
  | { action: 'remove' }
  | { action: 'fromLocalPath'; path: string }
  | { action: 'copyFromLibrary'; kind: LibraryElementKind; id: number }

export interface TrackMetadataEditorState {
  fileSize: number
  /** Nanosecond mtime serialized as decimal text to preserve its precision in JavaScript. */
  modifiedAtNs: string
  original: TrackMetadataOriginal | null
}

export interface TrackMetadataEditRequest {
  trackId: number
  expectedFileSize: number
  expectedFileMtimeNs: string
  title: string
  artistId: number | null
  albumId: number | null
  newArtistName?: string
  newAlbumTitle?: string
  trackNumber: number | null
  discNumber: number | null
  year: number | null
  genre: string | null
  artwork: TrackArtworkEdit
}

export interface TrackMetadataOriginal {
  title: string | null
  artist: string | null
  album: string | null
  albumArtist: string | null
  trackNumber: string | null
  discNumber: string | null
  year: string | null
  genre: string | null
  artistId: number | null
  albumId: number | null
  hasEmbeddedArtwork: boolean
}

export interface Playlist {
  id: number
  name: string
  createdAt: number
  updatedAt: number
  trackCount?: number
  pinned?: boolean
  pinOrder?: number | null
  isLikes?: boolean
  coverPath?: string | null
}

export interface PlaylistTrack {
  position: number
  addedAt: number
  track: Track
}

export interface AlbumDetail {
  album: Album
  tracks: Track[]
}

export interface ArtistDetail {
  artist: Artist
  albums: Album[]
}

export interface SearchResults {
  tracks: Track[]
  albums: Album[]
  artists: Artist[]
}

export type RepeatMode = 'off' | 'all' | 'one'

export type ScanPhase = 'started' | 'progress' | 'completed'

export interface ScanProgress {
  phase: ScanPhase
  scannedFiles: number
  added: number
  updated: number
  removed: number
  unchanged: number
  errors: number
  currentFile: string | null
}

export interface ScanSummary {
  scannedFiles: number
  added: number
  updated: number
  removed: number
  unchanged: number
  errors: number
  durationMs: number
}

export interface UnifiedTrack {
  traits?: { genre?: string | null; tags?: string[] | null; bpm?: number | null; version?: string | null }
  provenance?: RecommendationProvenance
  selectionReason?: ListeningStartReason
  /** Playlist that supplied this queue entry, independent of its library identity. */
  listeningPlaylistId?: number
  /** Identifies the mix that started this queue, even when two mixes share a song. */
  homeMixKey?: string
  homeMixRank?: number
  flowEntry?: string
  flowSpacing?: number
  flowPick?: boolean
  flowArtist?: string
  source: SourceId
  sourceId: string
  dbId: number | null
  title: string
  artists: string[]
  /** SoundCloud uploader avatar, retained so cache imports can file the artist. */
  artistAvatarUrl?: string | null
  /** Known provider artist identity, retained in saved playback queues. */
  artistSourceId?: string | null
  album: string | null
  durationSec: number | null
  coverPath: string | null
  playable: boolean
  localPath: string | null
  externalUrl: string | null
  /** Loudness correction in dB, carried so the engine can level the track. */
  gainDb: number | null
  /** appended automatically by queue auto-extend */
  auto?: boolean
  /**
   * True while the artist and album are still being looked up.
   *
   * A track played from a YouTube search can be in the queue before its names
   * have resolved, and the player would otherwise say "Unknown artist" at a
   * track whose artist it simply has not heard yet.
   */
  resolving?: boolean
}

export interface HistoryEntry {
  id: number
  trackId: number
  playedAt: number
  startSec: number | null
  listenedSec: number | null
  completed: boolean
  skipped: boolean
  track: Track
}

export interface ListeningPeriodBucket {
  from: number
  to: number
  listenedSec: number
  plays: number
  completedPlays: number
  completionPct: number
  uniqueTracks: number
}

export interface ListeningPeriodTopTrack {
  track: Track
  listenedSec: number
  playCount: number
}

export interface ListeningPeriodTopArtist {
  artist: Artist
  listenedSec: number
  playCount: number
}

export interface ListeningPeriodStats {
  from: number
  to: number
  /** Most recent play before the optional reference boundary requested by the caller. */
  previousActiveAt?: number | null
  totalListenedSec: number
  plays: number
  completedPlays: number
  completionPct: number
  uniqueTracks: number
  buckets: ListeningPeriodBucket[]
  topTracks: ListeningPeriodTopTrack[]
  topTrack: ListeningPeriodTopTrack | null
  topArtist: ListeningPeriodTopArtist | null
}

export interface ListeningScope {
  kind: 'track' | 'artist' | 'album' | 'playlist'
  id: number
}

export interface YearRecapStats {
  totalListenedSec: number
  plays: number
  uniqueTracks: number
  uniqueArtists: number
  months: ListeningPeriodBucket[]
  topTracks: ListeningPeriodTopTrack[]
  topArtists: ListeningPeriodTopArtist[]
  topArtistTracks: ListeningPeriodTopTrack[]
  returnPlays: YearRecapMoment[]
  coverTracks: ListeningPeriodTopTrack[]
  topGenres: YearRecapTopGenre[]
  genreTrack: ListeningPeriodTopTrack | null
  genreTracks?: ListeningPeriodTopTrack[]
  monthTracks: (ListeningPeriodTopTrack | null)[]
  replayTrack: ListeningPeriodTopTrack | null
  coverPlays: number
  topCoverTrack: Track | null
  leadingArtistGenre: YearRecapTopGenre | null
  firstPlay: YearRecapMoment | null
  returnPlay: YearRecapMoment | null
}

export interface YearRecapMoment {
  track: Track
  playedAt: number
  previousAt: number | null
}

export interface YearRecapTopGenre {
  genre: string
  listenedSec: number
  plays: number
  uniqueTracks: number
  sharePct: number
}

export interface StatsSummary {
  totalMinutes: number
  plays: number
  uniqueArtists: number
  avgCompletionPct: number
}

export interface TopTrackItem {
  track: Track
  playCount: number
}

/** Bounded library data used to render the Home shelves. */
export interface HomePageData {
  total: number
  mixLibrary: Track[]
  topTracks: TopTrackItem[]
  played: Track[]
  dormantTracks: Track[]
  likedTracks: Track[]
  likesPlaylist: Playlist | null
  featuredPlaylists: Playlist[]
  hasPlaylistHistory: boolean
}

export interface TopArtistItem {
  artist: Artist
  playCount: number
}

export type AnalyticsPeriod = 'today' | '7d' | '30d' | 'all'

export interface AnalyticsData {
  summary: StatsSummary
  topTracks: TopTrackItem[]
  topArtists: TopArtistItem[]
  recent: HistoryEntry[]
}

export interface CoversCacheInfo {
  path: string
  totalBytes: number
  fileCount: number
}

/** A local file removed from the library. Keyed by path so it survives a rescan. */
export interface HiddenTrack {
  path: string
  title: string | null
  addedAt: number
}

export type FavoriteKind = 'playlist' | 'artist' | 'album'

export interface FavoriteOrderEntry {
  kind: FavoriteKind
  refId: number
}

/**
 * The lyrics the user pinned to a track. `sourceArtist`/`sourceTitle` are what was
 * searched for, which need not match the track's own tags - pinning another song's
 * lyrics is the point. Lives apart from the automatic cache so a rescan cannot
 * clobber it.
 */
export interface LyricsOverride {
  provider: string
  sourceArtist: string | null
  sourceTitle: string | null
  lrc: string
  offsetMs: number
  updatedAt: number
  /** False means only the saved editor version exists; automatic lyrics remain active. */
  isActive?: boolean
  editedVersion?: LyricsEditedVersion | null
  editorDocument?: LyricsEditorDocument | null
}

export interface LyricsEditedVersion {
  provider: string
  sourceArtist: string | null
  sourceTitle: string | null
  lrc: string
  offsetMs: number
  updatedAt: number
}

export interface LrclibPublishRequest {
  trackName: string
  artistName: string
  albumName: string
  duration: number
  plainLyrics?: string
  syncedLyrics?: string
  lyricsfile?: string
}

export interface PlaylistPlayStat {
  playlistId: number
  playCount: number
  lastPlayedAt: number
}

/** One selectable lyrics result returned by the online-provider search. */
export interface OnlineLyricsCandidateData {
  provider: string
  plain: string | null
  syncedLrc: string | null
  id: number | null
  trackName: string | null
  artistName: string | null
  albumName: string | null
  duration: number | null
  instrumental: boolean | null
  copyright?: string | null
}

export interface DailyMinutes {
  date: string
  minutes: number
}
