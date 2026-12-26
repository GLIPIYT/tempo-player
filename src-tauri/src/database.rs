use std::collections::{HashMap, HashSet};
use std::fs;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::types::Value;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension};
use unicode_normalization::UnicodeNormalization;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryTotals {
    pub track_count: i64,
    pub artist_count: i64,
    pub duration_sec: i64,
    pub local_count: i64,
    pub youtube_count: i64,
    pub soundcloud_count: i64,
    pub local_bytes: i64,
    pub youtube_bytes: i64,
}

/// What the library already knows about a YouTube track.
#[derive(Debug, Clone)]
pub struct KnownYtTrack {
    pub artist: Option<String>,
    pub album: Option<String>,
    pub duration_ms: Option<i64>,
}

/// A local or downloaded audio row whose bytes can be identified independently
/// of its current path.
#[derive(Debug, Clone)]
pub struct RegisteredAudioIdentity {
    pub id: i64,
    pub path: String,
    pub source: String,
    pub file_size: i64,
    pub file_mtime_ns: i64,
    pub sha256: Option<String>,
    pub hash_file_size: Option<i64>,
    pub hash_file_mtime_ns: Option<i64>,
}

#[derive(Debug, Clone)]
pub struct IndexedAudioFile {
    pub path: String,
    pub file_name: String,
    pub file_size: i64,
    pub file_mtime_ns: i64,
    pub sha256: String,
}

use crate::models::{
    Album, AlbumDetail, AnalyticsData, Artist, ArtistDetail, FavoriteOrderEntry, FileStamp,
    HiddenTrack, HistoryEntryDto, LibraryElementKind, LibraryFolder, ListeningPeriodBucket,
    ListeningPeriodStats, ListeningPeriodTopArtist, ListeningPeriodTopTrack, LyricsEditedVersion,
    LyricsEditorDocument, LyricsOverride,
    OriginalPictureSnapshot, OriginalTrackMetadataSnapshot, Playlist, PlaylistPlayStat,
    PlaylistTrack, SearchResults, StatsSummary, TopArtistItem, TopTrackItem, Track, TrackInput,
    TrackMetadataOriginal,
};

#[derive(Debug, Clone)]
pub struct MetadataEditTarget {
    pub path: String,
    pub library_folder_path: String,
    pub track: Track,
    pub artist_name: Option<String>,
    pub album_title: Option<String>,
    pub album_artist_name: Option<String>,
    pub file_mtime_ns: i64,
}

#[derive(Debug, Clone)]
pub struct MetadataDbUpdate {
    pub title: String,
    pub artist_id: Option<i64>,
    pub album_id: Option<i64>,
    pub artist_name: Option<String>,
    pub album_title: Option<String>,
    pub album_artist_name: Option<String>,
    pub track_number: Option<i64>,
    pub disc_number: Option<i64>,
    pub year: Option<i64>,
    pub genre: Option<String>,
    pub cover_path: Option<String>,
    pub file_size: i64,
    pub modified_at: i64,
    pub modified_at_ns: i64,
    /// Explicit entity assignment survives rescans even when audio tags cannot
    /// express an artistless album relationship.
    pub preserve_entity_assignment: bool,
    /// Resolve selected IDs or create/reuse entities from the staged tag names.
    pub resolve_entities: bool,
    /// Clear the saved original tags only after a successful restore.
    pub clear_original_snapshot: bool,
}

#[derive(Debug, Clone)]
pub struct PendingMetadataFileEdit {
    pub track_id: i64,
    pub path: String,
    pub stage_path: String,
    pub backup_path: String,
    pub committed: bool,
    pub source_stamp: (u64, u128),
    pub stage_stamp: (u64, u128),
}

const TRACK_COLUMNS: &str =
    "t.id, t.path, t.title, t.artist_id, COALESCE(a.name, t.artist_name), t.album_id, al.title, t.track_number, \
     t.disc_number, t.duration_sec, t.year, t.genre, t.cover_path, t.file_size, t.modified_at, \
     t.added_at, t.source, t.external_id, t.last_played_at, t.play_count, t.skip_count, \
     tl.gain_db, tl.peak_db";

/// How many columns TRACK_COLUMNS selects. Anything a query appends after it
/// starts at this index - use this rather than a literal, so adding a column
/// here cannot silently shift a caller onto the wrong field.
const TRACK_COLUMN_COUNT: usize = 23;

pub(crate) const TRACK_FROM: &str =
    "tracks t LEFT JOIN artists a ON a.id = t.artist_id LEFT JOIN albums al ON al.id = t.album_id \
     LEFT JOIN track_loudness tl ON tl.track_id = t.id";

const HISTORY_TRACKS_FROM: &str = "listening_history h \
     JOIN tracks t ON t.id = h.track_id \
     LEFT JOIN artists a ON a.id = t.artist_id \
     LEFT JOIN albums al ON al.id = t.album_id \
     LEFT JOIN track_loudness tl ON tl.track_id = t.id";

const TRACK_SEARCH_PRED: &str = r"(t.folder_id IS NOT NULL OR (t.source <> 'local' AND t.cached_at IS NOT NULL)) AND replace(t.search_text, 'ё', 'е') LIKE ?1 ESCAPE '\'";

const TRACK_EXACT_TARGET: usize = 25;
const CATALOG_EXACT_TARGET: usize = 15;
const TRACK_CANDIDATE_LIMIT: i64 = 20000;
const SEARCH_MIN_COVERAGE: f64 = 0.5;
const LISTENING_PERIOD_MAX_BUCKETS: usize = 32;
const LISTENING_PERIOD_MAX_SPAN_SECS: i64 = 32 * 24 * 60 * 60;
// Unix seconds from 1970 through the first second of year 10000. This allows
// ordinary historical/future calendar ranges while rejecting malformed input.
const LISTENING_PERIOD_MAX_TIMESTAMP: i64 = 253_402_300_800;

const ALBUM_COLUMNS: &str =
    "al.id, al.title, al.artist_id, ar.name, al.year, al.cover_path, \
     (SELECT COUNT(*) FROM tracks tc WHERE tc.album_id = al.id)";

const ALBUM_ORDER: &str = "al.title COLLATE NOCASE, al.id";

const ARTIST_COLUMNS: &str =
    "ar.id, ar.name, (SELECT COUNT(*) FROM albums ac WHERE ac.artist_id = ar.id), \
     (SELECT COUNT(*) FROM tracks tk WHERE tk.artist_id = ar.id), ar.image_path";

const PLAYLIST_COLUMNS: &str =
    "p.id, p.name, p.created_at, p.updated_at, \
     (SELECT COUNT(*) FROM playlist_tracks pc WHERE pc.playlist_id = p.id), \
     p.pinned, p.pin_order, p.is_likes, \
     COALESCE(p.custom_cover_path, (SELECT tc.cover_path FROM playlist_tracks ptc \
      JOIN tracks tc ON tc.id = ptc.track_id \
      WHERE ptc.playlist_id = p.id AND tc.cover_path IS NOT NULL \
      ORDER BY ptc.added_at DESC, ptc.id DESC LIMIT 1))";

pub(crate) const PLAYLIST_VISIBLE_PRED: &str =
    "t.folder_id IS NOT NULL OR (t.source <> 'local' AND t.cached_at IS NOT NULL)";

const FOLDER_COLUMNS: &str =
    "f.id, f.path, f.enabled, f.added_at, \
     (SELECT COUNT(*) FROM tracks tf WHERE tf.folder_id = f.id)";

const MIGRATION_1: &str = r#"
CREATE TABLE IF NOT EXISTS library_folders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    path TEXT NOT NULL UNIQUE,
    enabled INTEGER NOT NULL DEFAULT 1,
    added_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS artists (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE
);
CREATE TABLE IF NOT EXISTS albums (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL COLLATE NOCASE,
    artist_id INTEGER REFERENCES artists(id) ON DELETE SET NULL,
    year INTEGER,
    cover_path TEXT,
    UNIQUE(title COLLATE NOCASE, artist_id)
);
CREATE TABLE IF NOT EXISTS tracks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    path TEXT NOT NULL UNIQUE,
    folder_id INTEGER REFERENCES library_folders(id) ON DELETE CASCADE,
    title TEXT NOT NULL DEFAULT '',
    artist_id INTEGER REFERENCES artists(id) ON DELETE SET NULL,
    album_id INTEGER REFERENCES albums(id) ON DELETE SET NULL,
    track_number INTEGER,
    disc_number INTEGER,
    duration_sec REAL,
    year INTEGER,
    genre TEXT,
    cover_path TEXT,
    file_size INTEGER NOT NULL DEFAULT 0,
    modified_at INTEGER NOT NULL DEFAULT 0,
    added_at INTEGER NOT NULL,
    source TEXT NOT NULL DEFAULT 'local',
    external_id TEXT,
    last_played_at INTEGER,
    play_count INTEGER NOT NULL DEFAULT 0,
    skip_count INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS playlists (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS playlist_tracks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
    track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    added_at INTEGER NOT NULL,
    UNIQUE(playlist_id, position)
);
CREATE TABLE IF NOT EXISTS listening_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    played_at INTEGER NOT NULL,
    start_sec REAL,
    listened_sec REAL,
    completed INTEGER NOT NULL DEFAULT 0,
    skipped INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_tracks_album ON tracks(album_id);
CREATE INDEX IF NOT EXISTS idx_tracks_artist ON tracks(artist_id);
CREATE INDEX IF NOT EXISTS idx_tracks_folder ON tracks(folder_id);
CREATE INDEX IF NOT EXISTS idx_tracks_added ON tracks(added_at);
CREATE INDEX IF NOT EXISTS idx_tracks_title ON tracks(title);
CREATE INDEX IF NOT EXISTS idx_playlist_tracks ON playlist_tracks(playlist_id, position);
"#;

const MIGRATION_2: &str = r#"
CREATE TABLE app_settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
ALTER TABLE playlists ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
ALTER TABLE playlists ADD COLUMN pin_order INTEGER;
ALTER TABLE tracks ADD COLUMN lyrics TEXT;
"#;

const MIGRATION_3: &str =
    "ALTER TABLE tracks ADD COLUMN search_text TEXT NOT NULL DEFAULT '';";

const MIGRATION_4: &str = r#"
ALTER TABLE tracks ADD COLUMN artist_name TEXT;
CREATE INDEX idx_tracks_source ON tracks(source);
"#;

const MIGRATION_5: &str = r#"
ALTER TABLE tracks ADD COLUMN cached_at INTEGER;
ALTER TABLE playlists ADD COLUMN is_likes INTEGER NOT NULL DEFAULT 0;
INSERT INTO playlists(name, created_at, updated_at, pinned, pin_order, is_likes)
SELECT 'Likes', CAST(strftime('%s', 'now') AS INTEGER), CAST(strftime('%s', 'now') AS INTEGER), 1, 0, 1
WHERE NOT EXISTS (SELECT 1 FROM playlists WHERE is_likes = 1);
"#;

const MIGRATION_6: &str = r#"
UPDATE playlists SET pin_order = pin_order + 1 WHERE pinned = 1 AND is_likes = 0;
UPDATE playlists SET pin_order = 0 WHERE is_likes = 1 AND pinned = 1;
"#;

const MIGRATION_7: &str = r#"
CREATE TABLE IF NOT EXISTS favorite_artists (
    artist_id INTEGER PRIMARY KEY REFERENCES artists(id) ON DELETE CASCADE,
    added_at INTEGER NOT NULL
);
"#;

const MIGRATION_8: &str = r#"
CREATE TABLE IF NOT EXISTS favorite_albums (
    album_id INTEGER PRIMARY KEY REFERENCES albums(id) ON DELETE CASCADE,
    added_at INTEGER NOT NULL
);
ALTER TABLE artists ADD COLUMN image_path TEXT;
"#;

const MIGRATION_9: &str = r#"
CREATE TABLE IF NOT EXISTS cover_uploads (
    cover_path TEXT PRIMARY KEY,
    url TEXT NOT NULL,
    uploaded_at INTEGER NOT NULL
);
"#;

const MIGRATION_10: &str = r#"
-- earlier uploads were full-size artwork (up to 3000x3000); discord's media
-- proxy refuses those, so drop the cache and let them re-upload downscaled
DELETE FROM cover_uploads;
"#;

const MIGRATION_11: &str = r#"
-- catbox.moe turned out to be an origin discord's media proxy often refuses to
-- fetch (measured: half the covers stuck at 502, one for over an hour), so
-- covers now live on freeimage.host. Drop the old links; each cover re-uploads
-- once on the next presence update.
DELETE FROM cover_uploads WHERE url LIKE '%catbox.moe%';
"#;

const MIGRATION_12: &str = r#"
-- One shared order for everything in the sidebar's favorites. Before this the
-- order only existed for playlists (playlists.pin_order), so with grouping off
-- the "one continuous list" was really three lists that could not be mixed.
-- Rows are deliberately NOT foreign keys: readers ignore ids they cannot
-- resolve, and set_favorites_order rewrites the table wholesale, which collects
-- stale rows on the next reorder.
CREATE TABLE IF NOT EXISTS favorite_order (
    kind TEXT NOT NULL,
    ref_id INTEGER NOT NULL,
    position INTEGER NOT NULL,
    PRIMARY KEY (kind, ref_id)
);

-- The user's pinned lyrics choice. Kept apart from tracks.lyrics (which stays
-- the automatic cache) because upsert_scanned_tracks overwrites that column
-- with `lyrics = excluded.lyrics` on every rescan.
CREATE TABLE IF NOT EXISTS track_lyrics_override (
    track_id INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    source_artist TEXT,
    source_title TEXT,
    lrc TEXT NOT NULL,
    offset_ms INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
);

-- Locally scanned files the user removed from the library. Keyed by path rather
-- than track id: the row is deleted, and the path is what the scanner sees on
-- the next pass, so the file is not silently re-added.
CREATE TABLE IF NOT EXISTS hidden_tracks (
    path TEXT PRIMARY KEY,
    title TEXT,
    added_at INTEGER NOT NULL
);

-- Seed the shared order from what the sidebar shows today, so upgrading does
-- not shuffle anyone's favorites: pinned playlists first (by pin_order), then
-- favorite artists, then favorite albums (both by added_at).
INSERT OR IGNORE INTO favorite_order(kind, ref_id, position)
SELECT 'playlist', id, ROW_NUMBER() OVER (ORDER BY pin_order, id) - 1
FROM playlists WHERE pinned = 1;

INSERT OR IGNORE INTO favorite_order(kind, ref_id, position)
SELECT 'artist', artist_id,
       (SELECT COUNT(*) FROM favorite_order)
       + ROW_NUMBER() OVER (ORDER BY added_at, artist_id) - 1
FROM favorite_artists;

INSERT OR IGNORE INTO favorite_order(kind, ref_id, position)
SELECT 'album', album_id,
       (SELECT COUNT(*) FROM favorite_order)
       + ROW_NUMBER() OVER (ORDER BY added_at, album_id) - 1
FROM favorite_albums;
"#;

const MIGRATION_13: &str = r#"
-- Loudness normalisation.
--
-- gain_db is the correction to apply to the track, positive to lift a quiet
-- one; peak_db is its peak level, which caps the boost so nothing clips. Both
-- are filled either from ReplayGain tags at scan time (free, but only present
-- on files that have been tagged) or by the background analyser, which only
-- looks at tracks that have no row here yet.
--
-- `checked` records that the analyser has been over the file, so one it cannot
-- decode is not re-attempted on every pass.
--
-- A side table rather than columns on `tracks`: migrations are replayed in
-- tests by rewinding user_version, and ALTER TABLE ADD COLUMN is not
-- idempotent, while CREATE TABLE IF NOT EXISTS is. It also keeps the hot
-- tracks table narrow for data that is derived and can be recomputed.
CREATE TABLE IF NOT EXISTS track_loudness (
    track_id INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
    gain_db REAL,
    peak_db REAL,
    checked INTEGER NOT NULL DEFAULT 0
);
"#;

const MIGRATION_14: &str = r#"
CREATE TABLE IF NOT EXISTS playlist_play_stats (
    playlist_id INTEGER PRIMARY KEY REFERENCES playlists(id) ON DELETE CASCADE,
    play_count INTEGER NOT NULL DEFAULT 0,
    last_played_at INTEGER NOT NULL
);
"#;

const MIGRATION_15: &str = r#"
-- Immutable first-edit snapshot for local audio tags. Embedded picture bytes
-- live as BLOBs here instead of in the disposable artwork cache.
CREATE TABLE IF NOT EXISTS track_metadata_original (
    track_id INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
    snapshot_json TEXT NOT NULL,
    captured_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS track_metadata_original_pictures (
    track_id INTEGER NOT NULL REFERENCES track_metadata_original(track_id) ON DELETE CASCADE,
    tag_type TEXT NOT NULL,
    position INTEGER NOT NULL,
    picture_type INTEGER NOT NULL,
    mime_type TEXT,
    description TEXT,
    data BLOB NOT NULL,
    PRIMARY KEY(track_id, tag_type, position)
);
-- A pending row makes the two filesystem renames recoverable after a crash.
-- The DB metadata update and removal of this row commit together.
CREATE TABLE IF NOT EXISTS track_metadata_edit_journal (
    track_id INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    stage_path TEXT NOT NULL,
    backup_path TEXT NOT NULL,
    source_file_size INTEGER NOT NULL,
    source_mtime_ns INTEGER NOT NULL,
    stage_file_size INTEGER NOT NULL,
    stage_mtime_ns INTEGER NOT NULL,
    committed INTEGER NOT NULL DEFAULT 0,
    snapshot_created INTEGER NOT NULL DEFAULT 0,
    started_at INTEGER NOT NULL
);
-- Distinguishes an intentional empty artist/album link from "not overridden".
-- File tags still hold their normal text values; this local relation preserves
-- the chosen library entities when tags cannot represent that exact relation.
CREATE TABLE IF NOT EXISTS track_metadata_entity_override (
    track_id INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
    artist_id INTEGER REFERENCES artists(id) ON DELETE SET NULL,
    album_id INTEGER REFERENCES albums(id) ON DELETE SET NULL
);
"#;

const MIGRATION_16: &str = r#"
-- Store editor-only line end times separately from the playback LRC projection.
CREATE TABLE IF NOT EXISTS track_lyrics_editor_documents (
    track_id INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
    document_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
"#;

const MIGRATION_17: &str = r#"
-- Nanosecond stamps prevent same-second changes from being skipped by the scanner.
ALTER TABLE tracks ADD COLUMN file_mtime_ns INTEGER NOT NULL DEFAULT 0;
-- Keep the original first-edit tags bound to the file currently managed by Tempo.
-- Each successful in-app edit advances this stamp; scans clear the snapshot if
-- another program replaces or edits the file.
CREATE TABLE IF NOT EXISTS track_metadata_original_state (
    track_id INTEGER PRIMARY KEY REFERENCES track_metadata_original(track_id) ON DELETE CASCADE,
    source_path TEXT NOT NULL,
    file_size INTEGER NOT NULL,
    file_mtime_ns INTEGER NOT NULL
);
"#;

const MIGRATION_18: &str = r#"
-- Keep the last saved editor version independent from the active lyrics source.
ALTER TABLE track_lyrics_editor_documents ADD COLUMN provider TEXT NOT NULL DEFAULT 'manual';
ALTER TABLE track_lyrics_editor_documents ADD COLUMN source_artist TEXT;
ALTER TABLE track_lyrics_editor_documents ADD COLUMN source_title TEXT;
ALTER TABLE track_lyrics_editor_documents ADD COLUMN lrc TEXT NOT NULL DEFAULT '';
ALTER TABLE track_lyrics_editor_documents ADD COLUMN offset_ms INTEGER NOT NULL DEFAULT 0;
UPDATE track_lyrics_editor_documents
SET provider = COALESCE((SELECT provider FROM track_lyrics_override WHERE track_id = track_lyrics_editor_documents.track_id), provider),
    source_artist = (SELECT source_artist FROM track_lyrics_override WHERE track_id = track_lyrics_editor_documents.track_id),
    source_title = (SELECT source_title FROM track_lyrics_override WHERE track_id = track_lyrics_editor_documents.track_id),
    lrc = COALESCE((SELECT lrc FROM track_lyrics_override WHERE track_id = track_lyrics_editor_documents.track_id), lrc),
    offset_ms = COALESCE((SELECT offset_ms FROM track_lyrics_override WHERE track_id = track_lyrics_editor_documents.track_id), offset_ms);
"#;

const MIGRATION_19: &str = r#"
-- Compact analysis JSON keeps completed empty windows as well as partial ASR
-- results. Source endpoints are keyed independently from a provider's offset.
CREATE TABLE IF NOT EXISTS lyric_audio_analysis (
    fingerprint TEXT PRIMARY KEY,
    audio_key TEXT NOT NULL,
    analysis_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_lyric_audio_analysis_key ON lyric_audio_analysis(audio_key);
"#;

const MIGRATION_20: &str = r#"
-- Automatic artwork keeps misses/backoff across restarts. An artist rename
-- makes the previous lookup stale without touching manually chosen images.
CREATE TABLE IF NOT EXISTS artist_artwork_lookup (
    artist_id INTEGER PRIMARY KEY REFERENCES artists(id) ON DELETE CASCADE,
    artist_name TEXT NOT NULL,
    status TEXT NOT NULL,
    provider_id TEXT,
    source_url TEXT,
    error TEXT,
    next_attempt_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_artist_artwork_retry ON artist_artwork_lookup(next_attempt_at);
"#;

const MIGRATION_21: &str = r#"
CREATE INDEX IF NOT EXISTS idx_history_played_at_id ON listening_history(played_at, id);
"#;

const MIGRATION_22: &str = r#"
-- Vocal AED output is independent from the Whisper/lyric analysis cache.
CREATE TABLE IF NOT EXISTS lyric_vocal_analysis (
    fingerprint TEXT PRIMARY KEY,
    audio_key TEXT NOT NULL,
    analysis_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_lyric_vocal_analysis_key ON lyric_vocal_analysis(audio_key);
"#;

const MIGRATION_23: &str = r#"
-- A missing path does not mean a library item was deleted. Keep its identity
-- and references until the same bytes are found elsewhere.
ALTER TABLE tracks ADD COLUMN missing_at INTEGER;
CREATE TABLE IF NOT EXISTS track_content_hashes (
    track_id INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
    sha256 TEXT NOT NULL,
    file_size INTEGER NOT NULL,
    file_mtime_ns INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_track_content_hashes_sha256 ON track_content_hashes(sha256, track_id);
CREATE TABLE IF NOT EXISTS audio_file_index (
    path TEXT PRIMARY KEY COLLATE NOCASE,
    file_name TEXT NOT NULL,
    file_size INTEGER NOT NULL,
    file_mtime_ns INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    indexed_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audio_file_index_hash ON audio_file_index(sha256, file_name COLLATE NOCASE, path COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_audio_file_index_name_size ON audio_file_index(file_name COLLATE NOCASE, file_size);
"#;

const MIGRATION_24: &str = "ALTER TABLE playlists ADD COLUMN custom_cover_path TEXT;";
const MIGRATION_25: &str = r#"
CREATE TABLE IF NOT EXISTS native_loudness_cache (
    cache_key TEXT PRIMARY KEY,
    gain REAL NOT NULL,
    measured_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_native_loudness_measured ON native_loudness_cache(measured_at);
"#;

// NULL marks history from before playlist attribution. Zero records a direct play.
const MIGRATION_26: &str = "ALTER TABLE listening_history ADD COLUMN playlist_id INTEGER;";
// The first development build keyed replacement metadata by path. Keep
// its references when upgrading to the ID-based marker, including on moves.
const MIGRATION_27: &str = "CREATE TABLE IF NOT EXISTS track_audio_replacement_overrides (path TEXT PRIMARY KEY, title TEXT NOT NULL);";
const MIGRATION_28: &str = r#"
CREATE TABLE IF NOT EXISTS track_audio_replacements (
    track_id INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE
);
INSERT OR IGNORE INTO track_audio_replacements(track_id)
    SELECT t.id FROM tracks t JOIN track_audio_replacement_overrides o ON o.path = t.path WHERE t.source = 'local';
DROP TABLE track_audio_replacement_overrides;
"#;

// Older versions saved the audio without a cover when SC only supplied an
// uploader picture. Recover artwork for that exact ID from the local catalog.
const MIGRATION_29: &str = r#"
WITH missing AS (
    SELECT t.id, t.external_id,
           CASE WHEN json_valid(f.data_json) THEN json_extract(f.data_json, '$.catalog.playable') END AS metadata
      FROM tracks t JOIN recommendation_features f ON f.track_key = 'soundcloud:' || t.external_id
     WHERE t.source = 'soundcloud' AND NULLIF(trim(t.cover_path), '') IS NULL
), covers AS (
    SELECT id, CASE
        WHEN json_extract(metadata, '$.artworkUrl') GLOB 'https://i[0-9].sndcdn.com/artworks-*'
            THEN json_extract(metadata, '$.artworkUrl')
        WHEN json_extract(metadata, '$.artistAvatarUrl') GLOB 'https://i[0-9].sndcdn.com/avatars-*'
            THEN json_extract(metadata, '$.artistAvatarUrl')
        END AS url
      FROM missing
     WHERE CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.id') END = external_id
)
UPDATE tracks SET cover_path = covers.url FROM covers
 WHERE tracks.id = covers.id AND covers.url IS NOT NULL;
"#;

const MIGRATIONS: &[&str] = &[
    MIGRATION_1, MIGRATION_2, MIGRATION_3, MIGRATION_4, MIGRATION_5, MIGRATION_6, MIGRATION_7,
    MIGRATION_8, MIGRATION_9, MIGRATION_10, MIGRATION_11, MIGRATION_12, MIGRATION_13,
    MIGRATION_14, MIGRATION_15, MIGRATION_16, MIGRATION_17, MIGRATION_18, MIGRATION_19,
    MIGRATION_20, crate::recommendation_store::MIGRATION,
    crate::recommendation_store::RETIREMENT_MIGRATION,
    crate::recommendation_store::IDENTITY_MIGRATION,
    crate::recommendation_store::PERSONALIZATION_MIGRATION,
    crate::recommendation_audio::AUDIO_MIGRATION,
    MIGRATION_21,
    MIGRATION_22, MIGRATION_23, MIGRATION_24,
    crate::native_audio::track_preferences::MIGRATION,
    MIGRATION_25, MIGRATION_26, MIGRATION_27, MIGRATION_28, MIGRATION_29,
];

pub struct Db {
    conn: Mutex<Connection>,
}

impl Db {
    pub fn open_at(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() && !parent.exists() {
                std::fs::create_dir_all(parent).map_err(|e| {
                    format!("failed to create database directory {}: {}", parent.display(), e)
                })?;
            }
        }
        let conn = Connection::open(path)
            .map_err(|e| format!("failed to open database {}: {}", path.display(), e))?;
        conn.pragma_update(None, "journal_mode", "WAL").map_err(db_err)?;
        conn.pragma_update(None, "foreign_keys", "ON").map_err(db_err)?;
        let db = Db { conn: Mutex::new(conn) };
        db.migrate()?;
        db.ensure_likes_playlist()?;
        db.backfill_search_text()?;
        Ok(db)
    }

    fn migrate(&self) -> Result<(), String> {
        let conn = self.lock_conn()?;
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .map_err(db_err)?;
        for (index, migration) in MIGRATIONS.iter().enumerate() {
            let target = (index + 1) as i64;
            if version < target {
                let batch = format!("BEGIN;{} PRAGMA user_version = {};COMMIT;", migration, target);
                if let Err(e) = conn.execute_batch(&batch) {
                    let _ = conn.execute_batch("ROLLBACK;");
                    return Err(format!("migration {} failed: {}", target, e));
                }
            }
        }
        Ok(())
    }

    fn lock_conn(&self) -> Result<MutexGuard<'_, Connection>, String> {
        self.conn.lock().map_err(|_| "database mutex poisoned".to_string())
    }

    fn backfill_search_text(&self) -> Result<(), String> {
        self.with_conn(|conn| {
            let pending: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM tracks WHERE search_text = '' AND title <> ''",
                    [],
                    |row| row.get(0),
                )
                .map_err(db_err)?;
            if pending > 0 {
                backfill_search_text_conn(conn)?;
            }
            Ok(())
        })
    }

    pub fn with_conn<T>(&self, f: impl FnOnce(&Connection) -> Result<T, String>) -> Result<T, String> {
        let conn = self.lock_conn()?;
        f(&conn)
    }

    pub fn lyrics_analysis_track(
        &self,
        id: Option<i64>,
        source: &str,
        source_id: Option<&str>,
    ) -> Result<Option<crate::lyric_analysis::AnalysisTrack>, String> {
        self.with_conn(|conn| {
            conn.query_row(
                "SELECT id,path,source,external_id FROM tracks WHERE (?1 IS NOT NULL AND id=?1) OR (?1 IS NULL AND source=?2 AND external_id=?3) ORDER BY id LIMIT 1",
                params![id, source, source_id], |row| Ok(crate::lyric_analysis::AnalysisTrack {
                    id: row.get(0)?, path: row.get(1)?, source: row.get(2)?, source_id: row.get(3)?,
                }),
            ).optional().map_err(db_err)
        })
    }

    pub fn lyrics_analysis_get(
        &self,
        fingerprint: &str,
    ) -> Result<Option<crate::lyric_analysis::AudioAnalysis>, String> {
        self.with_conn(|conn| {
            let json: Option<String> = conn
                .query_row(
                    "SELECT analysis_json FROM lyric_audio_analysis WHERE fingerprint=?1",
                    params![fingerprint],
                    |row| row.get(0),
                )
                .optional()
                .map_err(db_err)?;
            json.map(|json| {
                serde_json::from_str(&json)
                    .map_err(|e| format!("invalid cached audio analysis: {e}"))
            })
            .transpose()
        })
    }

    pub fn lyrics_analysis_merge(
        &self,
        identity: &crate::lyric_analysis::AudioIdentity,
        algorithm: &str,
        model: &str,
        bpm: Option<&crate::lyric_analysis::BpmEstimate>,
        fragment: Option<&crate::lyric_analysis::CompletedFragment>,
        matches: Option<&crate::lyric_analysis::CachedLyricMatches>,
    ) -> Result<crate::lyric_analysis::AudioAnalysis, String> {
        use crate::lyric_analysis::{validate_analysis, AudioAnalysis};
        self.with_conn(|conn| {
            let tx = conn.unchecked_transaction().map_err(db_err)?;
            let json: Option<String> = tx.query_row("SELECT analysis_json FROM lyric_audio_analysis WHERE fingerprint=?1", params![identity.fingerprint], |row| row.get(0)).optional().map_err(db_err)?;
            let mut analysis = match json {
                Some(json) => serde_json::from_str::<AudioAnalysis>(&json).map_err(|e| e.to_string())?,
                None => AudioAnalysis::empty(identity, algorithm, model),
            };
            validate_analysis(&analysis, identity)?;
            analysis.reset_versions(algorithm, model);
            if let Some(bpm) = bpm { analysis.bpm = Some(bpm.bpm); analysis.bpm_confidence = bpm.confidence; }
            if let Some(fragment) = fragment {
                analysis.fragments.retain(|old| old.start_sec != fragment.start_sec || old.end_sec != fragment.end_sec);
                analysis.fragments.push(fragment.clone());
                analysis.fragments.sort_by(|a, b| a.start_sec.total_cmp(&b.start_sec).then(a.end_sec.total_cmp(&b.end_sec)));
            }
            if let Some(matches) = matches {
                if let Some(old) = analysis.lyric_matches.iter_mut().find(|old| old.source_lyric_key == matches.source_lyric_key) {
                    for end in &matches.ends {
                        old.ends.retain(|old| old.line_index != end.line_index);
                        old.ends.push(end.clone());
                    }
                    old.ends.sort_by_key(|end| end.line_index);
                } else {
                    analysis.lyric_matches.push(matches.clone());
                }
            }
            validate_analysis(&analysis, identity)?;
            let json = serde_json::to_string(&analysis).map_err(|e| e.to_string())?;
            if json.len() > 2 * 1024 * 1024 { return Err("audio analysis cache exceeds its size limit".into()); }
            tx.execute("DELETE FROM lyric_audio_analysis WHERE audio_key=?1 AND fingerprint<>?2", params![identity.absolute_path, identity.fingerprint]).map_err(db_err)?;
            tx.execute("INSERT INTO lyric_audio_analysis(fingerprint,audio_key,analysis_json,updated_at) VALUES(?1,?2,?3,?4) ON CONFLICT(fingerprint) DO UPDATE SET audio_key=excluded.audio_key,analysis_json=excluded.analysis_json,updated_at=excluded.updated_at", params![identity.fingerprint, identity.absolute_path, json, now()]).map_err(db_err)?;
            tx.commit().map_err(db_err)?;
            Ok(analysis)
        })
    }

    pub fn lyrics_vocal_get(
        &self,
        fingerprint: &str,
    ) -> Result<Option<crate::vocal_analysis::VocalAnalysis>, String> {
        self.with_conn(|conn| {
            let json: Option<String> = conn
                .query_row(
                    "SELECT analysis_json FROM lyric_vocal_analysis WHERE fingerprint=?1",
                    params![fingerprint],
                    |row| row.get(0),
                )
                .optional()
                .map_err(db_err)?;
            json.map(|json| {
                if json.len() > crate::vocal_analysis::MAX_ANALYSIS_JSON_BYTES {
                    return Err("vocal analysis cache exceeds its size limit".into());
                }
                serde_json::from_str(&json)
                    .map_err(|e| format!("invalid cached vocal analysis: {e}"))
            })
            .transpose()
        })
    }

    pub fn lyrics_vocal_merge(
        &self,
        identity: &crate::lyric_analysis::AudioIdentity,
        incoming: &crate::vocal_analysis::VocalAnalysis,
    ) -> Result<crate::vocal_analysis::VocalAnalysis, String> {
        use crate::vocal_analysis::{
            validate_analysis, VocalAnalysis, ALGORITHM_VERSION, MAX_ANALYSIS_JSON_BYTES,
            MODEL_REVISION,
        };

        validate_analysis(incoming, identity)?;
        if incoming.algorithm_version != ALGORITHM_VERSION
            || incoming.model_revision != MODEL_REVISION
        {
            return Err("vocal analysis version does not match the bundled model".into());
        }

        self.with_conn(|conn| {
            let tx = conn.unchecked_transaction().map_err(db_err)?;
            let json: Option<String> = tx
                .query_row(
                    "SELECT analysis_json FROM lyric_vocal_analysis WHERE fingerprint=?1",
                    params![identity.fingerprint],
                    |row| row.get(0),
                )
                .optional()
                .map_err(db_err)?;
            let mut analysis = match json {
                Some(json) => {
                    if json.len() > MAX_ANALYSIS_JSON_BYTES {
                        return Err("vocal analysis cache exceeds its size limit".into());
                    }
                    let cached: VocalAnalysis = serde_json::from_str(&json)
                        .map_err(|e| format!("invalid cached vocal analysis: {e}"))?;
                    if cached.algorithm_version != ALGORITHM_VERSION
                        || cached.model_revision != MODEL_REVISION
                    {
                        VocalAnalysis::empty(identity)
                    } else {
                        validate_analysis(&cached, identity)?;
                        cached
                    }
                }
                None => VocalAnalysis::empty(identity),
            };

            for chunk in &incoming.chunks {
                if let Some(existing) = analysis.chunks.iter_mut().find(|existing| {
                    existing.start_sec == chunk.start_sec && existing.end_sec == chunk.end_sec
                }) {
                    *existing = chunk.clone();
                    continue;
                }
                if analysis.chunks.iter().any(|existing| {
                    chunk.start_sec < existing.end_sec && existing.start_sec < chunk.end_sec
                }) {
                    return Err("vocal analysis chunks overlap".into());
                }
                analysis.chunks.push(chunk.clone());
            }
            analysis.chunks.sort_by(|a, b| {
                a.start_sec
                    .total_cmp(&b.start_sec)
                    .then(a.end_sec.total_cmp(&b.end_sec))
            });
            validate_analysis(&analysis, identity)?;
            let json = serde_json::to_string(&analysis).map_err(|e| e.to_string())?;
            if json.len() > MAX_ANALYSIS_JSON_BYTES {
                return Err("vocal analysis cache exceeds its size limit".into());
            }
            tx.execute(
                "DELETE FROM lyric_vocal_analysis WHERE audio_key=?1 AND fingerprint<>?2",
                params![identity.absolute_path, identity.fingerprint],
            )
            .map_err(db_err)?;
            tx.execute(
                "INSERT INTO lyric_vocal_analysis(fingerprint,audio_key,analysis_json,updated_at) VALUES(?1,?2,?3,?4) ON CONFLICT(fingerprint) DO UPDATE SET audio_key=excluded.audio_key,analysis_json=excluded.analysis_json,updated_at=excluded.updated_at",
                params![identity.fingerprint, identity.absolute_path, json, now()],
            )
            .map_err(db_err)?;
            tx.commit().map_err(db_err)?;
            Ok(analysis)
        })
    }

    pub fn list_file_stamps(&self, folder_id: i64) -> Result<HashMap<String, FileStamp>, String> {
        self.with_conn(|conn| {
            let mut stmt = conn
                .prepare(
                    "SELECT path, file_size, file_mtime_ns FROM tracks WHERE folder_id = ?1 AND missing_at IS NULL",
                )
                .map_err(db_err)?;
            let mapped = stmt
                .query_map([folder_id], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        FileStamp {
                            size: row.get(1)?,
                            mtime_ns: row.get(2)?,
                        },
                    ))
                })
                .map_err(db_err)?;
            let mut stamps = HashMap::new();
            for row in mapped {
                let (path, stamp) = row.map_err(db_err)?;
                stamps.insert(path, stamp);
            }
            Ok(stamps)
        })
    }

    pub fn upsert_scanned_tracks(
        &self,
        new: &[TrackInput],
        updated: &[TrackInput],
    ) -> Result<(u32, u32), String> {
        let conn = self.lock_conn()?;
        let tx = conn.unchecked_transaction().map_err(db_err)?;
        let mut added: u32 = 0;
        let mut updated_count: u32 = 0;
        for input in new {
            upsert_track_input(&tx, input)?;
            added += 1;
        }
        for input in updated {
            upsert_track_input(&tx, input)?;
            updated_count += 1;
        }
        tx.commit().map_err(db_err)?;
        Ok((added, updated_count))
    }

    /// Rebind a local track to an imported audio copy while retaining its library identity and relations.
    pub fn replace_local_track_audio(&self, track_id: i64, old_path: &str, new_path: &str, size: i64, mtime_ns: i64, duration: Option<f64>) -> Result<(), String> {
        let conn = self.lock_conn()?;
        let tx = conn.unchecked_transaction().map_err(db_err)?;
        let occupied: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM tracks WHERE path = ?1)", params![new_path], |r| r.get(0)).map_err(db_err)?;
        if occupied { return Err("A track already uses the imported file path".into()); }
        tx.execute("INSERT OR IGNORE INTO track_audio_replacements(track_id) VALUES(?1)", params![track_id]).map_err(db_err)?;
        let changed = tx.execute(
            "UPDATE tracks SET path=?1, file_size=?2, file_mtime_ns=?3, modified_at=?4, duration_sec=?5, missing_at=NULL WHERE id=?6 AND path=?7 AND source='local' AND folder_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM track_metadata_edit_journal WHERE track_id=?6)",
            params![new_path, size, mtime_ns, mtime_ns / 1_000_000_000, duration, track_id, old_path],
        ).map_err(db_err)?;
        if changed != 1 { return Err("The local track changed before its audio could be replaced".into()); }
        let title: String = tx.query_row("SELECT title FROM tracks WHERE id=?1", params![track_id], |r| r.get(0)).map_err(db_err)?;
        tx.execute("INSERT OR REPLACE INTO hidden_tracks(path,title,added_at) VALUES(?1,?2,?3)", params![old_path, title, now()]).map_err(db_err)?;
        tx.execute("DELETE FROM track_content_hashes WHERE track_id=?1", params![track_id]).map_err(db_err)?;
        tx.execute("DELETE FROM track_loudness WHERE track_id=?1", params![track_id]).map_err(db_err)?;
        tx.execute("DELETE FROM track_metadata_original WHERE track_id=?1", params![track_id]).map_err(db_err)?;
        tx.execute("DELETE FROM lyric_audio_analysis WHERE audio_key=?1", params![old_path]).map_err(db_err)?;
        tx.execute("DELETE FROM lyric_vocal_analysis WHERE audio_key=?1", params![old_path]).map_err(db_err)?;
        tx.commit().map_err(db_err)?;
        Ok(())
    }

    pub fn delete_tracks_by_paths(&self, paths: &[String]) -> Result<u32, String> {
        if paths.is_empty() {
            return Ok(0);
        }
        // A scan may have observed the brief source-missing interval between
        // the two atomic renames. Recheck before marking the row unavailable.
        let missing_paths: Vec<&str> = paths
            .iter()
            .map(String::as_str)
            .filter(|path| !Path::new(path).exists())
            .collect();
        if missing_paths.is_empty() {
            return Ok(0);
        }
        let conn = self.lock_conn()?;
        let tx = conn.unchecked_transaction().map_err(db_err)?;
        let placeholders = (2..(missing_paths.len() + 2))
            .map(|index| format!("?{index}"))
            .collect::<Vec<_>>()
            .join(", ");
        let sql = format!(
            "UPDATE tracks SET missing_at = ?1 WHERE path IN ({}) AND missing_at IS NULL \
             AND source = 'local' AND folder_id IS NOT NULL \
             AND NOT EXISTS (SELECT 1 FROM track_metadata_edit_journal j WHERE j.track_id = tracks.id)",
            placeholders
        );
        let mut values: Vec<Value> = vec![Value::Integer(now())];
        values.extend(missing_paths.iter().map(|path| Value::Text((*path).to_owned())));
        let newly_missing = tx.execute(&sql, params_from_iter(values)).map_err(db_err)? as u32;
        tx.commit().map_err(db_err)?;
        Ok(newly_missing)
    }

    /// Paths, file stamps, and hashes for local library files and cached remote
    /// audio. Hashes are populated by the background identity indexer.
    pub fn list_registered_audio_identities(&self) -> Result<Vec<RegisteredAudioIdentity>, String> {
        self.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT t.id, t.path, t.source, t.file_size, t.file_mtime_ns, h.sha256, h.file_size, h.file_mtime_ns \
                 FROM tracks t LEFT JOIN track_content_hashes h ON h.track_id = t.id \
                 WHERE (t.source = 'local' AND t.folder_id IS NOT NULL) OR t.cached_at IS NOT NULL OR h.sha256 IS NOT NULL \
                 ORDER BY t.id",
            ).map_err(db_err)?;
            let mapped = stmt.query_map([], |row| Ok(RegisteredAudioIdentity {
                id: row.get(0)?,
                path: row.get(1)?,
                source: row.get(2)?,
                file_size: row.get(3)?,
                file_mtime_ns: row.get(4)?,
                sha256: row.get(5)?,
                hash_file_size: row.get(6)?,
                hash_file_mtime_ns: row.get(7)?,
            })).map_err(db_err)?;
            let mut rows = Vec::new();
            for row in mapped { rows.push(row.map_err(db_err)?); }
            Ok(rows)
        })
    }

    /// Save an audio-file hash only if the track still points at the exact
    /// path/stamp that was hashed. This closes races with scans and tag edits.
    pub fn remember_registered_audio_hash(
        &self,
        track_id: i64,
        path: &str,
        file_size: i64,
        file_mtime_ns: i64,
        sha256: &str,
    ) -> Result<bool, String> {
        if !is_sha256_hex(sha256) || file_size < 0 || file_mtime_ns < 0 {
            return Err("invalid audio identity hash or file stamp".into());
        }
        self.with_conn(|conn| {
            let tx = conn.unchecked_transaction().map_err(db_err)?;
            let kind: Option<String> = tx.query_row(
                "SELECT source FROM tracks WHERE id = ?1 AND path = ?2 \
                 AND ((source = 'local' AND folder_id IS NOT NULL AND file_size = ?3 AND file_mtime_ns = ?4) \
                      OR (source <> 'local' AND (cached_at IS NOT NULL OR EXISTS (SELECT 1 FROM track_content_hashes h WHERE h.track_id = tracks.id))))",
                params![track_id, path, file_size, file_mtime_ns], |row| row.get(0),
            ).optional().map_err(db_err)?;
            let exists = kind.is_some();
            if exists {
                tx.execute(
                    "INSERT INTO track_content_hashes(track_id, sha256, file_size, file_mtime_ns, updated_at) \
                     VALUES(?1, ?2, ?3, ?4, ?5) ON CONFLICT(track_id) DO UPDATE SET \
                     sha256=excluded.sha256, file_size=excluded.file_size, file_mtime_ns=excluded.file_mtime_ns, updated_at=excluded.updated_at",
                    params![track_id, sha256.to_ascii_lowercase(), file_size, file_mtime_ns, now()],
                ).map_err(db_err)?;
                if kind.as_deref() != Some("local") {
                    tx.execute(
                        "UPDATE tracks SET cached_at = COALESCE(cached_at, ?6), file_size = ?1, file_mtime_ns = ?2, modified_at = ?3 WHERE id = ?4 AND path = ?5",
                        params![file_size, file_mtime_ns, file_mtime_ns / 1_000_000_000, track_id, path, now()],
                    ).map_err(db_err)?;
                }
            }
            tx.commit().map_err(db_err)?;
            Ok(exists)
        })
    }

    /// Store a fully hashed candidate discovered outside the current library
    /// roots, so later playback recovery does not need to walk the disk again.
    pub fn index_audio_file(&self, file: &IndexedAudioFile) -> Result<(), String> {
        if !is_sha256_hex(&file.sha256) || file.file_size < 0 || file.file_mtime_ns < 0 {
            return Err("invalid indexed audio hash or file stamp".into());
        }
        self.with_conn(|conn| {
            conn.execute(
                "INSERT INTO audio_file_index(path, file_name, file_size, file_mtime_ns, sha256, indexed_at) \
                 VALUES(?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT(path) DO UPDATE SET \
                 file_name=excluded.file_name, file_size=excluded.file_size, file_mtime_ns=excluded.file_mtime_ns, \
                 sha256=excluded.sha256, indexed_at=excluded.indexed_at",
                params![file.path, file.file_name, file.file_size, file.file_mtime_ns, file.sha256.to_ascii_lowercase(), now()],
            ).map_err(db_err)?;
            Ok(())
        })
    }

    pub fn indexed_audio_file_for_stamp(
        &self,
        path: &str,
        file_size: i64,
        file_mtime_ns: i64,
    ) -> Result<Option<IndexedAudioFile>, String> {
        self.with_conn(|conn| {
            conn.query_row(
                "SELECT path, file_name, file_size, file_mtime_ns, sha256 FROM audio_file_index \
                 WHERE path = ?1 COLLATE NOCASE AND file_size = ?2 AND file_mtime_ns = ?3",
                params![path, file_size, file_mtime_ns],
                |row| Ok(IndexedAudioFile {
                    path: row.get(0)?, file_name: row.get(1)?, file_size: row.get(2)?,
                    file_mtime_ns: row.get(3)?, sha256: row.get(4)?,
                }),
            ).optional().map_err(db_err)
        })
    }

    /// List deterministic exact-hash candidates. A filename match is only a
    /// preference; it never bypasses the SHA-256 equality check.
    pub fn indexed_audio_candidates(
        &self,
        sha256: &str,
        preferred_file_name: Option<&str>,
    ) -> Result<Vec<IndexedAudioFile>, String> {
        if !is_sha256_hex(sha256) { return Ok(Vec::new()); }
        self.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT path, file_name, file_size, file_mtime_ns, sha256 FROM audio_file_index \
                 WHERE sha256 = ?1 AND NOT EXISTS (SELECT 1 FROM hidden_tracks hidden \
                   WHERE hidden.path = audio_file_index.path COLLATE NOCASE) \
                 ORDER BY CASE WHEN ?2 IS NOT NULL AND file_name = ?2 COLLATE NOCASE THEN 0 ELSE 1 END, \
                 path COLLATE NOCASE, path",
            ).map_err(db_err)?;
            let mapped = stmt.query_map(params![sha256.to_ascii_lowercase(), preferred_file_name], |row| Ok(IndexedAudioFile {
                path: row.get(0)?, file_name: row.get(1)?, file_size: row.get(2)?, file_mtime_ns: row.get(3)?, sha256: row.get(4)?,
            })).map_err(db_err)?;
            let mut files = Vec::new();
            for row in mapped { files.push(row.map_err(db_err)?); }
            Ok(files)
        })
    }

    pub fn mark_registered_audio_missing(&self, track_id: i64) -> Result<bool, String> {
        self.with_conn(|conn| {
            let changed = conn.execute(
                "UPDATE tracks SET missing_at = COALESCE(missing_at, ?1) WHERE id = ?2 \
                 AND source = 'local' AND folder_id IS NOT NULL",
                params![now(), track_id],
            ).map_err(db_err)?;
            Ok(changed > 0)
        })
    }

    pub fn has_cached_audio_identity(&self, source: &str, external_id: &str) -> Result<bool, String> {
        self.with_conn(|conn| {
            conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM tracks t WHERE t.source = ?1 AND t.external_id = ?2 \
                 AND (t.cached_at IS NOT NULL OR EXISTS (SELECT 1 FROM track_content_hashes h WHERE h.track_id = t.id)))",
                params![source, external_id],
                |row| row.get(0),
            ).map_err(db_err)
        })
    }

    /// Resolve a local/cache audio row to an indexed file with identical bytes.
    /// Supplying a provider identity instead of an id is useful when a cache
    /// entry is recreated and its row id is not retained by the caller.
    pub fn resolve_registered_audio_path(
        &self,
        track_id: Option<i64>,
        source: Option<&str>,
        external_id: Option<&str>,
    ) -> Result<Option<String>, String> {
        let identity = self.with_conn(|conn| {
            let sql = "SELECT t.id, t.path, t.source, t.file_size, t.file_mtime_ns, h.sha256, h.file_size, h.file_mtime_ns \
                       FROM tracks t LEFT JOIN track_content_hashes h ON h.track_id = t.id \
                       WHERE (?1 IS NOT NULL AND t.id = ?1) OR (?1 IS NULL AND ?2 IS NOT NULL AND ?3 IS NOT NULL AND t.source = ?2 AND t.external_id = ?3) \
                       ORDER BY t.id LIMIT 1";
            conn.query_row(sql, params![track_id, source, external_id], |row| Ok(RegisteredAudioIdentity {
                id: row.get(0)?, path: row.get(1)?, source: row.get(2)?,
                file_size: row.get(3)?, file_mtime_ns: row.get(4)?, sha256: row.get(5)?,
                hash_file_size: row.get(6)?, hash_file_mtime_ns: row.get(7)?,
            })).optional().map_err(db_err)
        })?;
        let Some(identity) = identity else { return Ok(None); };
        if Path::new(&identity.path).is_file() {
            self.with_conn(|conn| {
                conn.execute("UPDATE tracks SET missing_at = NULL WHERE id = ?1", params![identity.id]).map_err(db_err)?;
                Ok(())
            })?;
            return Ok(Some(identity.path));
        }
        let Some(sha256) = identity.sha256.filter(|_| {
            identity.hash_file_size == Some(identity.file_size)
                && identity.hash_file_mtime_ns == Some(identity.file_mtime_ns)
        }) else { return Ok(None); };
        let preferred_name = Path::new(&identity.path).file_name().and_then(|name| name.to_str());
        let candidates = self.indexed_audio_candidates(&sha256, preferred_name)?;
        for candidate in candidates {
            let candidate_path = Path::new(&candidate.path);
            let Some(stamp) = file_stamp_precise(candidate_path) else { continue; };
            if stamp != (candidate.file_size, candidate.file_mtime_ns) { continue; }
            let current_hash: Option<String> = self.with_conn(|conn| {
                conn.query_row("SELECT sha256 FROM audio_file_index WHERE path = ?1 COLLATE NOCASE AND file_size = ?2 AND file_mtime_ns = ?3",
                    params![candidate.path, candidate.file_size, candidate.file_mtime_ns], |row| row.get(0)).optional().map_err(db_err)
            })?;
            if current_hash.as_deref() != Some(sha256.as_str()) { continue; }
            if self.relink_registered_audio(identity.id, &candidate)? {
                return Ok(Some(candidate.path));
            }
        }
        Ok(None)
    }

    fn relink_registered_audio(&self, track_id: i64, file: &IndexedAudioFile) -> Result<bool, String> {
        let updated = self.with_conn(|conn| {
            let tx = conn.unchecked_transaction().map_err(db_err)?;
            let expected_hash: Option<String> = tx.query_row(
                "SELECT h.sha256 FROM tracks t JOIN track_content_hashes h ON h.track_id = t.id \
                 AND h.file_size = t.file_size AND h.file_mtime_ns = t.file_mtime_ns WHERE t.id = ?1",
                params![track_id], |row| row.get(0),
            ).optional().map_err(db_err)?.ok_or_else(|| "audio row no longer exists".to_string())?;
            if expected_hash.as_deref() != Some(file.sha256.as_str()) { return Ok(false); }
            let occupied_id: Option<i64> = tx.query_row(
                "SELECT id FROM tracks WHERE path = ?1 COLLATE NOCASE AND id <> ?2 ORDER BY id LIMIT 1",
                params![file.path, track_id], |row| row.get(0),
            ).optional().map_err(db_err)?;
            let mut destination_folder = None;
            if let Some(duplicate_id) = occupied_id {
                let (target_source, target_folder, duplicate_source, duplicate_folder, pending_edit):
                    (String, Option<i64>, String, Option<i64>, bool) = tx.query_row(
                    "SELECT target.source, target.folder_id, duplicate.source, duplicate.folder_id, \
                     EXISTS(SELECT 1 FROM track_metadata_edit_journal j WHERE j.track_id IN (target.id, duplicate.id)) \
                     FROM tracks target JOIN tracks duplicate ON duplicate.id = ?2 WHERE target.id = ?1",
                    params![track_id, duplicate_id],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
                ).optional().map_err(db_err)?.ok_or_else(|| "audio row no longer exists".to_string())?;
                // A fresh scanner row can claim a moved local or provider
                // file before the older library identity is recovered. Merge
                // only a local scan row into a valid local/provider identity.
                let merge_local_scan = duplicate_source == "local" && duplicate_folder.is_some();
                let target_is_local = target_source == "local" && target_folder.is_some();
                let target_is_cached_provider = target_source != "local" && target_folder.is_none();
                if !merge_local_scan || (!target_is_local && !target_is_cached_provider) || pending_edit {
                    tx.commit().map_err(db_err)?;
                    return Ok(false);
                }
                if target_is_local {
                    destination_folder = duplicate_folder;
                }
                merge_local_duplicate(&tx, track_id, duplicate_id)?;
            }
            let updated = tx.execute(
                "UPDATE tracks SET path = ?1, folder_id = COALESCE(?7, folder_id), cached_at = COALESCE(cached_at, ?6), \
                 file_size = ?2, file_mtime_ns = ?3, modified_at = ?4, missing_at = NULL \
                 WHERE id = ?5 AND ((source = 'local' AND folder_id IS NOT NULL) OR source <> 'local')",
                params![file.path, file.file_size, file.file_mtime_ns, file.file_mtime_ns / 1_000_000_000, track_id, now(), destination_folder],
            ).map_err(db_err)?;
            if updated > 0 {
                tx.execute(
                    "UPDATE track_content_hashes SET file_size = ?1, file_mtime_ns = ?2, updated_at = ?3 WHERE track_id = ?4 AND sha256 = ?5",
                    params![file.file_size, file.file_mtime_ns, now(), track_id, file.sha256],
                ).map_err(db_err)?;
            }
            tx.commit().map_err(db_err)?;
            Ok(updated > 0)
        })?;
        if updated {
            crate::library_identity::notify_after_relink();
        }
        Ok(updated)
    }

    /// Drops a local file out of the library without touching the file itself: the
    /// row goes away and the path is remembered, so the next scan walks past it.
    /// Returns the path so the caller can offer an undo.
    pub fn hide_track(&self, track_id: i64) -> Result<String, String> {
        let conn = self.lock_conn()?;
        let pending_edit: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM track_metadata_edit_journal WHERE track_id = ?1)",
                params![track_id],
                |row| row.get(0),
            )
            .map_err(db_err)?;
        if pending_edit {
            return Err("This track is being edited; hide it after the metadata edit finishes".into());
        }
        let (path, title) = conn
            .query_row(
                "SELECT path, title FROM tracks WHERE id = ?1 AND folder_id IS NOT NULL",
                params![track_id],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
            )
            .optional()
            .map_err(db_err)?
            .ok_or_else(|| "only local library files can be hidden".to_string())?;
        let tx = conn.unchecked_transaction().map_err(db_err)?;
        tx.execute(
            "INSERT INTO hidden_tracks(path, title, added_at) VALUES(?1, ?2, ?3) \
             ON CONFLICT(path) DO UPDATE SET title = excluded.title, added_at = excluded.added_at",
            params![path, title, now()],
        )
        .map_err(db_err)?;
        tx.execute("DELETE FROM tracks WHERE id = ?1", params![track_id])
            .map_err(db_err)?;
        prune_orphans(&tx)?;
        tx.commit().map_err(db_err)?;
        Ok(path)
    }

    /// Lifts the blacklist entry. Putting the track back is the caller's job - it
    /// needs the filesystem, which this layer does not touch.
    pub fn unhide_track(&self, path: &str) -> Result<(), String> {
        self.with_conn(|conn| {
            conn.execute(
                "DELETE FROM hidden_tracks WHERE path = ?1 COLLATE NOCASE",
                params![path],
            )
            .map_err(db_err)?;
            Ok(())
        })
    }

    pub fn list_hidden_tracks(&self) -> Result<Vec<HiddenTrack>, String> {
        self.with_conn(|conn| {
            let mut stmt = conn
                .prepare("SELECT path, title, added_at FROM hidden_tracks ORDER BY added_at DESC, path")
                .map_err(db_err)?;
            let mapped = stmt
                .query_map([], |row| {
                    Ok(HiddenTrack {
                        path: row.get(0)?,
                        title: row.get(1)?,
                        added_at: row.get(2)?,
                    })
                })
                .map_err(db_err)?;
            let mut rows = Vec::new();
            for row in mapped {
                rows.push(row.map_err(db_err)?);
            }
            Ok(rows)
        })
    }

    /// Lowercased, so the scanner can compare against a Windows path of any casing.
    pub fn list_hidden_paths(&self) -> Result<HashSet<String>, String> {
        self.with_conn(|conn| {
            let mut stmt = conn.prepare("SELECT path FROM hidden_tracks").map_err(db_err)?;
            let mapped = stmt
                .query_map([], |row| row.get::<_, String>(0))
                .map_err(db_err)?;
            let mut paths = HashSet::new();
            for row in mapped {
                paths.insert(row.map_err(db_err)?.to_lowercase());
            }
            Ok(paths)
        })
    }

    pub fn list_library_folders(&self) -> Result<Vec<LibraryFolder>, String> {
        self.with_conn(|conn| {
            let sql = format!(
                "SELECT {} FROM library_folders f ORDER BY f.added_at, f.id",
                FOLDER_COLUMNS
            );
            let mut stmt = conn.prepare(&sql).map_err(db_err)?;
            let mapped = stmt.query_map([], map_folder).map_err(db_err)?;
            let mut folders = Vec::new();
            for row in mapped {
                folders.push(row.map_err(db_err)?);
            }
            Ok(folders)
        })
    }

    pub fn add_library_folder(&self, path: &str) -> Result<LibraryFolder, String> {
        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT OR IGNORE INTO library_folders(path, enabled, added_at) VALUES(?1, 1, ?2)",
            params![path, now()],
        )
        .map_err(db_err)?;
        let sql = format!(
            "SELECT {} FROM library_folders f WHERE f.path = ?1",
            FOLDER_COLUMNS
        );
        conn.query_row(&sql, params![path], map_folder).map_err(db_err)
    }

    pub fn remove_library_folder(&self, id: i64) -> Result<(), String> {
        self.with_conn(|conn| {
            let pending_edit: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM track_metadata_edit_journal j JOIN tracks t ON t.id = j.track_id WHERE t.folder_id = ?1)",
                    params![id],
                    |row| row.get(0),
                )
                .map_err(db_err)?;
            if pending_edit {
                return Err("A track in this folder is still being edited".into());
            }
            conn.execute("DELETE FROM library_folders WHERE id = ?1", params![id])
                .map_err(db_err)?;
            Ok(())
        })
    }

    pub fn count_tracks(&self) -> Result<i64, String> {
        self.with_conn(|conn| {
            conn.query_row(
                &format!("SELECT COUNT(*) FROM tracks t WHERE {}", PLAYLIST_VISIBLE_PRED),
                [],
                |row| row.get(0),
            )
            .map_err(db_err)
        })
    }

    pub fn library_overview(&self, seed: Option<u32>) -> Result<(LibraryTotals, Vec<Track>), String> {
        self.with_conn(|conn| {
            // Read all counters from the same snapshot in one scan, regardless
            // of the current list filter or how many pages have been loaded.
            let sql = format!(
                "SELECT COUNT(*), COUNT(DISTINCT artist_id), CAST(TOTAL(duration_sec) AS INTEGER),
                        COUNT(*) FILTER (WHERE source = 'local'),
                        COUNT(*) FILTER (WHERE source = 'youtube'),
                        COUNT(*) FILTER (WHERE source = 'soundcloud'),
                        COALESCE(SUM(file_size) FILTER (WHERE source = 'local' AND missing_at IS NULL), 0),
                        COALESCE(SUM(file_size) FILTER (WHERE source = 'youtube' AND missing_at IS NULL), 0)
                   FROM tracks t WHERE {PLAYLIST_VISIBLE_PRED}"
            );
            let totals = conn.query_row(&sql, [], |row| Ok(LibraryTotals {
                track_count: row.get(0)?,
                artist_count: row.get(1)?,
                duration_sec: row.get(2)?,
                local_count: row.get(3)?,
                youtube_count: row.get(4)?,
                soundcloud_count: row.get(5)?,
                local_bytes: row.get(6)?,
                youtube_bytes: row.get(7)?,
            })).map_err(db_err)?;
            let covers = library_cover_sample(conn, seed.unwrap_or(0))?;
            Ok((totals, covers))
        })
    }

    pub fn library_tracks(
        &self,
        query: &str,
        limit: i64,
        offset: i64,
        sort: &str,
        source: &str,
        view: &str,
    ) -> Result<Vec<Track>, String> {
        self.with_conn(|conn| {
            let source_pred = match source {
                "local" => "t.source = 'local'",
                "youtube" => "t.source = 'youtube'",
                "soundcloud" => "t.source = 'soundcloud'",
                _ => "1=1",
            };
            let view_pred = match view {
                "recent" => "t.added_at >= strftime('%s','now') - 2592000",
                "popular" => "t.play_count > 0",
                "unplayed" => "t.play_count = 0",
                "likes" => "EXISTS (SELECT 1 FROM playlist_tracks pt JOIN playlists p ON p.id=pt.playlist_id WHERE pt.track_id=t.id AND p.is_likes=1)",
                _ => "1=1",
            };
            let pred = format!("({}) AND ({}) AND ({})", PLAYLIST_VISIBLE_PRED, source_pred, view_pred);
            let order = library_order(sort);
            let normalized = normalize_query(query);
            if normalized.is_empty() {
                return fetch_tracks(conn, TRACK_FROM, &pred, None, order, limit, offset);
            }

            // Apply all keyboard/transliteration variants in the same query so
            // a track matching two spellings cannot appear on different pages.
            let variants = search_query_variants(&normalized);
            let conditions = vec![r"replace(t.search_text, 'ё', 'е') LIKE ? ESCAPE '\'"; variants.len()].join(" OR ");
            let sql = format!(
                "SELECT {TRACK_COLUMNS} FROM {TRACK_FROM} WHERE {pred} AND ({conditions}) \
                 ORDER BY {order} LIMIT ? OFFSET ?"
            );
            let mut stmt = conn.prepare(&sql).map_err(db_err)?;
            let mut page = |size: i64, skip: i64| -> Result<Vec<Track>, String> {
                let args = variants.iter().map(|v| Value::Text(like_pattern(v)))
                    .chain([Value::Integer(size), Value::Integer(skip)]);
                let rows = stmt.query_map(params_from_iter(args), |row| map_track_at(row, 0)).map_err(db_err)?;
                rows.collect::<Result<Vec<_>, _>>().map_err(db_err)
            };
            let mut exact = page(limit, offset)?;
            if exact.len() == limit as usize || exact.len() >= TRACK_EXACT_TARGET {
                return Ok(exact);
            }
            if offset > 0 {
                // A short final page of a large result must not trigger fuzzy
                // matches, which would repeat tracks from earlier pages.
                let first = page(TRACK_EXACT_TARGET as i64, 0)?;
                if first.len() >= TRACK_EXACT_TARGET {
                    return Ok(exact);
                }
                exact = first;
            }
            let cap = offset.saturating_add(limit) as usize;
            let results = with_fuzzy_tracks(conn, &pred, &variants, exact, cap)?;
            Ok(results.into_iter().skip(offset as usize).take(limit as usize).collect())
        })
    }

    pub fn library_artist_plays(&self) -> Result<Vec<(i64, i64)>, String> {
        self.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT t.artist_id, COUNT(*) AS plays FROM listening_history h \
                 JOIN tracks t ON t.id=h.track_id WHERE t.artist_id IS NOT NULL \
                 GROUP BY t.artist_id ORDER BY plays DESC, t.artist_id ASC",
            ).map_err(db_err)?;
            let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?))).map_err(db_err)?;
            rows.collect::<Result<Vec<_>, _>>().map_err(db_err)
        })
    }

    #[cfg(test)]
    pub fn list_tracks(&self, query: &str, limit: i64, offset: i64) -> Result<Vec<Track>, String> {
        self.list_tracks_sorted(query, "added", limit, offset)
    }

    pub fn list_tracks_sorted(
        &self,
        query: &str,
        sort: &str,
        limit: i64,
        offset: i64,
    ) -> Result<Vec<Track>, String> {
        self.with_conn(|conn| {
            if query.is_empty() {
                let order = library_order(sort);
                fetch_tracks(conn, TRACK_FROM, PLAYLIST_VISIBLE_PRED, None, order, limit, offset)
            } else {
                search_tracks(conn, query, limit, offset)
            }
        })
    }

    pub fn search_all(&self, query: &str) -> Result<SearchResults, String> {
        self.with_conn(|conn| {
            let tracks = search_tracks(conn, query, 200, 0)?;
            let albums = search_albums(conn, query, 50)?;
            let artists = search_artists(conn, query, 50)?;
            Ok(SearchResults { tracks, albums, artists })
        })
    }

    /// Files a YouTube track in the library, under the artist and album it came
    /// from.
    ///
    /// SoundCloud tracks are filed when they are played; these were not filed
    /// at all, which is why a downloaded one played perfectly and then appeared
    /// under no artist and in no album. The names come from the search, that
    /// being the only place they exist - the downloaded file carries no tags of
    /// its own.
    /// The library row a saved YouTube collection ended up filed under.
    ///
    /// Favourites are kept against the library's own artist and album rows, not
    /// against a YouTube id, so a collection can only be favourited once it has
    /// been saved - and only if the caller can find the row it became. Hence
    /// this: the name it was filed under, looked up by the name it was saved
    /// with.
    pub fn find_yt_collection_row(
        &self,
        kind: &str,
        name: &str,
        artist: &str,
    ) -> Result<Option<i64>, String> {
        let name = name.trim();
        if name.is_empty() {
            return Ok(None);
        }
        self.with_conn(|conn| {
            let found = match kind {
                "artist" => conn
                    .query_row("SELECT id FROM artists WHERE name = ?1", params![name], |row| {
                        row.get::<_, i64>(0)
                    })
                    .optional()
                    .map_err(db_err)?,
                // An album is only unique together with its artist, so the
                // artist is part of the lookup rather than a nicety.
                _ => conn
                    .query_row(
                        "SELECT a.id FROM albums a                          LEFT JOIN artists ar ON ar.id = a.artist_id                          WHERE a.title = ?1 AND (?2 = '' OR ar.name = ?2)",
                        params![name, artist.trim()],
                        |row| row.get::<_, i64>(0),
                    )
                    .optional()
                    .map_err(db_err)?,
            };
            Ok(found)
        })
    }

    /// The artist, album and duration already stored for YouTube ids.
    ///
    /// A track that has been played once carries all of this on its row, so a
    /// second search can answer from the database rather than spending a second
    /// and a half per track asking YouTube the same question again - which is
    /// what it did on every keystroke before.
    ///
    /// Rows missing either name are left out deliberately: they were filed
    /// before the lookup worked, and treating them as known would keep the gap
    /// forever instead of filling it in.
    pub fn known_yt_tracks(&self, ids: &[String]) -> Result<HashMap<String, KnownYtTrack>, String> {
        if ids.is_empty() {
            return Ok(HashMap::new());
        }
        let placeholders = std::iter::repeat("?").take(ids.len()).collect::<Vec<_>>().join(",");
        let sql = format!(
            "SELECT t.external_id, t.artist_name, a.title, t.duration_sec \
             FROM tracks t LEFT JOIN albums a ON a.id = t.album_id \
             WHERE t.source = 'youtube' AND t.external_id IN ({placeholders})"
        );
        self.with_conn(|conn| {
            let mut statement = conn.prepare(&sql).map_err(db_err)?;
            let rows = statement
                .query_map(params_from_iter(ids.iter()), |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, Option<String>>(1)?,
                        row.get::<_, Option<String>>(2)?,
                        row.get::<_, Option<f64>>(3)?,
                    ))
                })
                .map_err(db_err)?;
            let mut found = HashMap::new();
            for row in rows {
                let (id, artist, album, duration) = row.map_err(db_err)?;
                let artist = artist.filter(|a| !a.trim().is_empty());
                if artist.is_none() || duration.unwrap_or(0.0) <= 0.0 {
                    continue;
                }
                found.insert(
                    id,
                    KnownYtTrack {
                        artist,
                        album: album.filter(|a| !a.trim().is_empty()),
                        duration_ms: duration.map(|sec| (sec * 1000.0) as i64),
                    },
                );
            }
            Ok(found)
        })
    }

    pub fn upsert_yt_track(
        &self,
        video_id: &str,
        title: &str,
        artist: &str,
        album: &str,
        duration_ms: i64,
        artwork_url: Option<&str>,
        cached_size: Option<i64>,
    ) -> Result<i64, String> {
        let artwork_url = artwork_url.filter(|url| !url.trim().is_empty());
        let path = format!("youtube://{}", video_id);
        let duration_sec = duration_ms as f64 / 1000.0;
        let search_text = build_search_text(title, artist, album, "");
        self.with_conn(|conn| {
            let existing: Option<i64> = conn.query_row(
                "SELECT id FROM tracks WHERE source = 'youtube' AND external_id = ?1 ORDER BY id LIMIT 1",
                params![video_id], |row| row.get(0),
            ).optional().map_err(db_err)?;
            let track_id = if let Some(id) = existing {
                conn.execute(
                    "UPDATE tracks SET title = ?1, artist_name = ?2, duration_sec = ?3, cover_path = COALESCE(?4, cover_path), search_text = ?5 \
                     WHERE id = ?6",
                    params![title, artist, duration_sec, artwork_url, search_text, id],
                ).map_err(db_err)?;
                id
            } else {
                conn.query_row(
                    "INSERT INTO tracks(path, folder_id, title, artist_name, duration_sec, cover_path, \
                     file_size, modified_at, added_at, source, external_id, search_text) \
                     VALUES(?1, NULL, ?2, ?3, ?4, ?5, 0, 0, ?6, 'youtube', ?7, ?8) RETURNING id",
                    params![path, title, artist, duration_sec, artwork_url, now(), video_id, search_text],
                    |row| row.get(0),
                ).map_err(db_err)?
            };

            let artist_name = artist.trim();
            let artist_id = if artist_name.is_empty() {
                None
            } else {
                Some(get_or_create_artist(conn, artist_name)?)
            };
            let album_name = album.trim();
            let album_id = match (album_name.is_empty(), artist_id) {
                (false, owner) => {
                    let id = get_or_create_album(conn, album_name, owner)?;
                    // The artwork URL is all there is for a cover, and it is
                    // what the track rows carry too.
                    if let Some(url) = artwork_url {
                        conn.execute(
                            "UPDATE albums SET cover_path = COALESCE(cover_path, ?1) WHERE id = ?2",
                            params![url, id],
                        )
                        .map_err(db_err)?;
                    }
                    Some(id)
                }
                _ => None,
            };
            conn.execute(
                "UPDATE tracks SET artist_id = ?1, album_id = ?2 WHERE id = ?3",
                params![artist_id, album_id, track_id],
            )
            .map_err(db_err)?;

            // Without this the track is filed but invisible: the library only
            // shows external tracks that are cached, which is the rule that
            // keeps streamed SoundCloud results out of it. A YouTube track has
            // always been downloaded by the time it is filed, so it belongs in
            // the library the moment it exists.
            if let Some(size) = cached_size {
                conn.execute(
                    "UPDATE tracks SET cached_at = COALESCE(cached_at, ?1), file_size = ?2                      WHERE id = ?3",
                    params![now(), size, track_id],
                )
                .map_err(db_err)?;
            }
            Ok(track_id)
        })
    }

    pub fn upsert_sc_track(
        &self,
        sc_id: &str,
        title: &str,
        artist: &str,
        duration_ms: i64,
        artwork_url: Option<&str>,
    ) -> Result<i64, String> {
        let path = format!("soundcloud://{}", sc_id);
        let duration_sec = duration_ms as f64 / 1000.0;
        let search_text = build_search_text(title, artist, "", "");
        self.with_conn(|conn| {
            let existing: Option<(i64, String, Option<String>)> = conn.query_row(
                "SELECT id, title, artist_name FROM tracks WHERE source = 'soundcloud' AND external_id = ?1 ORDER BY id LIMIT 1",
                params![sc_id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            ).optional().map_err(db_err)?;
            let (id, saved_title, saved_artist) = if let Some((id, saved_title, saved_artist)) = existing {
                conn.execute(
                    "UPDATE tracks SET \
                     title = CASE WHEN trim(?1) <> '' THEN ?1 ELSE title END, \
                     artist_name = CASE WHEN trim(?2) <> '' AND lower(trim(?2)) <> 'unknown' THEN ?2 ELSE artist_name END, \
                     duration_sec = CASE WHEN ?3 > 0 THEN ?3 ELSE duration_sec END, \
                     cover_path = CASE WHEN ?6 AND NULLIF(trim(cover_path), '') IS NOT NULL \
                         AND cover_path NOT GLOB 'https://i[0-9].sndcdn.com/avatars-*' THEN cover_path \
                         ELSE COALESCE(NULLIF(trim(?4), ''), cover_path) END WHERE id = ?5",
                    params![title, artist, duration_sec, artwork_url, id,
                        artwork_url.is_some_and(crate::soundcloud::uploaded_avatar)],
                ).map_err(db_err)?;
                let new_title = if title.trim().is_empty() { saved_title } else { title.to_string() };
                let new_artist = if artist.trim().is_empty() || artist.eq_ignore_ascii_case("unknown") { saved_artist } else { Some(artist.to_string()) };
                (id, new_title, new_artist)
            } else {
                conn.query_row(
                    "INSERT INTO tracks(path, folder_id, title, artist_name, duration_sec, cover_path, \
                     file_size, modified_at, added_at, source, external_id, search_text) \
                     VALUES(?1, NULL, ?2, ?3, ?4, ?5, 0, 0, ?6, 'soundcloud', ?7, ?8) RETURNING id, title, artist_name",
                    params![path, title, artist, duration_sec, artwork_url, now(), sc_id, search_text],
                    |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?, row.get::<_, Option<String>>(2)?)),
                ).map_err(db_err)?
            };
            let updated_search = build_search_text(&saved_title, saved_artist.as_deref().unwrap_or(""), "", "");
            conn.execute("UPDATE tracks SET search_text = ?1 WHERE id = ?2", params![updated_search, id]).map_err(db_err)?;
            Ok(id)
        })
    }

    pub fn list_albums(&self, query: &str) -> Result<Vec<Album>, String> {
        self.with_conn(|conn| {
            if query.is_empty() {
                fetch_albums(conn, "", None, ALBUM_ORDER, -1)
            } else {
                search_albums(conn, query, -1)
            }
        })
    }

    pub fn get_album_detail(&self, album_id: i64) -> Result<Option<AlbumDetail>, String> {
        self.with_conn(|conn| {
            let albums = fetch_albums(
                conn,
                "al.id = ?1",
                Some(Value::Integer(album_id)),
                "al.id",
                1,
            )?;
            match albums.into_iter().next() {
                None => Ok(None),
                Some(album) => {
                    let tracks = fetch_tracks(
                        conn,
                        TRACK_FROM,
                        "t.album_id = ?1",
                        Some(Value::Integer(album_id)),
                        "t.disc_number, t.track_number, t.title COLLATE NOCASE, t.id",
                        -1,
                        0,
                    )?;
                    Ok(Some(AlbumDetail { album, tracks }))
                }
            }
        })
    }

    pub fn list_artists(&self, query: &str) -> Result<Vec<Artist>, String> {
        self.with_conn(|conn| {
            if query.is_empty() {
                fetch_artists(conn, "", None, -1)
            } else {
                search_artists(conn, query, -1)
            }
        })
    }

    pub fn get_artist_detail(&self, artist_id: i64) -> Result<Option<ArtistDetail>, String> {
        self.with_conn(|conn| {
            let artists = fetch_artists(conn, "ar.id = ?1", Some(Value::Integer(artist_id)), 1)?;
            match artists.into_iter().next() {
                None => Ok(None),
                Some(artist) => {
                    let albums = fetch_albums(
                        conn,
                        "al.artist_id = ?1",
                        Some(Value::Integer(artist_id)),
                        "al.year DESC, al.title COLLATE NOCASE",
                        -1,
                    )?;
                    Ok(Some(ArtistDetail { artist, albums }))
                }
            }
        })
    }

    pub fn list_playlists(&self) -> Result<Vec<Playlist>, String> {
        self.with_conn(|conn| {
            let sql = format!(
                "SELECT {} FROM playlists p ORDER BY p.updated_at DESC, p.id DESC",
                PLAYLIST_COLUMNS
            );
            let mut stmt = conn.prepare(&sql).map_err(db_err)?;
            let mapped = stmt.query_map([], map_playlist).map_err(db_err)?;
            let mut playlists = Vec::new();
            for row in mapped {
                playlists.push(row.map_err(db_err)?);
            }
            Ok(playlists)
        })
    }

    /// Resolves selected library entities and confirms that the target is a
    /// local library file before any filesystem operation begins.
    pub fn metadata_edit_target(
        &self,
        track_id: i64,
        artist_id: Option<i64>,
        album_id: Option<i64>,
    ) -> Result<MetadataEditTarget, String> {
        self.with_conn(|conn| {
            let track = fetch_tracks(
                conn,
                TRACK_FROM,
                "t.id = ?1 AND t.folder_id IS NOT NULL AND t.source = 'local'",
                Some(Value::Integer(track_id)),
                "t.id",
                1,
                0,
            )?
            .into_iter()
            .next()
            .ok_or_else(|| "Only local library files can have their tags edited; remote or uncached tracks are read-only".to_string())?;

            let file_mtime_ns: i64 = conn
                .query_row(
                    "SELECT file_mtime_ns FROM tracks WHERE id = ?1",
                    params![track_id],
                    |row| row.get(0),
                )
                .map_err(db_err)?;

            let (folder_path,): (String,) = conn
                .query_row(
                    "SELECT f.path FROM tracks t JOIN library_folders f ON f.id = t.folder_id WHERE t.id = ?1",
                    params![track_id],
                    |row| Ok((row.get(0)?,)),
                )
                .map_err(db_err)?;

            let artist_name = match artist_id {
                Some(id) => Some(
                    conn.query_row("SELECT name FROM artists WHERE id = ?1", params![id], |row| row.get(0))
                        .optional()
                        .map_err(db_err)?
                        .ok_or_else(|| "Selected artist no longer exists in the library".to_string())?,
                ),
                None => None,
            };

            let (album_title, album_artist_name) = match album_id {
                Some(id) => conn
                    .query_row(
                        "SELECT al.title, ar.name FROM albums al LEFT JOIN artists ar ON ar.id = al.artist_id WHERE al.id = ?1",
                        params![id],
                        |row| Ok((Some(row.get::<_, String>(0)?), row.get::<_, Option<String>>(1)?)),
                    )
                    .optional()
                    .map_err(db_err)?
                    .ok_or_else(|| "Selected album no longer exists in the library".to_string())?,
                None => (None, None),
            };

            // The selected relation is stored on this track; do not mutate an
            // album row shared by other files to represent this assignment.
            Ok(MetadataEditTarget {
                path: track.path.clone(),
                library_folder_path: folder_path,
                track,
                artist_name,
                album_title,
                album_artist_name,
                file_mtime_ns,
            })
        })
    }

    /// Returns a cover path or URL for preview. It never downloads remote art.
    pub fn library_cover_path(
        &self,
        kind: LibraryElementKind,
        id: i64,
    ) -> Result<Option<String>, String> {
        self.with_conn(|conn| {
            let sql = match kind {
                LibraryElementKind::Track => "SELECT cover_path FROM tracks WHERE id = ?1",
                LibraryElementKind::Album => "SELECT cover_path FROM albums WHERE id = ?1",
                LibraryElementKind::Artist => "SELECT image_path FROM artists WHERE id = ?1",
                LibraryElementKind::Playlist => {
                    "SELECT COALESCE(p.custom_cover_path, (SELECT t.cover_path FROM playlist_tracks pt JOIN tracks t ON t.id = pt.track_id WHERE pt.playlist_id = p.id AND t.cover_path IS NOT NULL ORDER BY pt.added_at DESC, pt.id DESC LIMIT 1)) FROM playlists p WHERE p.id = ?1"
                }
            };
            conn.query_row(sql, params![id], |row| row.get::<_, Option<String>>(0))
                .optional()
                .map_err(db_err)?
                .ok_or_else(|| "Library item not found".to_string())
        })
    }

    /// Persist the first editable-tag snapshot and file-replacement journal in
    /// one transaction, before the source file is moved into its backup slot.
    pub fn begin_track_metadata_file_edit(
        &self,
        track_id: i64,
        path: &str,
        stage_path: &str,
        backup_path: &str,
        snapshot: &OriginalTrackMetadataSnapshot,
        source_stamp: (u64, u128),
        stage_stamp: (u64, u128),
    ) -> Result<(), String> {
        let conn = self.lock_conn()?;
        let tx = conn.unchecked_transaction().map_err(db_err)?;
        let current_file: Option<(String, i64, i64)> = tx
            .query_row(
                "SELECT path, file_size, file_mtime_ns FROM tracks WHERE id = ?1 AND folder_id IS NOT NULL AND source = 'local'",
                params![track_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .map_err(db_err)?;
        if current_file.as_ref().map(|file| file.0.as_str()) != Some(path) {
            return Err("The selected track is no longer a local library file".into());
        }
        let expected_source_size = i64::try_from(source_stamp.0)
            .map_err(|_| "source file is too large to journal")?;
        let expected_source_mtime_ns = i64::try_from(source_stamp.1)
            .map_err(|_| "source file timestamp is outside the supported range")?;
        if current_file.as_ref().is_some_and(|file| {
            file.1 != expected_source_size || file.2 != expected_source_mtime_ns
        }) {
            return Err("The library file changed while its metadata edit was being prepared".into());
        }
        let pending: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM track_metadata_edit_journal WHERE track_id = ?1)",
                params![track_id],
                |row| row.get(0),
            )
            .map_err(db_err)?;
        if pending {
            return Err("A previous metadata edit for this track still needs recovery".into());
        }

        let mut metadata_only = snapshot.clone();
        for tag in &mut metadata_only.tags {
            tag.pictures.clear();
        }
        let snapshot_json = serde_json::to_string(&metadata_only)
            .map_err(|error| format!("cannot encode the original metadata snapshot: {error}"))?;
        tx.execute(
            "INSERT OR IGNORE INTO track_metadata_original(track_id, snapshot_json, captured_at) VALUES(?1, ?2, ?3)",
            params![track_id, snapshot_json, now()],
        )
        .map_err(db_err)?;
        let snapshot_created = tx.changes() == 1;
        if snapshot_created {
            tx.execute(
                "INSERT INTO track_metadata_original_state(track_id, source_path, file_size, file_mtime_ns) VALUES(?1, ?2, ?3, ?4)",
                params![track_id, path, expected_source_size, expected_source_mtime_ns],
            )
            .map_err(db_err)?;
            for tag in &snapshot.tags {
                for picture in &tag.pictures {
                    tx.execute(
                        "INSERT INTO track_metadata_original_pictures(track_id, tag_type, position, picture_type, mime_type, description, data) VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                        params![
                            track_id,
                            picture.tag_type,
                            picture.position,
                            i64::from(picture.picture_type),
                            picture.mime_type,
                            picture.description,
                            picture.data,
                        ],
                    )
                    .map_err(db_err)?;
                }
            }
        }

        tx.execute(
            "INSERT INTO track_metadata_edit_journal(track_id, path, stage_path, backup_path, source_file_size, source_mtime_ns, stage_file_size, stage_mtime_ns, snapshot_created, started_at) VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                track_id,
                path,
                stage_path,
                backup_path,
                i64::try_from(source_stamp.0).map_err(|_| "source file is too large to journal")?,
                i64::try_from(source_stamp.1).map_err(|_| "source file timestamp is outside the supported range")?,
                i64::try_from(stage_stamp.0).map_err(|_| "staged file is too large to journal")?,
                i64::try_from(stage_stamp.1).map_err(|_| "staged file timestamp is outside the supported range")?,
                if snapshot_created { 1i64 } else { 0i64 },
                now(),
            ],
        )
        .map_err(db_err)?;
        tx.commit().map_err(db_err)
    }

    pub fn get_track_metadata_original(
        &self,
        track_id: i64,
    ) -> Result<Option<TrackMetadataOriginal>, String> {
        self.with_conn(|conn| {
            let snapshot_json: Option<String> = conn
                .query_row(
                    "SELECT o.snapshot_json FROM track_metadata_original o JOIN track_metadata_original_state s ON s.track_id = o.track_id JOIN tracks t ON t.id = o.track_id WHERE o.track_id = ?1 AND s.source_path = t.path AND s.file_size = t.file_size AND s.file_mtime_ns = t.file_mtime_ns",
                    params![track_id],
                    |row| row.get(0),
                )
                .optional()
                .map_err(db_err)?;
            snapshot_json
                .map(|json| {
                    serde_json::from_str::<OriginalTrackMetadataSnapshot>(&json)
                        .map(|snapshot| snapshot.fields)
                        .map_err(|error| format!("cannot read the original metadata snapshot: {error}"))
                })
                .transpose()
        })
    }

    pub fn load_original_track_metadata_snapshot(
        &self,
        track_id: i64,
    ) -> Result<Option<OriginalTrackMetadataSnapshot>, String> {
        self.with_conn(|conn| {
            let snapshot_json: Option<String> = conn
                .query_row(
                    "SELECT o.snapshot_json FROM track_metadata_original o JOIN track_metadata_original_state s ON s.track_id = o.track_id JOIN tracks t ON t.id = o.track_id WHERE o.track_id = ?1 AND s.source_path = t.path AND s.file_size = t.file_size AND s.file_mtime_ns = t.file_mtime_ns",
                    params![track_id],
                    |row| row.get(0),
                )
                .optional()
                .map_err(db_err)?;
            let Some(json) = snapshot_json else { return Ok(None) };
            let mut snapshot: OriginalTrackMetadataSnapshot = serde_json::from_str(&json)
                .map_err(|error| format!("cannot read the original metadata snapshot: {error}"))?;
            let mut stmt = conn
                .prepare("SELECT tag_type, position, picture_type, mime_type, description, data FROM track_metadata_original_pictures WHERE track_id = ?1 ORDER BY tag_type, position")
                .map_err(db_err)?;
            let rows = stmt
                .query_map(params![track_id], |row| {
                    Ok(OriginalPictureSnapshot {
                        tag_type: row.get(0)?,
                        position: row.get(1)?,
                        picture_type: row.get::<_, i64>(2)? as u8,
                        mime_type: row.get(3)?,
                        description: row.get(4)?,
                        data: row.get(5)?,
                    })
                })
                .map_err(db_err)?;
            let pictures = rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_err)?;
            for picture in pictures {
                let tag = snapshot
                    .tags
                    .iter_mut()
                    .find(|tag| tag.tag_type == picture.tag_type)
                    .ok_or_else(|| "the original cover refers to a missing tag snapshot".to_string())?;
                tag.pictures.push(picture);
            }
            Ok(Some(snapshot))
        })
    }

    pub fn pending_track_metadata_file_edits(&self) -> Result<Vec<PendingMetadataFileEdit>, String> {
        self.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT track_id, path, stage_path, backup_path, committed, source_file_size, source_mtime_ns, stage_file_size, stage_mtime_ns FROM track_metadata_edit_journal ORDER BY started_at, track_id",
            ).map_err(db_err)?;
            let rows = stmt.query_map([], |row| {
                let source_size: i64 = row.get(5)?;
                let source_mtime: i64 = row.get(6)?;
                let stage_size: i64 = row.get(7)?;
                let stage_mtime: i64 = row.get(8)?;
                Ok(PendingMetadataFileEdit {
                    track_id: row.get(0)?,
                    path: row.get(1)?,
                    stage_path: row.get(2)?,
                    backup_path: row.get(3)?,
                    committed: row.get::<_, i64>(4)? != 0,
                    source_stamp: (source_size as u64, source_mtime as u128),
                    stage_stamp: (stage_size as u64, stage_mtime as u128),
                })
            }).map_err(db_err)?;
            rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_err)
        })
    }

    /// Applies the edited file's parsed metadata, search index, and current
    /// file stamps while marking the journal committed in the same transaction.
    pub fn finish_track_metadata_file_edit(
        &self,
        track_id: i64,
        update: &MetadataDbUpdate,
    ) -> Result<Track, String> {
        let conn = self.lock_conn()?;
        let tx = conn.unchecked_transaction().map_err(db_err)?;
        let journal: Option<(String, i64, i64, i64)> = tx
            .query_row(
                "SELECT path, committed, stage_file_size, stage_mtime_ns FROM track_metadata_edit_journal WHERE track_id = ?1",
                params![track_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .optional()
            .map_err(db_err)?;
        let Some((path, committed, staged_size, staged_mtime_ns)) = journal else {
            return Err("The metadata edit journal was not found; the library entry was not changed".into());
        };
        if committed != 0 {
            return Err("This metadata edit was already committed".into());
        }
        if update.file_size != staged_size || update.modified_at_ns != staged_mtime_ns {
            return Err("The database update does not match the staged audio file".into());
        }
        let is_local: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM tracks WHERE id = ?1 AND path = ?2 AND folder_id IS NOT NULL AND source = 'local')",
                params![track_id, path],
                |row| row.get(0),
            )
            .map_err(db_err)?;
        if !is_local {
            return Err("The track stopped being a local library file during the edit".into());
        }

        let (artist_id, album_id) = if update.resolve_entities {
            let artist_id = match update.artist_id {
                Some(id) if tx.query_row("SELECT EXISTS(SELECT 1 FROM artists WHERE id = ?1)", params![id], |row| row.get::<_, bool>(0)).map_err(db_err)? => Some(id),
                _ => update
                    .artist_name
                    .as_deref()
                    .map(str::trim)
                    .filter(|name| !name.is_empty())
                    .map(|name| get_or_create_artist(&tx, name))
                    .transpose()?,
            };
            let album_id = match update.album_id {
                Some(id) if tx.query_row("SELECT EXISTS(SELECT 1 FROM albums WHERE id = ?1)", params![id], |row| row.get::<_, bool>(0)).map_err(db_err)? => Some(id),
                _ => match update.album_title.as_deref().map(str::trim).filter(|title| !title.is_empty()) {
                    Some(title) => {
                    let album_artist_name = update
                        .album_artist_name
                        .as_deref()
                        .map(str::trim)
                        .filter(|name| !name.is_empty())
                        .or_else(|| update.artist_name.as_deref().map(str::trim).filter(|name| !name.is_empty()));
                    let album_artist_id = album_artist_name
                        .map(str::trim)
                        .filter(|name| !name.is_empty())
                        .map(|name| get_or_create_artist(&tx, name))
                        .transpose()?;
                    Some(get_or_create_album(&tx, title, album_artist_id)?)
                    }
                    None => None,
                },
            };
            (artist_id, album_id)
        } else {
            if let Some(id) = update.artist_id {
                let exists: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM artists WHERE id = ?1)", params![id], |row| row.get(0)).map_err(db_err)?;
                if !exists { return Err("Selected artist no longer exists in the library".into()); }
            }
            if let Some(id) = update.album_id {
                let exists: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM albums WHERE id = ?1)", params![id], |row| row.get(0)).map_err(db_err)?;
                if !exists { return Err("Selected album no longer exists in the library".into()); }
            }
            (update.artist_id, update.album_id)
        };

        let artist_name = match artist_id {
            Some(id) => tx.query_row("SELECT name FROM artists WHERE id = ?1", params![id], |row| row.get::<_, String>(0)).optional().map_err(db_err)?,
            None => None,
        };
        let album_title = match album_id {
            Some(id) => tx.query_row("SELECT title FROM albums WHERE id = ?1", params![id], |row| row.get::<_, String>(0)).optional().map_err(db_err)?,
            None => None,
        };
        let search_text = build_search_text(
            &update.title,
            artist_name.as_deref().unwrap_or(""),
            album_title.as_deref().unwrap_or(""),
            update.genre.as_deref().unwrap_or(""),
        );
        let changed = tx.execute(
            "UPDATE tracks SET title = ?1, artist_id = ?2, album_id = ?3, track_number = ?4, disc_number = ?5, year = ?6, genre = ?7, cover_path = ?8, file_size = ?9, modified_at = ?10, search_text = ?11, file_mtime_ns = ?12 WHERE id = ?13 AND path = ?14 AND folder_id IS NOT NULL AND source = 'local'",
            params![update.title, artist_id, album_id, update.track_number, update.disc_number, update.year, update.genre, update.cover_path, update.file_size, update.modified_at, search_text, update.modified_at_ns, track_id, path],
        ).map_err(db_err)?;
        if changed != 1 {
            return Err("The local track disappeared before its metadata could be saved".into());
        }
        if update.preserve_entity_assignment {
            tx.execute(
                "INSERT INTO track_metadata_entity_override(track_id, artist_id, album_id) VALUES(?1, ?2, ?3) ON CONFLICT(track_id) DO UPDATE SET artist_id = excluded.artist_id, album_id = excluded.album_id",
                params![track_id, artist_id, album_id],
            ).map_err(db_err)?;
        } else {
            tx.execute("DELETE FROM track_metadata_entity_override WHERE track_id = ?1", params![track_id]).map_err(db_err)?;
        }
        if update.clear_original_snapshot {
            tx.execute(
                "DELETE FROM track_metadata_original WHERE track_id = ?1",
                params![track_id],
            )
            .map_err(db_err)?;
        } else {
            tx.execute(
                "UPDATE track_metadata_original_state SET source_path = ?1, file_size = ?2, file_mtime_ns = ?3 WHERE track_id = ?4",
                params![path, update.file_size, update.modified_at_ns, track_id],
            )
            .map_err(db_err)?;
        }
        tx.execute("UPDATE track_metadata_edit_journal SET committed = 1 WHERE track_id = ?1", params![track_id]).map_err(db_err)?;
        let updated_track = fetch_tracks(
            &tx,
            TRACK_FROM,
            "t.id = ?1",
            Some(Value::Integer(track_id)),
            "t.id",
            1,
            0,
        )?.into_iter().next().ok_or_else(|| "The updated track could not be loaded".to_string())?;
        tx.commit().map_err(db_err)?;
        Ok(updated_track)
    }

    pub fn clear_committed_track_metadata_journal(&self, track_id: i64) -> Result<(), String> {
        self.with_conn(|conn| {
            conn.execute(
                "DELETE FROM track_metadata_edit_journal WHERE track_id = ?1 AND committed = 1",
                params![track_id],
            )
            .map_err(db_err)?;
            Ok(())
        })
    }

    pub fn abort_track_metadata_file_edit(&self, track_id: i64) -> Result<(), String> {
        let conn = self.lock_conn()?;
        let tx = conn.unchecked_transaction().map_err(db_err)?;
        let snapshot_created: Option<i64> = tx
            .query_row(
                "SELECT snapshot_created FROM track_metadata_edit_journal WHERE track_id = ?1 AND committed = 0",
                params![track_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_err)?;
        tx.execute("DELETE FROM track_metadata_edit_journal WHERE track_id = ?1 AND committed = 0", params![track_id]).map_err(db_err)?;
        if snapshot_created == Some(1) {
            tx.execute("DELETE FROM track_metadata_original WHERE track_id = ?1", params![track_id]).map_err(db_err)?;
        }
        tx.commit().map_err(db_err)
    }

    pub fn list_playlist_play_stats(&self) -> Result<Vec<PlaylistPlayStat>, String> {
        self.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT playlist_id, play_count, last_played_at FROM playlist_play_stats ORDER BY play_count DESC, last_played_at DESC"
            ).map_err(db_err)?;
            let rows = stmt.query_map([], |row| Ok(PlaylistPlayStat {
                playlist_id: row.get(0)?,
                play_count: row.get(1)?,
                last_played_at: row.get(2)?,
            })).map_err(db_err)?;
            rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_err)
        })
    }

    /// Up to four distinct track covers per playlist for the compact library list.
    pub fn list_playlist_cover_previews(&self) -> Result<HashMap<i64, Vec<String>>, String> {
        self.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "WITH covers AS (\
                   SELECT pt.playlist_id, t.cover_path, MIN(pt.position) AS first_position \
                   FROM playlist_tracks pt JOIN tracks t ON t.id = pt.track_id \
                   WHERE t.cover_path IS NOT NULL AND t.cover_path <> '' \
                   GROUP BY pt.playlist_id, t.cover_path\
                 ), ranked AS (\
                   SELECT playlist_id, cover_path, \
                     ROW_NUMBER() OVER (PARTITION BY playlist_id ORDER BY first_position) AS ordinal \
                   FROM covers\
                 ) SELECT playlist_id, cover_path FROM ranked WHERE ordinal <= 4 \
                   ORDER BY playlist_id, ordinal"
            ).map_err(db_err)?;
            let rows = stmt.query_map([], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))).map_err(db_err)?;
            let mut previews: HashMap<i64, Vec<String>> = HashMap::new();
            for row in rows {
                let (playlist_id, cover_path) = row.map_err(db_err)?;
                previews.entry(playlist_id).or_default().push(cover_path);
            }
            let mut custom_stmt = conn.prepare(
                "SELECT id, custom_cover_path FROM playlists \
                 WHERE custom_cover_path IS NOT NULL AND trim(custom_cover_path) <> ''",
            ).map_err(db_err)?;
            let custom_rows = custom_stmt.query_map([], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
            }).map_err(db_err)?;
            for row in custom_rows {
                let (playlist_id, cover_path) = row.map_err(db_err)?;
                previews.insert(playlist_id, vec![cover_path]);
            }
            Ok(previews)
        })
    }

    pub fn record_playlist_start(&self, playlist_id: i64) -> Result<(), String> {
        self.with_conn(|conn| {
            conn.execute(
                "INSERT INTO playlist_play_stats (playlist_id, play_count, last_played_at) \
                 SELECT id, 1, ?2 FROM playlists WHERE id = ?1 \
                 ON CONFLICT(playlist_id) DO UPDATE SET play_count = play_count + 1, last_played_at = excluded.last_played_at",
                params![playlist_id, now()],
            ).map_err(db_err)?;
            Ok(())
        })
    }

    /// Creates or finds an artist by name, for imports that arrive without one.
    pub fn ensure_artist(&self, name: &str) -> Result<i64, String> {
        self.with_conn(|conn| get_or_create_artist(conn, name))
    }

    /// Creates or finds an album by title under an artist.
    pub fn ensure_album(&self, title: &str, artist_id: Option<i64>) -> Result<i64, String> {
        self.with_conn(|conn| get_or_create_album(conn, title, artist_id))
    }

    /// Files a SoundCloud track under an artist, and under an album when it
    /// belongs to one.
    ///
    /// `upsert_sc_track` records only the artist's *name* - a SoundCloud track
    /// is not part of the artist pages until something asks it to be, which is
    /// what an import does. The name is rewritten as well, so a track merged
    /// into a local artist is findable under the name it now belongs to.
    pub fn attach_sc_track(
        &self,
        track_id: i64,
        artist_id: i64,
        album_id: Option<i64>,
    ) -> Result<(), String> {
        self.with_conn(|conn| {
            let name: String = conn
                .query_row("SELECT name FROM artists WHERE id = ?1", params![artist_id], |r| {
                    r.get(0)
                })
                .map_err(db_err)?;
            let title: String = conn
                .query_row("SELECT title FROM tracks WHERE id = ?1", params![track_id], |r| {
                    r.get(0)
                })
                .map_err(db_err)?;
            let search_text = build_search_text(&title, &name, "", "");
            conn.execute(
                "UPDATE tracks SET artist_id = ?1, album_id = ?2, artist_name = ?3, \
                 search_text = ?4 WHERE id = ?5",
                params![artist_id, album_id, name, search_text, track_id],
            )
            .map_err(db_err)?;
            Ok(())
        })
    }

    /// Gives an album a cover once one of its tracks has one.
    ///
    /// A SoundCloud track only gains a cover when it is downloaded and its tags
    /// are read, so the album has to pick one up later rather than at import.
    pub fn fill_album_cover_for_sc(&self, sc_id: &str) -> Result<(), String> {
        self.with_conn(|conn| {
            conn.execute(
                "UPDATE albums SET cover_path = \
                 (SELECT cover_path FROM tracks t WHERE t.external_id = ?1 AND t.source = 'soundcloud') \
                 WHERE id = (SELECT album_id FROM tracks t WHERE t.external_id = ?1 AND t.source = 'soundcloud') \
                 AND cover_path IS NULL \
                 AND EXISTS (SELECT 1 FROM tracks t WHERE t.external_id = ?1 AND t.source = 'soundcloud' \
                             AND t.cover_path IS NOT NULL)",
                params![sc_id],
            )
            .map_err(db_err)?;
            Ok(())
        })
    }

    /// Creates a playlist and pins it, because one the user just made should
    /// show up in the sidebar.
    pub fn create_playlist(&self, name: &str) -> Result<Playlist, String> {
        self.create_playlist_with_cover(name, None)
    }

    /// Creates and pins a playlist with an optional user-selected cover path.
    pub fn create_playlist_with_cover(
        &self,
        name: &str,
        cover_path: Option<&str>,
    ) -> Result<Playlist, String> {
        self.create_playlist_pinned_with_cover(name, true, cover_path)
    }

    /// Creates a playlist, optionally without pinning it.
    ///
    /// `pinned: false` is for imports. A playlist copied from SoundCloud is not
    /// one the user just made, and pinning it would drop every cached playlist
    /// into favorites without anyone asking for that.
    pub fn create_playlist_pinned(&self, name: &str, pinned: bool) -> Result<Playlist, String> {
        self.create_playlist_pinned_with_cover(name, pinned, None)
    }

    fn create_playlist_pinned_with_cover(
        &self,
        name: &str,
        pinned: bool,
        cover_path: Option<&str>,
    ) -> Result<Playlist, String> {
        let cover_path = cover_path.filter(|path| !path.trim().is_empty());
        let conn = self.lock_conn()?;
        let ts = now();
        conn.execute(
            "INSERT INTO playlists(name, created_at, updated_at, pinned, pin_order, custom_cover_path) \
             VALUES(?1, ?2, ?2, ?3, \
             CASE WHEN ?3 = 1 \
                  THEN COALESCE((SELECT MAX(pin_order) + 1 FROM playlists WHERE pinned = 1), 0) \
                  ELSE NULL END, ?4)",
            params![name, ts, pinned, cover_path],
        )
        .map_err(db_err)?;
        let id = conn.last_insert_rowid();
        let pin_order: Option<i64> = conn
            .query_row("SELECT pin_order FROM playlists WHERE id = ?1", params![id], |row| {
                row.get(0)
            })
            .map_err(db_err)?;
        Ok(Playlist {
            id,
            name: name.to_string(),
            created_at: ts,
            updated_at: ts,
            track_count: Some(0),
            pinned: Some(pinned),
            pin_order,
            is_likes: Some(false),
            cover_path: cover_path.map(str::to_owned),
        })
    }

    pub fn rename_playlist(&self, id: i64, name: &str) -> Result<(), String> {
        self.with_conn(|conn| {
            conn.execute(
                "UPDATE playlists SET name = ?1, updated_at = ?2 WHERE id = ?3",
                params![name, now(), id],
            )
            .map_err(db_err)?;
            Ok(())
        })
    }

    pub fn delete_playlist(&self, id: i64) -> Result<(), String> {
        self.with_conn(|conn| {
            let deleted = conn
                .execute("DELETE FROM playlists WHERE id = ?1 AND is_likes = 0", params![id])
                .map_err(db_err)?;
            if deleted == 0 {
                let is_likes: i64 = conn
                    .query_row(
                        "SELECT COUNT(*) FROM playlists WHERE id = ?1 AND is_likes = 1",
                        params![id],
                        |row| row.get(0),
                    )
                    .map_err(db_err)?;
                if is_likes > 0 {
                    return Err("The Likes playlist cannot be deleted".to_string());
                }
            }
            Ok(())
        })
    }

    pub fn set_playlist_pinned(&self, playlist_id: i64, pinned: bool) -> Result<(), String> {
        let conn = self.lock_conn()?;
        let tx = conn.unchecked_transaction().map_err(db_err)?;
        if pinned {
            tx.execute(
                "UPDATE playlists SET pinned = 1 WHERE id = ?1",
                params![playlist_id],
            )
            .map_err(db_err)?;
            tx.execute(
                "UPDATE playlists SET pin_order = \
                 COALESCE((SELECT MAX(pin_order) + 1 FROM playlists WHERE pinned = 1 AND id != ?1), 0) \
                 WHERE id = ?1",
                params![playlist_id],
            )
            .map_err(db_err)?;
        } else {
            tx.execute(
                "UPDATE playlists SET pinned = 0, pin_order = NULL WHERE id = ?1",
                params![playlist_id],
            )
            .map_err(db_err)?;
        }
        resequence_pinned(&tx)?;
        tx.execute(
            "UPDATE playlists SET updated_at = ?1 WHERE id = ?2",
            params![now(), playlist_id],
        )
        .map_err(db_err)?;
        tx.commit().map_err(db_err)?;
        Ok(())
    }

    pub fn move_pinned_playlist(&self, playlist_id: i64, new_order: i64) -> Result<(), String> {
        let conn = self.lock_conn()?;
        let tx = conn.unchecked_transaction().map_err(db_err)?;
        let mut stmt = tx
            .prepare("SELECT id FROM playlists WHERE pinned = 1 ORDER BY pin_order, id")
            .map_err(db_err)?;
        let mapped = stmt
            .query_map([], |row| row.get::<_, i64>(0))
            .map_err(db_err)?;
        let mut ids = Vec::new();
        for row in mapped {
            ids.push(row.map_err(db_err)?);
        }
        drop(stmt);
        let current = match ids.iter().position(|id| *id == playlist_id) {
            Some(index) => index,
            None => return Ok(()),
        };
        let count = ids.len() as i64;
        let target = new_order.clamp(0, count - 1);
        if target != current as i64 {
            ids.remove(current);
            ids.insert(target as usize, playlist_id);
            for (index, id) in ids.iter().enumerate() {
                tx.execute(
                    "UPDATE playlists SET pin_order = ?1 WHERE id = ?2",
                    params![index as i64, id],
                )
                .map_err(db_err)?;
            }
        }
        tx.commit().map_err(db_err)?;
        Ok(())
    }

    /// The sidebar's one order for playlists, artists and albums together. Entries
    /// whose target has since been deleted or unfavorited are left in - the sidebar
    /// resolves against its own lists and ignores what it cannot find.
    pub fn list_favorites_order(&self) -> Result<Vec<FavoriteOrderEntry>, String> {
        self.with_conn(|conn| {
            let mut stmt = conn
                .prepare("SELECT kind, ref_id FROM favorite_order ORDER BY position, kind, ref_id")
                .map_err(db_err)?;
            let mapped = stmt
                .query_map([], |row| {
                    Ok(FavoriteOrderEntry {
                        kind: row.get(0)?,
                        ref_id: row.get(1)?,
                    })
                })
                .map_err(db_err)?;
            let mut out = Vec::new();
            for row in mapped {
                out.push(row.map_err(db_err)?);
            }
            Ok(out)
        })
    }

    /// Replaces the whole order with what the client sent. Rewriting wholesale is
    /// what collects rows for favorites that no longer exist, and it means the
    /// client never has to describe a move - it just sends the sequence it drew.
    /// `playlists.pin_order` is re-synced to the playlist subsequence so the
    /// `Playlist` DTO cannot contradict this table.
    pub fn set_favorites_order(&self, items: &[FavoriteOrderEntry]) -> Result<(), String> {
        let conn = self.lock_conn()?;
        let tx = conn.unchecked_transaction().map_err(db_err)?;
        tx.execute("DELETE FROM favorite_order", []).map_err(db_err)?;
        let mut position = 0i64;
        let mut seen: HashSet<(String, i64)> = HashSet::new();
        let mut playlist_ids: Vec<i64> = Vec::new();
        for item in items {
            let kind = item.kind.as_str();
            if !matches!(kind, "playlist" | "artist" | "album") {
                return Err(format!("unknown favorite kind: {}", kind));
            }
            // A duplicate would hit the primary key; dropping it keeps a buggy or
            // stale client from failing the whole reorder.
            if !seen.insert((item.kind.clone(), item.ref_id)) {
                continue;
            }
            tx.execute(
                "INSERT INTO favorite_order(kind, ref_id, position) VALUES(?1, ?2, ?3)",
                params![kind, item.ref_id, position],
            )
            .map_err(db_err)?;
            if kind == "playlist" {
                playlist_ids.push(item.ref_id);
            }
            position += 1;
        }
        for (index, id) in playlist_ids.iter().enumerate() {
            tx.execute(
                "UPDATE playlists SET pin_order = ?1 WHERE id = ?2 AND pinned = 1",
                params![index as i64, id],
            )
            .map_err(db_err)?;
        }
        // A pinned playlist the client did not mention still needs a pin_order that
        // does not collide with the block just written, so it lands after them - the
        // same place the sidebar puts unknown entries.
        let mut stmt = tx
            .prepare("SELECT id FROM playlists WHERE pinned = 1 ORDER BY pin_order, id")
            .map_err(db_err)?;
        let mapped = stmt
            .query_map([], |row| row.get::<_, i64>(0))
            .map_err(db_err)?;
        let mut trailing = Vec::new();
        for row in mapped {
            let id = row.map_err(db_err)?;
            if !playlist_ids.contains(&id) {
                trailing.push(id);
            }
        }
        drop(stmt);
        for (offset, id) in trailing.iter().enumerate() {
            tx.execute(
                "UPDATE playlists SET pin_order = ?1 WHERE id = ?2",
                params![(playlist_ids.len() + offset) as i64, id],
            )
            .map_err(db_err)?;
        }
        tx.commit().map_err(db_err)?;
        Ok(())
    }

    fn ensure_likes_playlist(&self) -> Result<(), String> {
        self.with_conn(|conn| {
            let exists: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM playlists WHERE is_likes = 1",
                    [],
                    |row| row.get(0),
                )
                .map_err(db_err)?;
            if exists == 0 {
                let ts = now();
                conn.execute(
                    "INSERT INTO playlists(name, created_at, updated_at, pinned, pin_order, is_likes) \
                     VALUES('Likes', ?1, ?1, 1, 0, 1)",
                    params![ts],
                )
                .map_err(db_err)?;
            }
            Ok(())
        })
    }

    fn likes_playlist_id(conn: &Connection) -> Result<Option<i64>, String> {
        conn.query_row("SELECT id FROM playlists WHERE is_likes = 1", [], |row| row.get(0))
            .optional()
            .map_err(db_err)
    }

    pub fn like_track(&self, track_id: i64) -> Result<bool, String> {
        let conn = self.lock_conn()?;
        let tx = conn.unchecked_transaction().map_err(db_err)?;
        let likes_id: i64 = Self::likes_playlist_id(&tx)?
            .ok_or_else(|| "likes playlist is missing".to_string())?;
        let exists: i64 = tx
            .query_row(
                "SELECT COUNT(*) FROM playlist_tracks WHERE playlist_id = ?1 AND track_id = ?2",
                params![likes_id, track_id],
                |row| row.get(0),
            )
            .map_err(db_err)?;
        let added = exists == 0;
        if added {
            tx.execute(
                "INSERT INTO playlist_tracks(playlist_id, track_id, position, added_at) \
                 VALUES(?1, ?2, COALESCE((SELECT MAX(position) + 1 FROM playlist_tracks WHERE playlist_id = ?1), 0), ?3)",
                params![likes_id, track_id, now()],
            )
            .map_err(db_err)?;
            tx.execute(
                "UPDATE playlists SET updated_at = ?1 WHERE id = ?2",
                params![now(), likes_id],
            )
            .map_err(db_err)?;
        }
        tx.commit().map_err(db_err)?;
        Ok(added)
    }

    pub fn unlike_track(&self, track_id: i64) -> Result<bool, String> {
        let conn = self.lock_conn()?;
        let tx = conn.unchecked_transaction().map_err(db_err)?;
        let likes_id: i64 = Self::likes_playlist_id(&tx)?
            .ok_or_else(|| "likes playlist is missing".to_string())?;
        let deleted = tx
            .execute(
                "DELETE FROM playlist_tracks WHERE id = \
                 (SELECT id FROM playlist_tracks WHERE playlist_id = ?1 AND track_id = ?2 \
                 ORDER BY position LIMIT 1)",
                params![likes_id, track_id],
            )
            .map_err(db_err)?;
        if deleted > 0 {
            renumber_playlist(&tx, likes_id)?;
            tx.execute(
                "UPDATE playlists SET updated_at = ?1 WHERE id = ?2",
                params![now(), likes_id],
            )
            .map_err(db_err)?;
        }
        tx.commit().map_err(db_err)?;
        Ok(deleted > 0)
    }

    pub fn list_liked_track_ids(&self) -> Result<Vec<i64>, String> {
        self.with_conn(|conn| {
            let mut stmt = conn
                .prepare(
                    "SELECT pt.track_id FROM playlist_tracks pt \
                     JOIN playlists p ON p.id = pt.playlist_id \
                     WHERE p.is_likes = 1 ORDER BY pt.position",
                )
                .map_err(db_err)?;
            let mapped = stmt.query_map([], |row| row.get::<_, i64>(0)).map_err(db_err)?;
            let mut ids = Vec::new();
            for row in mapped {
                ids.push(row.map_err(db_err)?);
            }
            Ok(ids)
        })
    }

    pub fn get_top_tracks(&self, limit: i64) -> Result<Vec<TopTrackItem>, String> {
        self.with_conn(|conn| fetch_top_tracks(conn, None, limit))
    }

    /// Read the bounded library data used by the Home shelves under one DB lock.
    /// This avoids shipping whole history and liked playlists to the frontend.
    pub fn get_home_page_data(&self) -> Result<crate::models::HomePageData, String> {
        self.with_conn(|conn| {
            let total = conn
                .query_row(
                    &format!("SELECT COUNT(*) FROM tracks t WHERE {}", PLAYLIST_VISIBLE_PRED),
                    [],
                    |row| row.get(0),
                )
                .map_err(db_err)?;
            let mix_library = fetch_tracks(
                conn,
                TRACK_FROM,
                PLAYLIST_VISIBLE_PRED,
                None,
                "t.added_at DESC, t.id DESC",
                300,
                0,
            )?;
            let top_tracks = fetch_top_tracks(conn, None, 40)?;
            let cutoff = now().saturating_sub(30 * 86400);
            let recent_sql = format!(
                "WITH recent AS (
                    SELECT track_id, MAX(played_at) AS last_played
                    FROM listening_history WHERE played_at >= ?1
                    GROUP BY track_id ORDER BY last_played DESC, track_id DESC LIMIT 32
                 )
                 SELECT {} FROM {} JOIN recent r ON r.track_id = t.id
                 ORDER BY r.last_played DESC, t.id DESC",
                TRACK_COLUMNS, TRACK_FROM
            );
            let mut recent_stmt = conn.prepare(&recent_sql).map_err(db_err)?;
            let played = recent_stmt
                .query_map(params![cutoff], |row| map_track_at(row, 0))
                .map_err(db_err)?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(db_err)?;

            let dormant_sql = format!(
                "SELECT {} FROM {} WHERE t.last_played_at IS NOT NULL \
                 AND t.last_played_at <= ?1 \
                 AND (t.folder_id IS NOT NULL OR (t.source <> 'local' AND t.cached_at IS NOT NULL)) \
                 ORDER BY t.last_played_at ASC, t.id ASC LIMIT 24",
                TRACK_COLUMNS, TRACK_FROM
            );
            let mut dormant_stmt = conn.prepare(&dormant_sql).map_err(db_err)?;
            let dormant_tracks = dormant_stmt
                .query_map(params![cutoff], |row| map_track_at(row, 0))
                .map_err(db_err)?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(db_err)?;

            let likes_playlist_sql = format!(
                "SELECT {} FROM playlists p WHERE p.is_likes = 1 \
                 ORDER BY p.updated_at DESC, p.id DESC LIMIT 1",
                PLAYLIST_COLUMNS
            );
            let likes_playlist = conn
                .query_row(&likes_playlist_sql, [], map_playlist)
                .optional()
                .map_err(db_err)?;
            let liked_tracks = if let Some(playlist) = &likes_playlist {
                let liked_sql = format!(
                    "SELECT {} FROM playlist_tracks pt \
                     JOIN tracks t ON t.id = pt.track_id \
                     LEFT JOIN artists a ON a.id = t.artist_id \
                     LEFT JOIN albums al ON al.id = t.album_id \
                     LEFT JOIN track_loudness tl ON tl.track_id = t.id \
                     WHERE pt.playlist_id = ?1 \
                     ORDER BY pt.position DESC, pt.id DESC LIMIT 24",
                    TRACK_COLUMNS
                );
                let mut liked_stmt = conn.prepare(&liked_sql).map_err(db_err)?;
                let liked_rows = liked_stmt
                    .query_map(params![playlist.id], |row| map_track_at(row, 0))
                    .map_err(db_err)?;
                liked_rows
                    .collect::<rusqlite::Result<Vec<_>>>()
                    .map_err(db_err)?
            } else {
                Vec::new()
            };

            let has_playlist_history: bool = conn
                .query_row(
                    "SELECT EXISTS( \
                       SELECT 1 FROM playlists p \
                       JOIN playlist_play_stats s ON s.playlist_id = p.id \
                       WHERE p.is_likes = 0 \
                         AND EXISTS (SELECT 1 FROM playlist_tracks pt WHERE pt.playlist_id = p.id) \
                     )",
                    [],
                    |row| row.get(0),
                )
                .map_err(db_err)?;
            let featured_sql = format!(
                "SELECT {} FROM playlists p \
                 LEFT JOIN playlist_play_stats s ON s.playlist_id = p.id \
                 WHERE p.is_likes = 0 \
                   AND EXISTS (SELECT 1 FROM playlist_tracks pt WHERE pt.playlist_id = p.id) \
                 ORDER BY \
                   CASE WHEN ?1 THEN COALESCE(s.play_count, 0) END DESC, \
                   CASE WHEN ?1 THEN COALESCE(s.last_played_at, 0) END DESC, \
                   CASE WHEN NOT ?1 THEN p.pinned END DESC, \
                   p.updated_at DESC, p.id DESC LIMIT 6",
                PLAYLIST_COLUMNS
            );
            let mut featured_stmt = conn.prepare(&featured_sql).map_err(db_err)?;
            let featured_playlists = featured_stmt
                .query_map(params![has_playlist_history], map_playlist)
                .map_err(db_err)?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(db_err)?;

            Ok(crate::models::HomePageData {
                total,
                mix_library,
                top_tracks,
                played,
                dormant_tracks,
                liked_tracks,
                likes_playlist,
                featured_playlists,
                has_playlist_history,
            })
        })
    }

    pub fn get_dormant_tracks(&self, before_secs: i64, limit: i64) -> Result<Vec<Track>, String> {
        self.with_conn(|conn| {
            let sql = format!(
                "SELECT {} FROM {} WHERE t.last_played_at IS NOT NULL \
                 AND t.last_played_at <= ?1 \
                 AND (t.folder_id IS NOT NULL OR (t.source <> 'local' AND t.cached_at IS NOT NULL)) \
                 ORDER BY t.last_played_at ASC, t.id ASC LIMIT ?2",
                TRACK_COLUMNS, TRACK_FROM
            );
            let mut stmt = conn.prepare(&sql).map_err(db_err)?;
            let rows = stmt.query_map(params![before_secs, limit.max(0)], |row| map_track_at(row, 0)).map_err(db_err)?;
            rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_err)
        })
    }

    pub fn get_hour_picks(&self, limit: i64) -> Result<Vec<Track>, String> {
        self.with_conn(|conn| {
            let sql = format!(
                "SELECT {cols} FROM ( \
                     SELECT h.track_id AS tid, COUNT(*) AS plays, MAX(h.played_at) AS last_play \
                     FROM listening_history h \
                     WHERE (CAST(strftime('%H', h.played_at, 'unixepoch', 'localtime') AS INTEGER) \
                            - CAST(strftime('%H', 'now', 'localtime') AS INTEGER) + 24) % 24 IN (23, 0, 1) \
                     GROUP BY h.track_id \
                     ORDER BY plays DESC, last_play DESC \
                     LIMIT {lim} \
                 ) picks \
                 JOIN tracks t ON t.id = picks.tid \
                 LEFT JOIN artists a ON a.id = t.artist_id \
                 LEFT JOIN albums al ON al.id = t.album_id \
                 LEFT JOIN track_loudness tl ON tl.track_id = t.id \
                 ORDER BY picks.plays DESC, picks.last_play DESC",
                cols = TRACK_COLUMNS,
                lim = limit,
            );
            let mut stmt = conn.prepare(&sql).map_err(db_err)?;
            let mapped = stmt
                .query_map([], |row| map_track_at(row, 0))
                .map_err(db_err)?;
            let mut tracks = Vec::new();
            for row in mapped {
                tracks.push(row.map_err(db_err)?);
            }
            Ok(tracks)
        })
    }

    /// One pass over narrow columns, including older files outside the Home
    /// window. Only hydrate possible matches; the client checks version,
    /// artist and duration before using any of them.
    pub fn get_flow_matches(&self, titles: &[String], sc_ids: &[String]) -> Result<Vec<Track>, String> {
        fn key(title: &str) -> String {
            normalize_search_text(title).chars().filter(|c| c.is_alphanumeric()).collect()
        }
        let wanted: HashSet<_> = titles.iter().take(400).map(|s| key(s)).filter(|s| !s.is_empty()).collect();
        let ids: HashSet<_> = sc_ids.iter().take(160).map(String::as_str).collect();
        if wanted.is_empty() && ids.is_empty() {
            return Ok(Vec::new());
        }
        self.with_conn(|conn| {
            let sql = format!(
                "SELECT t.id, t.title, CASE WHEN t.source = 'soundcloud' THEN t.external_id END \
                 FROM tracks t WHERE {PLAYLIST_VISIBLE_PRED}"
            );
            let mut stmt = conn.prepare(&sql).map_err(db_err)?;
            let mut rows = stmt.query([]).map_err(db_err)?;
            let mut matches = Vec::new();
            while let Some(row) = rows.next().map_err(db_err)? {
                let title = row.get_ref(1).map_err(db_err)?.as_str().unwrap_or_default();
                let external = row.get_ref(2).map_err(db_err)?.as_str().ok();
                if external.is_some_and(|id| ids.contains(id))
                    || wanted.contains(&key(title))
                    || title.split_once(" - ").is_some_and(|(_, rest)| wanted.contains(&key(rest)))
                {
                    matches.push(row.get(0).map_err(db_err)?);
                    if matches.len() == 320 {
                        break;
                    }
                }
            }
            tracks_by_ids(conn, &matches)
        })
    }

    pub fn get_tracks_by_ids(&self, ids: &[i64]) -> Result<Vec<Track>, String> {
        self.with_conn(|conn| tracks_by_ids(conn, ids))
    }

    pub fn mark_sc_cached(&self, external_id: &str, size: i64) -> Result<(), String> {
        self.with_conn(|conn| {
            conn.execute(
                "UPDATE tracks SET cached_at = COALESCE(cached_at, ?1), file_size = ?2 \
                 WHERE source <> 'local' AND external_id = ?3",
                params![now(), size, external_id],
            )
            .map_err(db_err)?;
            Ok(())
        })
    }

    /// Register the actual file behind a downloaded provider row. The real path
    /// lets playback recover a cache file after it is moved out of Tempo's cache
    /// directory. A new path invalidates any old digest until it is rehashed.
    pub fn mark_cached_audio_path(
        &self,
        source: &str,
        external_id: &str,
        path: &Path,
    ) -> Result<bool, String> {
        if !matches!(source, "soundcloud" | "youtube") {
            return Err("unsupported cached audio source".into());
        }
        let Some((file_size, file_mtime_ns)) = file_stamp_precise(path) else {
            return Ok(false);
        };
        let path = path.to_string_lossy().into_owned();
        self.with_conn(|conn| {
            let tx = conn.unchecked_transaction().map_err(db_err)?;
            let row: Option<(i64, String)> = tx.query_row(
                "SELECT id, path FROM tracks WHERE source = ?1 AND external_id = ?2",
                params![source, external_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            ).optional().map_err(db_err)?;
            let Some((track_id, old_path)) = row else {
                tx.commit().map_err(db_err)?;
                return Ok(false);
            };
            if !old_path.eq_ignore_ascii_case(&path) {
                tx.execute("DELETE FROM track_content_hashes WHERE track_id = ?1", params![track_id]).map_err(db_err)?;
            }
            tx.execute(
                "UPDATE tracks SET path = ?1, cached_at = COALESCE(cached_at, ?2), file_size = ?3, \
                 file_mtime_ns = ?4, modified_at = ?5, missing_at = NULL WHERE id = ?6",
                params![path, now(), file_size, file_mtime_ns, file_mtime_ns / 1_000_000_000, track_id],
            ).map_err(db_err)?;
            tx.commit().map_err(db_err)?;
            Ok(true)
        })
    }

    /// Pulls album/artist/year/genre from the cached file's tags and links the
    /// SoundCloud row into the normal albums and artists catalogs. Returns false
    /// when the row is gone or the file has no readable tags.
    pub fn enrich_sc_track_from_tags(
        &self,
        external_id: &str,
        file: &Path,
        covers_dir: &Path,
    ) -> Result<bool, String> {
        let meta = match crate::metadata::read_metadata(file, covers_dir) {
            Ok(meta) => meta,
            Err(_) => return Ok(false),
        };
        self.with_conn(|conn| {
            let track_id: Option<i64> = conn
                .query_row(
                    "SELECT id FROM tracks WHERE source = 'soundcloud' AND external_id = ?1",
                    params![external_id],
                    |row| row.get(0),
                )
                .optional()
                .map_err(db_err)?;
            let Some(track_id) = track_id else { return Ok(false) };

            let tag_artist = meta.artist.as_deref().map(str::trim).filter(|s| !s.is_empty());
            let artist_id = match tag_artist {
                Some(name) => Some(get_or_create_artist(conn, name)?),
                None => None,
            };
            let tag_album = meta.album.as_deref().map(str::trim).filter(|s| !s.is_empty());
            let album_id = match tag_album {
                Some(title) => {
                    let album_artist = meta
                        .album_artist
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .or(tag_artist);
                    let album_artist_id = match album_artist {
                        Some(name) => Some(get_or_create_artist(conn, name)?),
                        None => artist_id,
                    };
                    let album_id = get_or_create_album(conn, title, album_artist_id)?;
                    if let Some(cover) = &meta.cover_path {
                        conn.execute(
                            "UPDATE albums SET cover_path = ?1 WHERE id = ?2 AND cover_path IS NULL",
                            params![cover, album_id],
                        )
                        .map_err(db_err)?;
                    } else {
                        // no embedded art in the file - fall back to the track's
                        // SoundCloud artwork so the album still has a cover
                        conn.execute(
                            "UPDATE albums SET cover_path = \
                             COALESCE(cover_path, (SELECT cover_path FROM tracks WHERE id = ?1)) \
                             WHERE id = ?2 AND cover_path IS NULL",
                            params![track_id, album_id],
                        )
                        .map_err(db_err)?;
                    }
                    Some(album_id)
                }
                None => None,
            };
            let new_search_text = build_search_text(
                meta.title.as_deref().unwrap_or(""),
                tag_artist.unwrap_or(""),
                tag_album.unwrap_or(""),
                meta.genre.as_deref().unwrap_or(""),
            );
            conn.execute(
                "UPDATE tracks SET \
                 title = CASE WHEN ?2 <> '' THEN ?2 ELSE title END, \
                 artist_id = COALESCE(?3, artist_id), \
                 album_id = COALESCE(?4, album_id), \
                 track_number = COALESCE(?5, track_number), \
                 disc_number = COALESCE(?6, disc_number), \
                 duration_sec = COALESCE(?7, duration_sec), \
                 year = COALESCE(?8, year), \
                 genre = COALESCE(?9, genre), \
                 search_text = CASE WHEN ?11 <> '' THEN ?11 ELSE search_text END, \
                 cover_path = COALESCE(cover_path, ?10) \
                 WHERE id = ?1",
                params![
                    track_id,
                    meta.title.as_deref().unwrap_or(""),
                    artist_id,
                    album_id,
                    meta.track_number,
                    meta.disc_number,
                    meta.duration_sec,
                    meta.year,
                    meta.genre,
                    meta.cover_path,
                    new_search_text,
                ],
            )
            .map_err(db_err)?;
            Ok(true)
        })
    }

    pub fn mark_sc_uncached(&self, external_id: &str) -> Result<(), String> {
        self.with_conn(|conn| {
            conn.execute(
                "UPDATE tracks SET cached_at = NULL \
                 WHERE source = 'soundcloud' AND external_id = ?1",
                params![external_id],
            )
            .map_err(db_err)?;
            Ok(())
        })
    }

    pub fn cached_sc_tracks_oldest_first(&self) -> Result<Vec<String>, String> {
        self.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT external_id FROM tracks \
                 WHERE source = 'soundcloud' AND cached_at IS NOT NULL AND external_id IS NOT NULL \
                 AND id NOT IN (SELECT track_id FROM playlist_tracks) \
                 ORDER BY COALESCE(last_played_at, cached_at, 0) ASC, id ASC",
            ).map_err(db_err)?;
            let rows = stmt.query_map([], |row| row.get::<_, String>(0)).map_err(db_err)?;
            rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_err)
        })
    }

    /// Syncs `cached_at` flags with the actual cache directory contents, imports
    /// orphan cache files that have no track row yet, removes duplicate local rows
    /// created by the old "add the cache folder as a library folder" workaround,
    /// and enriches cached rows with file tags. Returns the number of tracks
    /// currently backed by a file.
    pub fn reconcile_sc_cache(&self, cache_dir: &Path, covers_dir: &Path) -> Result<u32, String> {
        let mut cached_files: Vec<(String, std::path::PathBuf)> = Vec::new();
        self.with_conn(|conn| {
            let mut stmt = conn
                .prepare("SELECT id, external_id, path, cached_at FROM tracks WHERE source = 'soundcloud'")
                .map_err(db_err)?;
            let mapped = stmt
                .query_map([], |row| Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, Option<i64>>(3)?,
                )))
                .map_err(db_err)?;
            let mut rows: Vec<(i64, Option<String>, String, Option<i64>)> = Vec::new();
            for row in mapped {
                rows.push(row.map_err(db_err)?);
            }
            drop(stmt);
            let tx = conn.unchecked_transaction().map_err(db_err)?;
            for (id, external_id, stored_path, cached_at) in rows {
                let Some(external_id) = external_id else { continue };
                let file = crate::soundcloud_store::find_cached_file(cache_dir, &external_id)
                    .or_else(|| Path::new(&stored_path).is_file().then(|| PathBuf::from(&stored_path)));
                if let Some(file) = file {
                    let stamp = file_stamp_precise(&file).unwrap_or((0, 0));
                    if !stored_path.eq_ignore_ascii_case(&file.to_string_lossy()) {
                        tx.execute("DELETE FROM track_content_hashes WHERE track_id = ?1", params![id])
                            .map_err(db_err)?;
                    }
                    tx.execute(
                        "DELETE FROM tracks WHERE source = 'local' AND path = ?1 COLLATE NOCASE",
                        params![file.to_string_lossy()],
                    )
                    .map_err(db_err)?;
                    tx.execute(
                        "UPDATE tracks SET path = ?1, cached_at = COALESCE(cached_at, ?2), file_size = ?3, \
                         file_mtime_ns = ?4, modified_at = ?5, missing_at = NULL WHERE id = ?6",
                        params![file.to_string_lossy(), now(), stamp.0, stamp.1, stamp.1 / 1_000_000_000, id],
                    )
                    .map_err(db_err)?;
                    cached_files.push((external_id, file));
                } else if cached_at.is_some() {
                    tx.execute(
                        "UPDATE tracks SET cached_at = NULL WHERE id = ?1 AND cached_at IS NOT NULL",
                        params![id],
                    )
                    .map_err(db_err)?;
                }
            }
            tx.commit().map_err(db_err)?;
            Ok(())
        })?;

        // orphan files: cached on disk but no soundcloud row (e.g. downloaded by
        // playback before the row existed). Import them so every cached track is
        // visible in the library.
        if let Ok(entries) = std::fs::read_dir(cache_dir) {
            let known: HashSet<String> = cached_files.iter().map(|(id, _)| id.clone()).collect();
            for entry in entries.flatten() {
                let path = entry.path();
                if !crate::soundcloud_store::is_cached_audio_file(&path) {
                    continue;
                }
                let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                    continue;
                };
                if stem.is_empty() || !stem.bytes().all(|byte| byte.is_ascii_digit()) {
                    continue;
                }
                if known.contains(stem) {
                    continue;
                }
                let exists: i64 = self.with_conn(|conn| {
                    conn.query_row(
                        "SELECT COUNT(*) FROM tracks WHERE source = 'soundcloud' AND external_id = ?1",
                        params![stem],
                        |row| row.get(0),
                    )
                    .map_err(db_err)
                })?;
                if exists > 0 {
                    continue;
                }
                let size = std::fs::metadata(&path).map(|m| m.len() as i64).unwrap_or(0);
                self.upsert_sc_track(stem, stem, "", 0, None)?;
                self.mark_sc_cached(stem, size)?;
                cached_files.push((stem.to_string(), path));
            }
        }

        let cached = cached_files.len() as u32;
        for (external_id, file) in &cached_files {
            let _ = self.enrich_sc_track_from_tags(external_id, file, covers_dir);
        }
        self.link_cached_sc_tracks_to_artists()?;
        Ok(cached)
    }

    /// Older stream-playback rows kept the SoundCloud uploader only in
    /// `artist_name`. Once a cache file exists, make those artists discoverable
    /// on the Artists page without overriding artist links from file tags.
    fn link_cached_sc_tracks_to_artists(&self) -> Result<(), String> {
        self.with_conn(|conn| {
            let unlinked = {
                let mut stmt = conn
                    .prepare(
                        "SELECT id, title, artist_name FROM tracks \
                         WHERE source = 'soundcloud' AND cached_at IS NOT NULL \
                           AND artist_id IS NULL AND trim(COALESCE(artist_name, '')) <> '' \
                           AND lower(trim(artist_name)) <> 'unknown'",
                    )
                    .map_err(db_err)?;
                let rows = stmt
                    .query_map([], |row| {
                        Ok((
                            row.get::<_, i64>(0)?,
                            row.get::<_, String>(1)?,
                            row.get::<_, String>(2)?,
                        ))
                    })
                    .map_err(db_err)?;
                rows.collect::<Result<Vec<_>, _>>().map_err(db_err)?
            };

            for (track_id, title, artist_name) in unlinked {
                let artist_id = get_or_create_artist(conn, &artist_name)?;
                let search_text = build_search_text(&title, &artist_name, "", "");
                conn.execute(
                    "UPDATE tracks SET artist_id = ?1, search_text = ?2 \
                     WHERE id = ?3 AND artist_id IS NULL",
                    params![artist_id, search_text, track_id],
                )
                .map_err(db_err)?;
            }
            Ok(())
        })
    }

    pub fn get_artist_tracks(&self, artist_id: i64) -> Result<Vec<Track>, String> {
        self.with_conn(|conn| {
            fetch_tracks(
                conn,
                TRACK_FROM,
                "t.artist_id = ?1",
                Some(Value::Integer(artist_id)),
                "t.album_id, t.disc_number, t.track_number, t.title COLLATE NOCASE, t.id",
                -1,
                0,
            )
        })
    }

    pub fn find_track_id_by_path(&self, path: &str) -> Result<Option<i64>, String> {
        self.with_conn(|conn| {
            conn.query_row(
                "SELECT id FROM tracks WHERE path = ?1 COLLATE NOCASE LIMIT 1",
                params![path],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_err)
        })
    }

    pub fn get_daily_minutes(&self, days: i64) -> Result<Vec<crate::models::DailyMinutes>, String> {
        self.with_conn(|conn| {
            let since = now() - days * 86_400;
            let mut stmt = conn
                .prepare(
                    "SELECT date(h.played_at, 'unixepoch', 'localtime') AS d, \
                     COALESCE(SUM(CASE WHEN h.listened_sec >= 0 AND h.listened_sec <= 1.7976931348623157e308 \
                         THEN h.listened_sec ELSE 0 END), 0) / 60.0 \
                     FROM listening_history h JOIN tracks t ON t.id = h.track_id WHERE h.played_at >= ?1 \
                     GROUP BY d ORDER BY d",
                )
                .map_err(db_err)?;
            let mapped = stmt
                .query_map(params![since], |row| {
                    let minutes = row.get::<_, f64>(1)?;
                    Ok(crate::models::DailyMinutes {
                        date: row.get(0)?,
                        minutes: if minutes.is_finite() { minutes.max(0.0) } else { f64::MAX / 60.0 },
                    })
                })
                .map_err(db_err)?;
            let mut out = Vec::new();
            for row in mapped {
                out.push(row.map_err(db_err)?);
            }
            Ok(out)
        })
    }

    pub fn toggle_favorite_artist(&self, artist_id: i64) -> Result<bool, String> {
        self.with_conn(|conn| {
            let removed = conn
                .execute(
                    "DELETE FROM favorite_artists WHERE artist_id = ?1",
                    params![artist_id],
                )
                .map_err(db_err)?;
            if removed > 0 {
                return Ok(false);
            }
            let exists: i64 = conn
                .query_row("SELECT COUNT(*) FROM artists WHERE id = ?1", params![artist_id], |row| row.get(0))
                .map_err(db_err)?;
            if exists == 0 {
                return Err("artist not found".to_string());
            }
            conn.execute(
                "INSERT OR IGNORE INTO favorite_artists(artist_id, added_at) VALUES(?1, ?2)",
                params![artist_id, now()],
            )
            .map_err(db_err)?;
            Ok(true)
        })
    }

    pub fn list_favorite_artists(&self) -> Result<Vec<Artist>, String> {
        self.with_conn(|conn| {
            let sql = format!(
                "SELECT {} FROM favorite_artists fa JOIN artists ar ON ar.id = fa.artist_id \
                 ORDER BY fa.added_at, ar.id",
                ARTIST_COLUMNS
            );
            let mut stmt = conn.prepare(&sql).map_err(db_err)?;
            let mapped = stmt.query_map([], map_artist).map_err(db_err)?;
            let mut out = Vec::new();
            for row in mapped {
                out.push(row.map_err(db_err)?);
            }
            Ok(out)
        })
    }

    pub fn is_favorite_artist(&self, artist_id: i64) -> Result<bool, String> {
        self.with_conn(|conn| {
            let count: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM favorite_artists WHERE artist_id = ?1",
                    params![artist_id],
                    |row| row.get(0),
                )
                .map_err(db_err)?;
            Ok(count > 0)
        })
    }

    pub fn set_artist_image(&self, artist_id: i64, image_path: Option<&str>) -> Result<(), String> {
        self.with_conn(|conn| {
            let updated = conn
                .execute(
                    "UPDATE artists SET image_path = ?1 WHERE id = ?2",
                    params![image_path, artist_id],
                )
                .map_err(db_err)?;
            if updated == 0 {
                return Err("artist not found".to_string());
            }
            Ok(())
        })
    }

    /// True when the artist has no saved image yet. SoundCloud avatars are
    /// provider artwork and must never replace an image chosen by the user.
    pub fn artist_image_is_missing(&self, artist_id: i64) -> Result<bool, String> {
        self.with_conn(|conn| {
            conn.query_row(
                "SELECT image_path IS NULL OR trim(image_path) = '' FROM artists WHERE id = ?1",
                params![artist_id],
                |row| row.get(0),
            )
            .map_err(db_err)
        })
    }

    /// Fills an empty image slot without racing over a manually selected image.
    pub fn set_artist_image_if_missing(
        &self,
        artist_id: i64,
        image_path: &str,
    ) -> Result<bool, String> {
        self.with_conn(|conn| {
            let updated = conn
                .execute(
                    "UPDATE artists SET image_path = ?1 WHERE id = ?2 \
                     AND (image_path IS NULL OR trim(image_path) = '')",
                    params![image_path, artist_id],
                )
                .map_err(db_err)?;
            if updated > 0 {
                return Ok(true);
            }
            let exists: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM artists WHERE id = ?1)",
                    params![artist_id],
                    |row| row.get(0),
                )
                .map_err(db_err)?;
            if !exists {
                return Err("artist not found".to_string());
            }
            Ok(false)
        })
    }

    pub fn toggle_favorite_album(&self, album_id: i64) -> Result<bool, String> {
        self.with_conn(|conn| {
            let removed = conn
                .execute(
                    "DELETE FROM favorite_albums WHERE album_id = ?1",
                    params![album_id],
                )
                .map_err(db_err)?;
            if removed > 0 {
                return Ok(false);
            }
            let exists: i64 = conn
                .query_row("SELECT COUNT(*) FROM albums WHERE id = ?1", params![album_id], |row| {
                    row.get(0)
                })
                .map_err(db_err)?;
            if exists == 0 {
                return Err("album not found".to_string());
            }
            conn.execute(
                "INSERT OR IGNORE INTO favorite_albums(album_id, added_at) VALUES(?1, ?2)",
                params![album_id, now()],
            )
            .map_err(db_err)?;
            Ok(true)
        })
    }

    pub fn list_favorite_albums(&self) -> Result<Vec<Album>, String> {
        self.with_conn(|conn| {
            let sql = format!(
                "SELECT {} FROM favorite_albums fa \
                 JOIN albums al ON al.id = fa.album_id \
                 LEFT JOIN artists ar ON ar.id = al.artist_id \
                 ORDER BY fa.added_at, al.id",
                ALBUM_COLUMNS
            );
            let mut stmt = conn.prepare(&sql).map_err(db_err)?;
            let mapped = stmt.query_map([], map_album).map_err(db_err)?;
            let mut out = Vec::new();
            for row in mapped {
                out.push(row.map_err(db_err)?);
            }
            Ok(out)
        })
    }

    pub fn is_favorite_album(&self, album_id: i64) -> Result<bool, String> {
        self.with_conn(|conn| {
            let count: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM favorite_albums WHERE album_id = ?1",
                    params![album_id],
                    |row| row.get(0),
                )
                .map_err(db_err)?;
            Ok(count > 0)
        })
    }

    pub fn get_app_setting(&self, key: &str) -> Result<Option<String>, String> {
        self.with_conn(|conn| {
            conn.query_row(
                "SELECT value FROM app_settings WHERE key = ?1",
                params![key],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_err)
        })
    }

    pub fn set_app_setting(&self, key: &str, value: &str) -> Result<(), String> {
        self.with_conn(|conn| {
            conn.execute(
                "INSERT INTO app_settings(key, value) VALUES(?1, ?2) \
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![key, value],
            )
            .map_err(db_err)?;
            Ok(())
        })
    }

    pub fn get_track_lyrics(&self, track_id: i64) -> Result<Option<String>, String> {
        self.with_conn(|conn| {
            conn.query_row(
                "SELECT lyrics FROM tracks WHERE id = ?1",
                params![track_id],
                |row| row.get::<_, Option<String>>(0),
            )
            .or_else(|err| match err {
                rusqlite::Error::QueryReturnedNoRows => Ok(None),
                other => Err(other),
            })
            .map_err(db_err)
        })
    }

    pub fn set_track_lyrics(&self, track_id: i64, lyrics: &str) -> Result<(), String> {
        self.with_conn(|conn| {
            conn.execute(
                "UPDATE tracks SET lyrics = ?2 WHERE id = ?1",
                params![track_id, lyrics],
            )
            .map_err(db_err)?;
            Ok(())
        })
    }

    /// The lyrics the user pinned, if any. Read before the automatic cache, so a
    /// pin wins over both embedded tags and whatever the online providers return.
    pub fn get_lyrics_override(&self, track_id: i64) -> Result<Option<LyricsOverride>, String> {
        self.with_conn(|conn| {
            conn.query_row(
                "SELECT o.provider, o.source_artist, o.source_title, o.lrc, o.offset_ms, o.updated_at, \
                        d.document_json, d.provider, d.source_artist, d.source_title, d.lrc, d.offset_ms, d.updated_at \
                 FROM tracks t \
                 LEFT JOIN track_lyrics_override o ON o.track_id = t.id \
                 LEFT JOIN track_lyrics_editor_documents d ON d.track_id = t.id \
                 WHERE t.id = ?1 AND (o.track_id IS NOT NULL OR d.track_id IS NOT NULL)",
                params![track_id],
                |row| {
                    let document_json: Option<String> = row.get(6)?;
                    let editor_document = document_json
                        .map(|json| serde_json::from_str(&json).map_err(|error| {
                            rusqlite::Error::FromSqlConversionFailure(
                                6,
                                rusqlite::types::Type::Text,
                                Box::new(error),
                            )
                        }))
                        .transpose()?;
                    let active_provider: Option<String> = row.get(0)?;
                    let active_source_artist: Option<String> = row.get(1)?;
                    let active_source_title: Option<String> = row.get(2)?;
                    let active_lrc: Option<String> = row.get(3)?;
                    let active_offset_ms: Option<i64> = row.get(4)?;
                    let active_updated_at: Option<i64> = row.get(5)?;
                    let edited_provider: Option<String> = row.get(7)?;
                    let edited_source_artist: Option<String> = row.get(8)?;
                    let edited_source_title: Option<String> = row.get(9)?;
                    let edited_lrc: Option<String> = row.get(10)?;
                    let edited_offset_ms: Option<i64> = row.get(11)?;
                    let edited_updated_at: Option<i64> = row.get(12)?;
                    let is_active = active_provider.is_some();
                    let edited_version = edited_provider.map(|provider| LyricsEditedVersion {
                        provider,
                        source_artist: edited_source_artist.clone(),
                        source_title: edited_source_title.clone(),
                        lrc: edited_lrc.clone().unwrap_or_default(),
                        offset_ms: edited_offset_ms.unwrap_or(0),
                        updated_at: edited_updated_at.unwrap_or(0),
                    });
                    Ok(LyricsOverride {
                        provider: active_provider
                            .clone()
                            .or_else(|| edited_version.as_ref().map(|version| version.provider.clone()))
                            .unwrap_or_else(|| "manual".to_string()),
                        source_artist: if is_active { active_source_artist } else { edited_source_artist },
                        source_title: if is_active { active_source_title } else { edited_source_title },
                        lrc: active_lrc.or(edited_lrc).unwrap_or_default(),
                        offset_ms: active_offset_ms.or(edited_offset_ms).unwrap_or(0),
                        updated_at: active_updated_at.or(edited_updated_at).unwrap_or(0),
                        editor_document,
                        is_active,
                        edited_version,
                    })
                },
            )
            .optional()
            .map_err(db_err)
        })
    }

    /// Pins lyrics to a track. One row per track, so re-pinning replaces.
    pub fn set_lyrics_override(
        &self,
        track_id: i64,
        provider: &str,
        source_artist: Option<&str>,
        source_title: Option<&str>,
        lrc: &str,
        offset_ms: i64,
    ) -> Result<(), String> {
        let now = now();
        let conn = self.lock_conn()?;
        let tx = conn.unchecked_transaction().map_err(db_err)?;
        tx.execute(
                "INSERT INTO track_lyrics_override \
                     (track_id, provider, source_artist, source_title, lrc, offset_ms, updated_at) \
                 VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7) \
                 ON CONFLICT(track_id) DO UPDATE SET \
                     provider = excluded.provider, \
                     source_artist = excluded.source_artist, \
                     source_title = excluded.source_title, \
                     lrc = excluded.lrc, \
                     offset_ms = excluded.offset_ms, \
                     updated_at = excluded.updated_at",
                params![
                    track_id,
                    provider,
                    source_artist,
                    source_title,
                    lrc,
                    offset_ms,
                    now
                ],
            )
            .map_err(db_err)?;
        // The editor snapshot is a separate candidate and must survive provider
        // selection. Only save_lyrics_editor_document replaces that snapshot.
        tx.commit().map_err(db_err)
    }

    /// Saves the playback projection and full editor document as one transaction.
    /// End times stay in the JSON side table; `lrc` remains the existing playback
    /// contract and therefore contains only start timestamps.
    pub fn save_lyrics_editor_document(
        &self,
        track_id: i64,
        provider: &str,
        source_artist: Option<&str>,
        source_title: Option<&str>,
        lrc: &str,
        offset_ms: i64,
        document: &LyricsEditorDocument,
    ) -> Result<(), String> {
        validate_lyrics_editor_document(document, None)?;
        if provider.trim().is_empty() || lrc.trim().is_empty() {
            return Err("A lyrics source and non-empty playback lyrics are required".into());
        }
        let document_json = serde_json::to_string(document)
            .map_err(|error| format!("failed to encode lyrics editor document: {error}"))?;
        let now = now();
        let conn = self.lock_conn()?;
        let tx = conn.unchecked_transaction().map_err(db_err)?;
        let duration_sec: Option<f64> = tx
            .query_row(
                "SELECT duration_sec FROM tracks WHERE id = ?1",
                params![track_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_err)?;
        let Some(_duration_sec) = duration_sec else {
            return Err("Track not found".into());
        };
        validate_lyrics_editor_document(document, duration_sec)?;
        tx.execute(
            "INSERT INTO track_lyrics_override \
                 (track_id, provider, source_artist, source_title, lrc, offset_ms, updated_at) \
             VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7) \
             ON CONFLICT(track_id) DO UPDATE SET \
                 provider = excluded.provider, source_artist = excluded.source_artist, \
                 source_title = excluded.source_title, lrc = excluded.lrc, \
                 offset_ms = excluded.offset_ms, updated_at = excluded.updated_at",
            params![track_id, provider, source_artist, source_title, lrc, offset_ms, now],
        )
        .map_err(db_err)?;
        tx.execute(
            "INSERT INTO track_lyrics_editor_documents \
                 (track_id, document_json, updated_at, provider, source_artist, source_title, lrc, offset_ms) \
             VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8) \
             ON CONFLICT(track_id) DO UPDATE SET \
                 document_json = excluded.document_json, updated_at = excluded.updated_at, \
                 provider = excluded.provider, source_artist = excluded.source_artist, \
                 source_title = excluded.source_title, lrc = excluded.lrc, offset_ms = excluded.offset_ms",
            params![track_id, document_json, now, provider, source_artist, source_title, lrc, offset_ms],
        )
        .map_err(db_err)?;
        tx.commit().map_err(db_err)
    }

    /// Moves the pinned lyrics in time without touching the pinned text. Returns
    /// false when there is nothing pinned - the caller then has to pin first,
    /// since an offset for automatic lyrics has nowhere else to live.
    pub fn set_lyrics_override_offset(&self, track_id: i64, offset_ms: i64) -> Result<bool, String> {
        let now = now();
        self.with_conn(|conn| {
            let changed = conn
                .execute(
                    "UPDATE track_lyrics_override SET offset_ms = ?2, updated_at = ?3 \
                     WHERE track_id = ?1",
                    params![track_id, offset_ms, now],
                )
                .map_err(db_err)?;
            Ok(changed > 0)
        })
    }

    /// Back to automatic lyrics. Idempotent.
    pub fn clear_lyrics_override(&self, track_id: i64) -> Result<(), String> {
        let conn = self.lock_conn()?;
        let tx = conn.unchecked_transaction().map_err(db_err)?;
        tx.execute(
                "DELETE FROM track_lyrics_override WHERE track_id = ?1",
                params![track_id],
            )
            .map_err(db_err)?;
        tx.commit().map_err(db_err)
    }

    /// Cached public URL for a local cover previously uploaded to the image
    /// host, so a cover is uploaded only once across restarts.
    pub fn get_cover_upload(&self, cover_path: &str) -> Option<String> {
        self.with_conn(|conn| {
            conn.query_row(
                "SELECT url FROM cover_uploads WHERE cover_path = ?1",
                params![cover_path],
                |row| row.get::<_, String>(0),
            )
            .map(Some)
            .or_else(|e| match e {
                rusqlite::Error::QueryReturnedNoRows => Ok(None),
                other => Err(db_err(other)),
            })
        })
        .ok()
        .flatten()
    }

    pub fn save_cover_upload(&self, cover_path: &str, url: &str) -> Result<(), String> {
        self.with_conn(|conn| {
            conn.execute(
                "INSERT INTO cover_uploads (cover_path, url, uploaded_at) VALUES (?1, ?2, ?3)
                 ON CONFLICT(cover_path) DO UPDATE SET url = excluded.url, uploaded_at = excluded.uploaded_at",
                params![cover_path, url, std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_secs() as i64)
                    .unwrap_or(0)],
            )
            .map_err(db_err)?;
            Ok(())
        })
    }

    pub fn get_playlist_tracks(&self, playlist_id: i64) -> Result<Vec<PlaylistTrack>, String> {
        self.with_conn(|conn| {
            let sql = format!(
                "SELECT pt.position, pt.added_at, {} FROM playlist_tracks pt \
                 JOIN tracks t ON t.id = pt.track_id \
                 LEFT JOIN artists a ON a.id = t.artist_id \
                 LEFT JOIN albums al ON al.id = t.album_id \
                 LEFT JOIN track_loudness tl ON tl.track_id = t.id \
                 WHERE pt.playlist_id = ?1 ORDER BY pt.position",
                TRACK_COLUMNS
            );
            let mut stmt = conn.prepare(&sql).map_err(db_err)?;
            let mapped = stmt
                .query_map(params![playlist_id], |row| {
                    Ok(PlaylistTrack {
                        position: row.get(0)?,
                        added_at: row.get(1)?,
                        track: map_track_at(row, 2)?,
                    })
                })
                .map_err(db_err)?;
            let mut rows = Vec::new();
            for row in mapped {
                rows.push(row.map_err(db_err)?);
            }
            Ok(rows)
        })
    }

    pub fn playlist_add_track(&self, playlist_id: i64, track_id: i64) -> Result<(), String> {
        self.playlist_add_track_with_intent(playlist_id,track_id,false)
    }
    pub fn playlist_add_track_manual(&self, playlist_id: i64, track_id: i64) -> Result<(), String> {
        self.playlist_add_track_with_intent(playlist_id,track_id,true)
    }
    fn playlist_add_track_with_intent(&self, playlist_id: i64, track_id: i64, manual: bool) -> Result<(), String> {
        let conn = self.lock_conn()?;
        let tx = conn.unchecked_transaction().map_err(db_err)?;
        tx.execute(
            "INSERT INTO playlist_tracks(playlist_id, track_id, position, added_at) \
             VALUES(?1, ?2, COALESCE((SELECT MAX(position) + 1 FROM playlist_tracks WHERE playlist_id = ?1), 0), ?3)",
            params![playlist_id, track_id, now()],
        )
        .map_err(db_err)?;
        if manual {
            tx.execute("INSERT OR IGNORE INTO recommendation_manual_memberships(playlist_id,track_id) VALUES(?1,?2)",params![playlist_id,track_id]).map_err(db_err)?;
        }
        tx.execute("UPDATE playlists SET updated_at = ?1 WHERE id = ?2", params![now(), playlist_id])
            .map_err(db_err)?;
        tx.commit().map_err(db_err)?;
        Ok(())
    }

    pub fn playlist_remove_track(&self, playlist_id: i64, track_id: i64) -> Result<(), String> {
        let conn = self.lock_conn()?;
        let tx = conn.unchecked_transaction().map_err(db_err)?;
        let deleted = tx
            .execute(
                "DELETE FROM playlist_tracks WHERE id = \
                 (SELECT id FROM playlist_tracks WHERE playlist_id = ?1 AND track_id = ?2 \
                 ORDER BY position LIMIT 1)",
                params![playlist_id, track_id],
            )
            .map_err(db_err)?;
        if deleted > 0 {
            tx.execute("DELETE FROM recommendation_manual_memberships WHERE playlist_id=?1 AND track_id=?2 AND NOT EXISTS(SELECT 1 FROM playlist_tracks WHERE playlist_id=?1 AND track_id=?2)",params![playlist_id,track_id]).map_err(db_err)?;
            renumber_playlist(&tx, playlist_id)?;
            tx.execute(
                "UPDATE playlists SET updated_at = ?1 WHERE id = ?2",
                params![now(), playlist_id],
            )
            .map_err(db_err)?;
        }
        tx.commit().map_err(db_err)?;
        Ok(())
    }

    pub fn playlist_move_track(&self, playlist_id: i64, from_pos: i64, to_pos: i64) -> Result<(), String> {
        if from_pos == to_pos {
            return Ok(());
        }
        let conn = self.lock_conn()?;
        let tx = conn.unchecked_transaction().map_err(db_err)?;
        let mut stmt = tx
            .prepare("SELECT id FROM playlist_tracks WHERE playlist_id = ?1 ORDER BY position")
            .map_err(db_err)?;
        let mapped = stmt
            .query_map(params![playlist_id], |row| row.get::<_, i64>(0))
            .map_err(db_err)?;
        let mut ids = Vec::new();
        for row in mapped {
            ids.push(row.map_err(db_err)?);
        }
        drop(stmt);
        let count = ids.len() as i64;
        if from_pos < 0 || from_pos >= count || to_pos < 0 || to_pos >= count {
            return Ok(());
        }
        let moved = ids.remove(from_pos as usize);
        ids.insert(to_pos as usize, moved);
        shift_playlist_positions(&tx, playlist_id)?;
        for (index, id) in ids.iter().enumerate() {
            tx.execute(
                "UPDATE playlist_tracks SET position = ?1 WHERE id = ?2",
                params![index as i64, id],
            )
            .map_err(db_err)?;
        }
        tx.execute(
            "UPDATE playlists SET updated_at = ?1 WHERE id = ?2",
            params![now(), playlist_id],
        )
        .map_err(db_err)?;
        tx.commit().map_err(db_err)?;
        Ok(())
    }

    pub fn bump_play_count(&self, track_id: i64) -> Result<(), String> {
        self.with_conn(|conn| {
            conn.execute(
                "UPDATE tracks SET play_count = play_count + 1, last_played_at = ?1 WHERE id = ?2",
                params![now(), track_id],
            )
            .map_err(db_err)?;
            Ok(())
        })
    }

    /// Local tracks the analyser has not been over yet.
    ///
    /// A row in `track_loudness` means either ReplayGain tags supplied a value
    /// at scan time or the analyser has already been here, so those are skipped.
    pub fn list_tracks_needing_loudness(&self, limit: i64) -> Result<Vec<(i64, String)>, String> {
        self.with_conn(|conn| {
            let mut stmt = conn
                .prepare(
                    "SELECT t.id, t.path FROM tracks t \
                     LEFT JOIN track_loudness tl ON tl.track_id = t.id \
                     WHERE t.source = 'local' AND t.folder_id IS NOT NULL AND tl.track_id IS NULL \
                     ORDER BY t.added_at DESC LIMIT ?1",
                )
                .map_err(db_err)?;
            let rows = stmt
                .query_map(params![limit], |row| Ok((row.get(0)?, row.get(1)?)))
                .map_err(db_err)?;
            rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_err)
        })
    }

    /// How many local tracks still have no measurement, for progress reporting.
    pub fn count_tracks_needing_loudness(&self) -> Result<i64, String> {
        self.with_conn(|conn| {
            conn.query_row(
                "SELECT COUNT(*) FROM tracks t \
                 LEFT JOIN track_loudness tl ON tl.track_id = t.id \
                 WHERE t.source = 'local' AND t.folder_id IS NOT NULL AND tl.track_id IS NULL",
                [],
                |row| row.get(0),
            )
            .map_err(db_err)
        })
    }

    /// Records an analyser result.
    ///
    /// `checked` is set even when nothing could be measured, so a file the
    /// decoder cannot handle is not re-attempted on every pass.
    pub fn set_track_loudness(
        &self,
        track_id: i64,
        gain_db: Option<f64>,
        peak_db: Option<f64>,
    ) -> Result<(), String> {
        self.with_conn(|conn| {
            conn.execute(
                "INSERT INTO track_loudness(track_id, gain_db, peak_db, checked) \
                 VALUES(?1, ?2, ?3, 1) \
                 ON CONFLICT(track_id) DO UPDATE SET \
                 gain_db = excluded.gain_db, peak_db = excluded.peak_db, checked = 1",
                params![track_id, gain_db, peak_db],
            )
            .map_err(db_err)?;
            Ok(())
        })
    }

    pub fn record_history(
        &self,
        track_id: i64,
        listened_sec: Option<f64>,
        completed: bool,
        skipped: bool,
    ) -> Result<(), String> {
        let conn = self.lock_conn()?;
        let tx = conn.unchecked_transaction().map_err(db_err)?;
        tx.execute(
            "INSERT INTO listening_history(track_id, played_at, listened_sec, completed, skipped, playlist_id) \
             VALUES(?1, ?2, ?3, ?4, ?5, 0)",
            params![track_id, now(), listened_sec, completed, skipped],
        )
        .map_err(db_err)?;
        if skipped {
            tx.execute(
                "UPDATE tracks SET skip_count = skip_count + 1 WHERE id = ?1",
                params![track_id],
            )
            .map_err(db_err)?;
        }
        tx.commit().map_err(db_err)?;
        Ok(())
    }

    pub fn get_analytics(
        &self,
        since_secs: Option<i64>,
        top_limit: i64,
        recent_limit: i64,
    ) -> Result<AnalyticsData, String> {
        self.with_conn(|conn| {
            let summary = fetch_stats_summary(conn, since_secs)?;
            let top_tracks = fetch_top_tracks(conn, since_secs, top_limit)?;
            let top_artists = fetch_top_artists(conn, since_secs, top_limit)?;
            let mut args: Vec<Value> = Vec::new();
            let mut where_clause = String::new();
            if let Some(since) = since_secs {
                where_clause.push_str("h.played_at >= ?1");
                args.push(Value::Integer(since));
            }
            let recent = fetch_history_entries(conn, &where_clause, args, recent_limit, 0)?;
            Ok(AnalyticsData { summary, top_tracks, top_artists, recent })
        })
    }

    pub fn get_history_page(
        &self,
        since_secs: Option<i64>,
        limit: i64,
        offset: i64,
    ) -> Result<Vec<HistoryEntryDto>, String> {
        self.with_conn(|conn| {
            let mut args: Vec<Value> = Vec::new();
            let mut where_clause = String::new();
            if let Some(since) = since_secs {
                where_clause.push_str("h.played_at >= ?1");
                args.push(Value::Integer(since));
            }
            fetch_history_entries(conn, &where_clause, args, limit, offset)
        })
    }

    pub fn get_listening_period(
        &self,
        boundaries: &[i64],
        reference_before: Option<i64>,
    ) -> Result<ListeningPeriodStats, String> {
        self.get_scoped_listening_period(boundaries, reference_before, None)
    }

    pub fn get_scoped_listening_period(
        &self,
        boundaries: &[i64],
        reference_before: Option<i64>,
        scope: Option<crate::models::ListeningScope>,
    ) -> Result<ListeningPeriodStats, String> {
        validate_listening_period_boundaries(boundaries)?;
        validate_listening_period_reference(boundaries, reference_before)?;
        let track_limit = if matches!(scope, Some(crate::models::ListeningScope::Artist(_))) { 6 } else { 3 };
        self.with_conn(|conn| {
            fetch_listening_period(conn, boundaries, reference_before, scope, (track_limit, 1))
                .map(|report| report.period)
        })
    }

    pub fn get_year_recap(&self, boundaries: &[i64]) -> Result<crate::models::YearRecapStats, String> {
        const DAY: i64 = 24 * 60 * 60;
        if boundaries.len() != 13 {
            return Err("year recap requires 13 month boundaries".into());
        }
        validate_listening_boundaries(boundaries)?;
        if boundaries.windows(2).any(|range| !(27 * DAY..=32 * DAY).contains(&(range[1] - range[0])))
            || !(364 * DAY..=367 * DAY).contains(&(boundaries[12] - boundaries[0]))
        {
            return Err("invalid year recap month boundaries".into());
        }
        self.with_conn(|conn| {
            let report = fetch_listening_period(conn, boundaries, None, None, (7, 4))?;
            let patterns = year_listening_patterns(
                conn, boundaries[0], boundaries[12], report.period.total_listened_sec,
                report.top_artists.first().map(|rank| rank.artist.id),
            )?;
            let moments = fetch_year_moments(conn, boundaries)?;
            Ok(crate::models::YearRecapStats {
                total_listened_sec: report.period.total_listened_sec,
                plays: report.period.plays,
                unique_tracks: report.period.unique_tracks,
                unique_artists: report.unique_artists,
                months: report.period.buckets,
                top_tracks: report.period.top_tracks,
                top_artists: report.top_artists,
                top_genres: patterns.genres,
                replay_track: patterns.replay,
                cover_plays: patterns.cover_plays,
                top_cover_track: patterns.top_cover,
                leading_artist_genre: patterns.artist_genre,
                first_play: moments.first_play,
                return_play: moments.return_plays.first().cloned(),
                return_plays: moments.return_plays,
                top_artist_tracks: patterns.artist_tracks,
                cover_tracks: patterns.cover_tracks,
                genre_track: patterns.genre_track,
                genre_tracks: patterns.genre_tracks,
                month_tracks: moments.month_tracks,
            })
        })
    }

    pub fn clear_history(&self) -> Result<u32, String> {
        self.with_conn(|conn| {
            let tx = conn.unchecked_transaction().map_err(db_err)?;
            let deleted = tx.execute("DELETE FROM listening_history", []).map_err(db_err)?;
            crate::recommendation_store::clear_feedback(&tx)?;
            tx.commit().map_err(db_err)?;
            Ok(deleted as u32)
        })
    }

    pub fn reset_cover_refs(&self) -> Result<u32, String> {
        self.with_conn(|conn| {
            let tracks = conn
                .execute("UPDATE tracks SET cover_path = NULL WHERE cover_path IS NOT NULL", [])
                .map_err(db_err)?;
            let albums = conn
                .execute("UPDATE albums SET cover_path = NULL WHERE cover_path IS NOT NULL", [])
                .map_err(db_err)?;
            Ok((tracks + albums) as u32)
        })
    }
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn file_stamp_precise(path: &Path) -> Option<(i64, i64)> {
    let metadata = fs::metadata(path).ok()?;
    let size = i64::try_from(metadata.len()).ok()?;
    let modified_at_ns = metadata
        .modified()
        .ok()
        .and_then(|modified| modified.duration_since(UNIX_EPOCH).ok())
        .map(|duration| i64::try_from(duration.as_nanos()).unwrap_or(i64::MAX))
        .unwrap_or(0);
    Some((size, modified_at_ns))
}

fn db_err(e: rusqlite::Error) -> String {
    format!("database error: {}", e)
}

fn is_sha256_hex(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn validate_lyrics_editor_document(
    document: &LyricsEditorDocument,
    duration_sec: Option<f64>,
) -> Result<(), String> {
    let duration_ms = duration_sec
        .filter(|duration| duration.is_finite() && *duration > 0.0)
        .map(|duration| duration * 1000.0);
    let has_text = match document {
        LyricsEditorDocument::Plain { lines } => {
            !lines.is_empty() && lines.iter().any(|line| !line.text.trim().is_empty())
        }
        LyricsEditorDocument::Synced { lines } => {
            if lines.is_empty() {
                return Err("At least one synced lyric line is required".into());
            }
            let mut previous_start_ms = -1_i64;
            let mut has_text = false;
            for line in lines {
                const MAX_SAFE_INTEGER: i64 = 9_007_199_254_740_991;
                if line.start_ms < 0 || line.start_ms > MAX_SAFE_INTEGER || line.start_ms < previous_start_ms {
                    return Err("Synced lyric start times must be nonnegative and sorted".into());
                }
                if duration_ms.is_some_and(|duration| line.start_ms as f64 > duration) {
                    return Err("A lyric line starts after the track ends".into());
                }
                if let Some(end_ms) = line.end_ms {
                    if end_ms <= line.start_ms || end_ms > MAX_SAFE_INTEGER {
                        return Err("A lyric line end must be after its start".into());
                    }
                    if duration_ms.is_some_and(|duration| end_ms as f64 > duration) {
                        return Err("A lyric line ends after the track ends".into());
                    }
                }
                let mut previous_word_start_ms = line.start_ms;
                for word in &line.words {
                    if word.text.trim().is_empty()
                        || word.start_ms < previous_word_start_ms
                        || word.start_ms > MAX_SAFE_INTEGER
                        || duration_ms.is_some_and(|duration| word.start_ms as f64 > duration)
                        || line.end_ms.is_some_and(|end| word.start_ms > end)
                    {
                        return Err("Lyric word start times must be valid and sorted within the line".into());
                    }
                    if let Some(end_ms) = word.end_ms {
                        if end_ms <= word.start_ms
                            || end_ms > MAX_SAFE_INTEGER
                            || duration_ms.is_some_and(|duration| end_ms as f64 > duration)
                            || line.end_ms.is_some_and(|end| end_ms > end)
                        {
                            return Err("A lyric word end must be after its start and within the line".into());
                        }
                    }
                    previous_word_start_ms = word.start_ms;
                }
                previous_start_ms = line.start_ms;
                has_text |= !line.text.trim().is_empty();
            }
            has_text
        }
    };
    if !has_text {
        return Err("At least one non-empty lyric line is required".into());
    }
    Ok(())
}

fn like_pattern(query: &str) -> String {
    let mut pattern = String::with_capacity(query.len() + 2);
    pattern.push('%');
    for c in query.chars() {
        match c {
            '\\' => pattern.push_str("\\\\"),
            '%' => pattern.push_str("\\%"),
            '_' => pattern.push_str("\\_"),
            _ => pattern.push(c),
        }
    }
    pattern.push('%');
    pattern
}

fn normalize_query(query: &str) -> String {
    normalize_search_text(query)
        .split_whitespace()
        .collect::<Vec<&str>>()
        .join(" ")
}

fn normalize_search_text(text: &str) -> String {
    text.nfkc()
        .flat_map(char::to_lowercase)
        .map(|character| if character == 'ё' { 'е' } else { character })
        .collect()
}

fn build_search_text(title: &str, artist: &str, album: &str, genre: &str) -> String {
    let mut parts: Vec<&str> = Vec::new();
    for part in [title, artist, album, genre] {
        let trimmed = part.trim();
        if !trimmed.is_empty() {
            parts.push(trimmed);
        }
    }
    normalize_search_text(&parts.join(" "))
}

fn split_words(normalized: &str) -> Vec<String> {
    normalized.split(' ').map(|w| w.to_string()).collect()
}

fn is_cyrillic_char(c: char) -> bool {
    matches!(c, 'а'..='я' | 'ё')
}

fn has_cyrillic(s: &str) -> bool {
    s.chars().any(is_cyrillic_char)
}

fn has_latin(s: &str) -> bool {
    s.chars().any(|c| c.is_ascii_alphabetic())
}

fn layout_to_cyrillic(c: char) -> Option<char> {
    Some(match c {
        'q' => 'й', 'w' => 'ц', 'e' => 'у', 'r' => 'к', 't' => 'е',
        'y' => 'н', 'u' => 'г', 'i' => 'ш', 'o' => 'щ', 'p' => 'з',
        '[' => 'х', ']' => 'ъ', 'a' => 'ф', 's' => 'ы', 'd' => 'в',
        'f' => 'а', 'g' => 'п', 'h' => 'р', 'j' => 'о', 'k' => 'л',
        'l' => 'д', ';' => 'ж', '\'' => 'э', 'z' => 'я', 'x' => 'ч',
        'c' => 'с', 'v' => 'м', 'b' => 'и', 'n' => 'т', 'm' => 'ь',
        ',' => 'б', '.' => 'ю', '`' => 'ё',
        _ => return None,
    })
}

fn layout_to_latin(c: char) -> Option<char> {
    Some(match c {
        'й' => 'q', 'ц' => 'w', 'у' => 'e', 'к' => 'r', 'е' => 't',
        'н' => 'y', 'г' => 'u', 'ш' => 'i', 'щ' => 'o', 'з' => 'p',
        'х' => '[', 'ъ' => ']', 'ф' => 'a', 'ы' => 's', 'в' => 'd',
        'а' => 'f', 'п' => 'g', 'р' => 'h', 'о' => 'j', 'л' => 'k',
        'д' => 'l', 'ж' => ';', 'э' => '\'', 'я' => 'z', 'ч' => 'x',
        'с' => 'c', 'м' => 'v', 'и' => 'b', 'т' => 'n', 'ь' => 'm',
        'б' => ',', 'ю' => '.', 'ё' => '`',
        _ => return None,
    })
}

fn phonetic_to_cyrillic(c: char) -> Option<char> {
    Some(match c {
        'a' => 'а', 'b' => 'б', 'c' => 'к', 'd' => 'д', 'e' => 'е',
        'f' => 'ф', 'g' => 'г', 'h' => 'х', 'i' => 'и', 'j' => 'й',
        'k' => 'к', 'l' => 'л', 'm' => 'м', 'n' => 'н', 'o' => 'о',
        'p' => 'п', 'r' => 'р', 's' => 'с', 't' => 'т', 'u' => 'у',
        'v' => 'в', 'w' => 'ш', 'x' => 'х', 'y' => 'и', 'z' => 'з',
        _ => return None,
    })
}

fn phonetic_to_latin(c: char) -> Option<char> {
    Some(match c {
        'а' => 'a', 'б' => 'b', 'в' => 'v', 'г' => 'g', 'д' => 'd',
        'е' => 'e', 'ё' => 'e', 'ж' => 'j', 'з' => 'z', 'и' => 'i',
        'й' => 'y', 'к' => 'k', 'л' => 'l', 'м' => 'm', 'н' => 'n',
        'о' => 'o', 'п' => 'p', 'р' => 'r', 'с' => 's', 'т' => 't',
        'у' => 'u', 'ф' => 'f', 'х' => 'h', 'ц' => 'c', 'ч' => 'c',
        'ш' => 's', 'щ' => 's', 'ы' => 'y', 'э' => 'e', 'ю' => 'u',
        'я' => 'a',
        _ => return None,
    })
}

fn swap_layout(s: &str) -> String {
    let to_latin = has_cyrillic(s) && !has_latin(s);
    let to_cyrillic = has_latin(s) && !has_cyrillic(s);
    if !to_latin && !to_cyrillic {
        return s.to_string();
    }
    s.chars()
        .map(|c| {
            if to_latin {
                layout_to_latin(c).unwrap_or(c)
            } else {
                layout_to_cyrillic(c).unwrap_or(c)
            }
        })
        .collect()
}

fn transliterate(s: &str, to_cyrillic: bool) -> String {
    if to_cyrillic && has_cyrillic(s) {
        return s.to_string();
    }
    if !to_cyrillic && has_latin(s) {
        return s.to_string();
    }
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        let mapped = if to_cyrillic {
            phonetic_to_cyrillic(c)
        } else {
            phonetic_to_latin(c)
        };
        match mapped {
            Some(m) => out.push(m),
            None => {
                if to_cyrillic || !is_cyrillic_char(c) {
                    out.push(c);
                }
            }
        }
    }
    out
}

fn push_unique_variant(variants: &mut Vec<String>, candidate: String) {
    if !candidate.is_empty() && !variants.contains(&candidate) {
        variants.push(candidate);
    }
}

fn search_query_variants(norm: &str) -> Vec<String> {
    let mut variants = vec![norm.to_string()];
    let cyr = has_cyrillic(norm);
    let lat = has_latin(norm);
    if cyr != lat {
        let swapped = swap_layout(norm);
        push_unique_variant(&mut variants, swapped.clone());
        push_unique_variant(&mut variants, transliterate(norm, !cyr));
        push_unique_variant(&mut variants, transliterate(&swapped, cyr));
    }
    variants.truncate(4);
    variants
}

fn subsequence_positions(needle: &[char], haystack: &[char]) -> Option<Vec<usize>> {
    let mut positions = Vec::with_capacity(needle.len());
    let mut cursor = 0usize;
    for ch in needle {
        let mut hit = None;
        while cursor < haystack.len() {
            if haystack[cursor] == *ch {
                hit = Some(cursor);
                break;
            }
            cursor += 1;
        }
        positions.push(hit?);
        cursor += 1;
    }
    Some(positions)
}

fn fuzzy_score(query: &str, words: &[String], text: &str) -> Option<f64> {
    if query.is_empty() || words.is_empty() {
        return None;
    }
    let text_chars: Vec<char> = text.chars().collect();
    if text_chars.is_empty() {
        return None;
    }
    let query_len = query.chars().count();
    let mut matched = 0usize;
    let mut starts_word = false;
    for word in words {
        let needle: Vec<char> = word.chars().collect();
        let positions = subsequence_positions(&needle, &text_chars)?;
        matched += positions.len();
        if let Some(first) = positions.first() {
            if *first == 0 || text_chars[*first - 1] == ' ' {
                starts_word = true;
            }
        }
    }
    let coverage = matched as f64 / query_len.max(1) as f64;
    if coverage < SEARCH_MIN_COVERAGE {
        return None;
    }
    let query_chars: Vec<char> = query.chars().collect();
    let prefix_bonus = if text_chars.starts_with(&query_chars) {
        0.4
    } else if starts_word {
        0.15
    } else {
        0.0
    };
    let brevity_bonus = 0.3 * (query_len as f64 / text_chars.len() as f64).min(1.0);
    Some(coverage + prefix_bonus + brevity_bonus)
}

fn sort_scored<T>(scored: &mut [(f64, String, T)]) {
    scored.sort_by(|a, b| {
        b.0.partial_cmp(&a.0)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(a.1.cmp(&b.1))
    });
}

fn library_order(sort: &str) -> &'static str {
    match sort {
        "title" => "t.title COLLATE NOCASE ASC, t.id ASC",
        "artist" => {
            "COALESCE(a.name, t.artist_name) COLLATE NOCASE ASC, \
             t.title COLLATE NOCASE ASC, t.id ASC"
        }
        "duration" => "t.duration_sec DESC, t.id DESC",
        "plays" => "t.play_count DESC, COALESCE(t.last_played_at, 0) DESC, t.id DESC",
        _ => "t.added_at DESC, t.id DESC",
    }
}

fn search_tracks(
    conn: &Connection,
    query: &str,
    limit: i64,
    offset: i64,
) -> Result<Vec<Track>, String> {
    let normalized = normalize_query(query);
    if normalized.is_empty() {
        return fetch_tracks(
            conn,
            TRACK_FROM,
            PLAYLIST_VISIBLE_PRED,
            None,
            "t.added_at DESC, t.id DESC",
            limit,
            offset,
        );
    }
    let variants = search_query_variants(&normalized);
    let cap = if limit < 0 { usize::MAX } else { limit as usize };
    let mut results: Vec<Track> = Vec::new();
    let mut seen: HashSet<i64> = HashSet::new();
    for variant in &variants {
        if results.len() >= cap {
            break;
        }
        let batch_limit = if limit < 0 { -1 } else { (cap - results.len()) as i64 };
        for track in fetch_tracks(
            conn,
            TRACK_FROM,
            TRACK_SEARCH_PRED,
            Some(Value::Text(like_pattern(variant))),
            "t.title COLLATE NOCASE, t.id",
            batch_limit,
            offset,
        )? {
            if seen.insert(track.id) {
                results.push(track);
            }
        }
    }
    if cap <= results.len() || results.len() >= TRACK_EXACT_TARGET {
        return Ok(results);
    }
    with_fuzzy_tracks(conn, "t.folder_id IS NOT NULL", &variants, results, cap)
}

fn with_fuzzy_tracks(
    conn: &Connection,
    pred: &str,
    variants: &[String],
    mut results: Vec<Track>,
    cap: usize,
) -> Result<Vec<Track>, String> {
    let seen: HashSet<_> = results.iter().map(|track| track.id).collect();
    let contexts: Vec<(String, Vec<String>)> = variants
        .iter()
        .take(3)
        .map(|v| (v.clone(), split_words(v)))
        .collect();
    let mut scored: Vec<(f64, String, Track)> = Vec::new();
    // Score candidates one at a time instead of retaining a full library of
    // tracks and artwork paths on every keystroke.
    let sql = format!(
        "SELECT {TRACK_COLUMNS}, t.search_text FROM {TRACK_FROM} WHERE {pred} ORDER BY t.id LIMIT ?1"
    );
    let mut stmt = conn.prepare(&sql).map_err(db_err)?;
    let mut rows = stmt.query(params![TRACK_CANDIDATE_LIMIT]).map_err(db_err)?;
    while let Some(row) = rows.next().map_err(db_err)? {
        let id: i64 = row.get(0).map_err(db_err)?;
        let text: String = row.get(TRACK_COLUMN_COUNT).map_err(db_err)?;
        let text = normalize_search_text(&text);
        if seen.contains(&id) {
            continue;
        }
        let mut best: Option<f64> = None;
        for (qv, qw) in &contexts {
            if let Some(score) = fuzzy_score(qv, qw, &text) {
                if best.map_or(true, |b| score > b) {
                    best = Some(score);
                }
            }
        }
        if let Some(score) = best {
            let track = map_track_at(row, 0).map_err(db_err)?;
            scored.push((score, track.title.to_lowercase(), track));
        }
    }
    sort_scored(&mut scored);
    let remaining = cap.saturating_sub(results.len());
    for (_, _, track) in scored.into_iter().take(remaining) {
        results.push(track);
    }
    Ok(results)
}

fn search_albums(conn: &Connection, query: &str, limit: i64) -> Result<Vec<Album>, String> {
    let normalized = normalize_query(query);
    if normalized.is_empty() {
        return fetch_albums(conn, "", None, ALBUM_ORDER, limit);
    }
    let variants = search_query_variants(&normalized);
    let all = fetch_albums(conn, "", None, ALBUM_ORDER, -1)?;
    let mut results: Vec<Album> = Vec::new();
    let mut seen: HashSet<i64> = HashSet::new();
    for album in &all {
        if variants.iter().any(|v| album_contains(album, v)) {
            seen.insert(album.id);
            results.push(album.clone());
        }
    }
    if results.len() < CATALOG_EXACT_TARGET {
        append_fuzzy_albums(&all, &seen, &variants, &mut results);
    }
    if limit >= 0 && results.len() > limit as usize {
        results.truncate(limit as usize);
    }
    Ok(results)
}

fn album_contains(album: &Album, needle: &str) -> bool {
    normalize_search_text(&album.title).contains(needle)
        || normalize_search_text(album.artist_name.as_deref().unwrap_or("")).contains(needle)
}

fn album_search_text(album: &Album) -> String {
    normalize_search_text(&format!("{} {}", album.title, album.artist_name.as_deref().unwrap_or("")))
}

fn append_fuzzy_albums(
    all: &[Album],
    seen: &HashSet<i64>,
    variants: &[String],
    results: &mut Vec<Album>,
) {
    let contexts: Vec<(String, Vec<String>)> = variants
        .iter()
        .take(3)
        .map(|v| (v.clone(), split_words(v)))
        .collect();
    let mut scored: Vec<(f64, String, Album)> = Vec::new();
    for album in all {
        if seen.contains(&album.id) {
            continue;
        }
        let text = album_search_text(album);
        let mut best: Option<f64> = None;
        for (qv, qw) in &contexts {
            if let Some(score) = fuzzy_score(qv, qw, &text) {
                if best.map_or(true, |b| score > b) {
                    best = Some(score);
                }
            }
        }
        if let Some(score) = best {
            scored.push((score, album.title.to_lowercase(), album.clone()));
        }
    }
    sort_scored(&mut scored);
    for (_, _, album) in scored {
        results.push(album);
    }
}

fn search_artists(conn: &Connection, query: &str, limit: i64) -> Result<Vec<Artist>, String> {
    let normalized = normalize_query(query);
    if normalized.is_empty() {
        return fetch_artists(conn, "", None, limit);
    }
    let variants = search_query_variants(&normalized);
    let all = fetch_artists(conn, "", None, -1)?;
    let mut results: Vec<Artist> = Vec::new();
    let mut seen: HashSet<i64> = HashSet::new();
    for artist in &all {
        if variants.iter().any(|v| normalize_search_text(&artist.name).contains(v.as_str())) {
            seen.insert(artist.id);
            results.push(artist.clone());
        }
    }
    if results.len() < CATALOG_EXACT_TARGET {
        let contexts: Vec<(String, Vec<String>)> = variants
            .iter()
            .take(3)
            .map(|v| (v.clone(), split_words(v)))
            .collect();
        let mut scored: Vec<(f64, String, Artist)> = Vec::new();
        for artist in &all {
            if seen.contains(&artist.id) {
                continue;
            }
            let name_key = normalize_search_text(&artist.name);
            let mut best: Option<f64> = None;
            for (qv, qw) in &contexts {
                if let Some(score) = fuzzy_score(qv, qw, &name_key) {
                    if best.map_or(true, |b| score > b) {
                        best = Some(score);
                    }
                }
            }
            if let Some(score) = best {
                scored.push((score, name_key, artist.clone()));
            }
        }
        sort_scored(&mut scored);
        for (_, _, artist) in scored {
            results.push(artist);
        }
    }
    if limit >= 0 && results.len() > limit as usize {
        results.truncate(limit as usize);
    }
    Ok(results)
}

fn map_track_at(row: &rusqlite::Row, base: usize) -> rusqlite::Result<Track> {
    Ok(Track {
        id: row.get(base)?,
        path: row.get(base + 1)?,
        title: row.get(base + 2)?,
        artist_id: row.get(base + 3)?,
        artist_name: row.get(base + 4)?,
        album_id: row.get(base + 5)?,
        album_title: row.get(base + 6)?,
        track_number: row.get(base + 7)?,
        disc_number: row.get(base + 8)?,
        duration_sec: row.get(base + 9)?,
        year: row.get(base + 10)?,
        genre: row.get(base + 11)?,
        cover_path: row.get(base + 12)?,
        file_size: row.get(base + 13)?,
        modified_at: row.get(base + 14)?,
        added_at: row.get(base + 15)?,
        source: row.get(base + 16)?,
        external_id: row.get(base + 17)?,
        last_played_at: row.get(base + 18)?,
        play_count: row.get(base + 19)?,
        skip_count: row.get(base + 20)?,
        gain_db: row.get::<_, Option<f64>>(base + 21)?,
        peak_db: row.get::<_, Option<f64>>(base + 22)?,
    })
}

fn map_folder(row: &rusqlite::Row) -> rusqlite::Result<LibraryFolder> {
    Ok(LibraryFolder {
        id: row.get(0)?,
        path: row.get(1)?,
        enabled: row.get(2)?,
        added_at: row.get(3)?,
        track_count: Some(row.get(4)?),
    })
}

fn map_album(row: &rusqlite::Row) -> rusqlite::Result<Album> {
    Ok(Album {
        id: row.get(0)?,
        title: row.get(1)?,
        artist_id: row.get(2)?,
        artist_name: row.get(3)?,
        year: row.get(4)?,
        cover_path: row.get(5)?,
        track_count: Some(row.get(6)?),
    })
}

fn map_artist(row: &rusqlite::Row) -> rusqlite::Result<Artist> {
    Ok(Artist {
        id: row.get(0)?,
        name: row.get(1)?,
        album_count: Some(row.get(2)?),
        track_count: Some(row.get(3)?),
        image_path: row.get(4)?,
    })
}

fn map_playlist(row: &rusqlite::Row) -> rusqlite::Result<Playlist> {
    Ok(Playlist {
        id: row.get(0)?,
        name: row.get(1)?,
        created_at: row.get(2)?,
        updated_at: row.get(3)?,
        track_count: Some(row.get(4)?),
        pinned: Some(row.get(5)?),
        pin_order: row.get(6)?,
        is_likes: Some(row.get::<_, i64>(7)? != 0),
        cover_path: row.get(8)?,
    })
}

fn tracks_by_ids(conn: &Connection, ids: &[i64]) -> Result<Vec<Track>, String> {
    let sql = format!("SELECT {} FROM {} WHERE t.id = ?1", TRACK_COLUMNS, TRACK_FROM);
    let mut stmt = conn.prepare(&sql).map_err(db_err)?;
    let mut tracks = Vec::with_capacity(ids.len());
    for id in ids {
        if let Some(track) = stmt
            .query_row(params![id], |row| map_track_at(row, 0))
            .optional()
            .map_err(db_err)?
        {
            tracks.push(track);
        }
    }
    Ok(tracks)
}

fn seeded_track_rank(seed: u32, track_id: i64) -> u64 {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    seed.hash(&mut hasher);
    track_id.hash(&mut hasher);
    hasher.finish()
}

fn library_cover_sample(conn: &Connection, seed: u32) -> Result<Vec<Track>, String> {
    const LIMIT: usize = 48;
    let mut stmt = conn.prepare(&format!(
        "SELECT t.id, t.cover_path FROM tracks t WHERE ({PLAYLIST_VISIBLE_PRED}) \
         AND t.cover_path IS NOT NULL AND t.cover_path <> ''"
    )).map_err(db_err)?;
    let mut rows = stmt.query([]).map_err(db_err)?;
    // Keep only the lowest ranks, one song per sleeve. Once full, most rows
    // are skipped before copying the path, even in a very large library.
    let mut sample: Vec<((u64, i64), String)> = Vec::with_capacity(LIMIT);
    while let Some(row) = rows.next().map_err(db_err)? {
        let id = row.get(0).map_err(db_err)?;
        let key = (seeded_track_rank(seed, id), id);
        if sample.len() == LIMIT && key >= sample[LIMIT - 1].0 {
            continue;
        }
        let path: String = row.get(1).map_err(db_err)?;
        if let Some(index) = sample.iter().position(|(_, cover)| *cover == path) {
            if sample[index].0 <= key {
                continue;
            }
            sample.remove(index);
        } else if sample.len() == LIMIT {
            sample.pop();
        }
        let index = sample.partition_point(|(rank, _)| *rank < key);
        sample.insert(index, (key, path));
    }
    let ids: Vec<_> = sample.into_iter().map(|((_, id), _)| id).collect();
    tracks_by_ids(conn, &ids)
}

pub(crate) fn fetch_tracks(
    conn: &Connection,
    from_clause: &str,
    pred: &str,
    arg: Option<Value>,
    order_clause: &str,
    limit: i64,
    offset: i64,
) -> Result<Vec<Track>, String> {
    let mut args: Vec<Value> = Vec::new();
    let mut sql = format!("SELECT {} FROM {}", TRACK_COLUMNS, from_clause);
    if !pred.is_empty() {
        sql.push_str(" WHERE ");
        sql.push_str(pred);
    }
    if let Some(v) = arg {
        args.push(v);
    }
    sql.push_str(" ORDER BY ");
    sql.push_str(order_clause);
    sql.push_str(&format!(" LIMIT ?{} OFFSET ?{}", args.len() + 1, args.len() + 2));
    args.push(Value::Integer(limit));
    args.push(Value::Integer(offset));
    let mut stmt = conn.prepare(&sql).map_err(db_err)?;
    let mapped = stmt
        .query_map(params_from_iter(args), |row| map_track_at(row, 0))
        .map_err(db_err)?;
    let mut tracks = Vec::new();
    for row in mapped {
        tracks.push(row.map_err(db_err)?);
    }
    Ok(tracks)
}

fn fetch_albums(
    conn: &Connection,
    pred: &str,
    arg: Option<Value>,
    order_clause: &str,
    limit: i64,
) -> Result<Vec<Album>, String> {
    let mut args: Vec<Value> = Vec::new();
    let mut sql = format!(
        "SELECT {} FROM albums al LEFT JOIN artists ar ON ar.id = al.artist_id",
        ALBUM_COLUMNS
    );
    if !pred.is_empty() {
        sql.push_str(" WHERE ");
        sql.push_str(pred);
    }
    if let Some(v) = arg {
        args.push(v);
    }
    sql.push_str(" ORDER BY ");
    sql.push_str(order_clause);
    sql.push_str(&format!(" LIMIT ?{}", args.len() + 1));
    args.push(Value::Integer(limit));
    let mut stmt = conn.prepare(&sql).map_err(db_err)?;
    let mapped = stmt.query_map(params_from_iter(args), map_album).map_err(db_err)?;
    let mut albums = Vec::new();
    for row in mapped {
        albums.push(row.map_err(db_err)?);
    }
    Ok(albums)
}

fn fetch_artists(
    conn: &Connection,
    pred: &str,
    arg: Option<Value>,
    limit: i64,
) -> Result<Vec<Artist>, String> {
    let mut args: Vec<Value> = Vec::new();
    let mut sql = format!("SELECT {} FROM artists ar", ARTIST_COLUMNS);
    if !pred.is_empty() {
        sql.push_str(" WHERE ");
        sql.push_str(pred);
    }
    if let Some(v) = arg {
        args.push(v);
    }
    sql.push_str(" ORDER BY ar.name COLLATE NOCASE, ar.id");
    sql.push_str(&format!(" LIMIT ?{}", args.len() + 1));
    args.push(Value::Integer(limit));
    let mut stmt = conn.prepare(&sql).map_err(db_err)?;
    let mapped = stmt.query_map(params_from_iter(args), map_artist).map_err(db_err)?;
    let mut artists = Vec::new();
    for row in mapped {
        artists.push(row.map_err(db_err)?);
    }
    Ok(artists)
}

fn fetch_stats_summary(conn: &Connection, since_secs: Option<i64>) -> Result<StatsSummary, String> {
    let mut args: Vec<Value> = Vec::new();
    let mut sql = format!(
        "SELECT COALESCE(SUM(h.listened_sec), 0) / 60.0, COUNT(*), COUNT(DISTINCT t.artist_id), \
         COALESCE(AVG(CASE WHEN t.duration_sec > 0 \
         THEN 100.0 * MIN(COALESCE(h.covered_sec,h.listened_sec), t.duration_sec) / t.duration_sec ELSE NULL END), 0) \
         FROM {}",
        HISTORY_TRACKS_FROM
    );
    if let Some(since) = since_secs {
        sql.push_str(" WHERE h.played_at >= ?1");
        args.push(Value::Integer(since));
    }
    conn.query_row(&sql, params_from_iter(args), |row| {
        Ok(StatsSummary {
            total_minutes: row.get(0)?,
            plays: row.get(1)?,
            unique_artists: row.get(2)?,
            avg_completion_pct: row.get(3)?,
        })
    })
    .map_err(db_err)
}

fn fetch_top_tracks(
    conn: &Connection,
    since_secs: Option<i64>,
    limit: i64,
) -> Result<Vec<TopTrackItem>, String> {
    let mut args: Vec<Value> = Vec::new();
    let mut sql = format!("SELECT COUNT(*), {} FROM {}", TRACK_COLUMNS, HISTORY_TRACKS_FROM);
    if let Some(since) = since_secs {
        sql.push_str(" WHERE h.played_at >= ?1");
        args.push(Value::Integer(since));
    }
    sql.push_str(" GROUP BY h.track_id ORDER BY COUNT(*) DESC, MAX(h.played_at) DESC");
    sql.push_str(&format!(" LIMIT ?{}", args.len() + 1));
    args.push(Value::Integer(limit));
    let mut stmt = conn.prepare(&sql).map_err(db_err)?;
    let mapped = stmt
        .query_map(params_from_iter(args), |row| {
            Ok(TopTrackItem {
                play_count: row.get(0)?,
                track: map_track_at(row, 1)?,
            })
        })
        .map_err(db_err)?;
    let mut items = Vec::new();
    for row in mapped {
        items.push(row.map_err(db_err)?);
    }
    Ok(items)
}

fn fetch_top_artists(
    conn: &Connection,
    since_secs: Option<i64>,
    limit: i64,
) -> Result<Vec<TopArtistItem>, String> {
    let mut args: Vec<Value> = Vec::new();
    let mut sql = format!(
        "SELECT {}, COUNT(*) FROM listening_history h \
         JOIN tracks t ON t.id = h.track_id \
         JOIN artists ar ON ar.id = t.artist_id",
        ARTIST_COLUMNS
    );
    if let Some(since) = since_secs {
        sql.push_str(" WHERE h.played_at >= ?1");
        args.push(Value::Integer(since));
    }
    sql.push_str(" GROUP BY ar.id ORDER BY COUNT(*) DESC");
    sql.push_str(&format!(" LIMIT ?{}", args.len() + 1));
    args.push(Value::Integer(limit));
    let mut stmt = conn.prepare(&sql).map_err(db_err)?;
    let mapped = stmt
        .query_map(params_from_iter(args), |row| {
            Ok(TopArtistItem {
                artist: map_artist(row)?,
                play_count: row.get(5)?,
            })
        })
        .map_err(db_err)?;
    let mut items = Vec::new();
    for row in mapped {
        items.push(row.map_err(db_err)?);
    }
    Ok(items)
}

#[derive(Debug, Clone, Copy, Default)]
struct ListeningPeriodRank {
    listened_sec: f64,
    play_count: i64,
}

fn validate_listening_boundaries(boundaries: &[i64]) -> Result<(), String> {
    if !(2..=LISTENING_PERIOD_MAX_BUCKETS + 1).contains(&boundaries.len()) {
        return Err("listening period requires between 2 and 33 boundaries".to_string());
    }
    if boundaries
        .iter()
        .any(|edge| !(0..=LISTENING_PERIOD_MAX_TIMESTAMP).contains(edge))
    {
        return Err("listening period boundary is outside the supported timestamp range".to_string());
    }
    if boundaries.windows(2).any(|window| window[0] >= window[1]) {
        return Err("listening period boundaries must be strictly increasing".to_string());
    }
    Ok(())
}

fn validate_listening_period_boundaries(boundaries: &[i64]) -> Result<(), String> {
    validate_listening_boundaries(boundaries)?;
    let span = boundaries[boundaries.len() - 1] - boundaries[0];
    if span > LISTENING_PERIOD_MAX_SPAN_SECS {
        return Err("listening period cannot span more than 32 days".to_string());
    }
    Ok(())
}

fn validate_listening_period_reference(
    boundaries: &[i64],
    reference_before: Option<i64>,
) -> Result<(), String> {
    if let Some(reference_before) = reference_before {
        if boundaries.first().copied() != Some(reference_before) {
            return Err("listening period reference must match its start boundary".to_string());
        }
    }
    Ok(())
}

fn add_listening_seconds(total: &mut f64, value: f64) {
    if !value.is_finite() || value < 0.0 {
        return;
    }
    *total = if *total > f64::MAX - value {
        f64::MAX
    } else {
        *total + value
    };
}

fn compare_listening_period_ranks(
    a: &(i64, ListeningPeriodRank),
    b: &(i64, ListeningPeriodRank),
) -> std::cmp::Ordering {
    b.1.listened_sec
        .total_cmp(&a.1.listened_sec)
        .then_with(|| b.1.play_count.cmp(&a.1.play_count))
        .then_with(|| a.0.cmp(&b.0))
}

struct ListeningPeriodReport {
    period: ListeningPeriodStats,
    unique_artists: i64,
    top_artists: Vec<ListeningPeriodTopArtist>,
}

fn fetch_listening_period(
    conn: &Connection,
    boundaries: &[i64],
    reference_before: Option<i64>,
    scope: Option<crate::models::ListeningScope>,
    (track_limit, artist_limit): (usize, usize),
) -> Result<ListeningPeriodReport, String> {
    use crate::models::ListeningScope;
    let (filter, entity_id) = match scope {
        Some(ListeningScope::Track(id)) => ("AND t.id = ?", Some(id)),
        Some(ListeningScope::Artist(id)) => ("AND t.artist_id = ?", Some(id)),
        Some(ListeningScope::Album(id)) => ("AND t.album_id = ?", Some(id)),
        Some(ListeningScope::Playlist(id)) => (
            "AND (h.playlist_id = ? OR (h.playlist_id IS NULL AND t.id IN (SELECT track_id FROM playlist_tracks WHERE playlist_id = ?)))",
            Some(id),
        ),
        None => ("", None),
    };
    if entity_id.is_some_and(|id| id <= 0) {
        return Err("invalid listening history entity".into());
    }
    let playlist_id = if let Some(ListeningScope::Playlist(id)) = scope { Some(id) } else { None };
    let mut buckets: Vec<ListeningPeriodBucket> = boundaries
        .windows(2)
        .map(|window| ListeningPeriodBucket {
            from: window[0],
            to: window[1],
            listened_sec: 0.0,
            plays: 0,
            completed_plays: 0,
            completion_pct: 0.0,
            unique_tracks: 0,
        })
        .collect();
    let mut total_listened_sec = 0.0;
    let mut plays = 0i64;
    let mut completed_plays = 0i64;
    let mut track_ranks = HashMap::<i64, ListeningPeriodRank>::new();
    let mut artist_ranks = HashMap::<i64, ListeningPeriodRank>::new();
    let mut bucket_track_ids = vec![HashSet::<i64>::new(); buckets.len()];

    // `played_at` is the only reliable wall clock stored for a session. The
    // accumulated duration belongs to this start-time bucket; its playback
    // span cannot be reconstructed from the history table.
    let mut stmt = conn
        .prepare(&format!(
            "SELECT h.track_id, h.played_at, h.listened_sec, h.completed, ar.id \
             FROM listening_history h \
             JOIN tracks t ON t.id = h.track_id \
             LEFT JOIN artists ar ON ar.id = t.artist_id \
             WHERE h.played_at >= ?1 AND h.played_at < ?2 {filter} \
             ORDER BY h.played_at ASC, h.id ASC",
        ))
        .map_err(db_err)?;
    let mut rows = stmt.query(rusqlite::params_from_iter(
        [boundaries[0], boundaries[boundaries.len() - 1]].into_iter().chain(entity_id).chain(playlist_id)
    ))
        .map_err(db_err)?;
    while let Some(row) = rows.next().map_err(db_err)? {
        let track_id = row.get::<_, i64>(0).map_err(db_err)?;
        let played_at = row.get::<_, i64>(1).map_err(db_err)?;
        let listened_sec = row.get::<_, Option<f64>>(2).map_err(db_err)?
            .filter(|seconds| seconds.is_finite() && *seconds >= 0.0)
            .unwrap_or(0.0);
        let completed = row.get::<_, bool>(3).map_err(db_err)?;
        let artist_id = row.get::<_, Option<i64>>(4).map_err(db_err)?;
        let bucket_index = boundaries.partition_point(|edge| *edge <= played_at) - 1;

        plays = plays.saturating_add(1);
        add_listening_seconds(&mut total_listened_sec, listened_sec);
        let bucket = &mut buckets[bucket_index];
        bucket.plays = bucket.plays.saturating_add(1);
        add_listening_seconds(&mut bucket.listened_sec, listened_sec);
        bucket_track_ids[bucket_index].insert(track_id);
        let track_rank = track_ranks.entry(track_id).or_default();
        track_rank.play_count = track_rank.play_count.saturating_add(1);
        add_listening_seconds(&mut track_rank.listened_sec, listened_sec);
        if completed {
            completed_plays = completed_plays.saturating_add(1);
            bucket.completed_plays = bucket.completed_plays.saturating_add(1);
        }
        if let Some(artist_id) = artist_id {
            let artist_rank = artist_ranks.entry(artist_id).or_default();
            artist_rank.play_count = artist_rank.play_count.saturating_add(1);
            add_listening_seconds(&mut artist_rank.listened_sec, listened_sec);
        }
    }
    drop(rows);
    drop(stmt);

    for (bucket, track_ids) in buckets.iter_mut().zip(bucket_track_ids) {
        bucket.completion_pct = if bucket.plays == 0 {
            0.0
        } else {
            bucket.completed_plays as f64 / bucket.plays as f64 * 100.0
        };
        bucket.unique_tracks = i64::try_from(track_ids.len()).unwrap_or(i64::MAX);
    }

    let unique_tracks = i64::try_from(track_ranks.len()).unwrap_or(i64::MAX);
    let mut ranked_tracks: Vec<_> = track_ranks.into_iter().collect();
    ranked_tracks.sort_by(compare_listening_period_ranks);
    let mut top_tracks = Vec::with_capacity(ranked_tracks.len().min(track_limit));
    for (track_id, rank) in ranked_tracks.into_iter().take(track_limit) {
        let sql = format!("SELECT {} FROM {} WHERE t.id = ?1", TRACK_COLUMNS, TRACK_FROM);
        if let Some(track) = conn
            .query_row(&sql, params![track_id], |row| {
                Ok(ListeningPeriodTopTrack {
                    track: map_track_at(row, 0)?,
                    listened_sec: rank.listened_sec,
                    play_count: rank.play_count,
                })
            })
            .optional()
            .map_err(db_err)?
        {
            top_tracks.push(track);
        }
    }
    let top_track = top_tracks.first().cloned();

    let unique_artists = i64::try_from(artist_ranks.len()).unwrap_or(i64::MAX);
    let mut ranked_artists: Vec<_> = artist_ranks.into_iter().collect();
    ranked_artists.sort_by(compare_listening_period_ranks);
    let mut top_artists = Vec::with_capacity(ranked_artists.len().min(artist_limit));
    for (artist_id, rank) in ranked_artists.into_iter().take(artist_limit) {
        let sql = format!("SELECT {} FROM artists ar WHERE ar.id = ?1", ARTIST_COLUMNS);
        if let Some(artist) = conn.query_row(&sql, params![artist_id], |row| {
            Ok(ListeningPeriodTopArtist {
                artist: map_artist(row)?,
                listened_sec: rank.listened_sec,
                play_count: rank.play_count,
            })
        })
        .optional()
        .map_err(db_err)? {
            top_artists.push(artist);
        }
    }

    let previous_active_at = if let Some(reference) = reference_before {
        conn.query_row(
            &format!("SELECT MAX(h.played_at) FROM listening_history h \
             JOIN tracks t ON t.id = h.track_id WHERE h.played_at >= 0 AND h.played_at < ?1 {filter}"),
            rusqlite::params_from_iter(std::iter::once(reference).chain(entity_id).chain(playlist_id)),
            |row| row.get::<_, Option<i64>>(0),
        )
        .map_err(db_err)?
    } else {
        None
    };

    let period = ListeningPeriodStats {
        from: boundaries[0],
        to: boundaries[boundaries.len() - 1],
        previous_active_at,
        total_listened_sec,
        plays,
        completed_plays,
        completion_pct: if plays == 0 {
            0.0
        } else {
            completed_plays as f64 / plays as f64 * 100.0
        },
        unique_tracks,
        buckets,
        top_tracks,
        top_track,
        top_artist: top_artists.first().cloned(),
    };
    Ok(ListeningPeriodReport {
        period,
        unique_artists,
        top_artists,
    })
}

struct YearListeningPatterns {
    genres: Vec<crate::models::YearRecapTopGenre>,
    artist_genre: Option<crate::models::YearRecapTopGenre>,
    replay: Option<ListeningPeriodTopTrack>,
    cover_plays: i64,
    top_cover: Option<Track>,
    artist_tracks: Vec<ListeningPeriodTopTrack>,
    cover_tracks: Vec<ListeningPeriodTopTrack>,
    genre_track: Option<ListeningPeriodTopTrack>,
    genre_tracks: Vec<ListeningPeriodTopTrack>,
}

struct YearMoments {
    first_play: Option<crate::models::YearRecapMoment>,
    return_plays: Vec<crate::models::YearRecapMoment>,
    month_tracks: Vec<Option<ListeningPeriodTopTrack>>,
}

fn fetch_year_moments(conn: &Connection, boundaries: &[i64]) -> Result<YearMoments, String> {
    use crate::models::YearRecapMoment;
    const MIN_RETURN_GAP: i64 = 14 * 86_400;
    let mut first = None;
    let mut track_gaps = HashMap::<i64, (i64, Option<(i64, i64)>)>::new();
    let mut month_ranks = vec![None; boundaries.len() - 1];
    let mut current_month = 0;
    let mut track_ranks = HashMap::<i64, ListeningPeriodRank>::new();
    let mut stmt = conn.prepare(
        "SELECT h.track_id, h.played_at, h.listened_sec FROM listening_history h JOIN tracks t ON t.id = h.track_id
         WHERE h.played_at >= ?1 AND h.played_at < ?2 ORDER BY h.played_at, h.id",
    ).map_err(db_err)?;
    let mut rows = stmt.query(params![boundaries[0], boundaries[boundaries.len() - 1]]).map_err(db_err)?;
    while let Some(row) = rows.next().map_err(db_err)? {
        let track_id: i64 = row.get(0).map_err(db_err)?;
        let played_at: i64 = row.get(1).map_err(db_err)?;
        let month = boundaries.partition_point(|edge| *edge <= played_at) - 1;
        if month != current_month {
            month_ranks[current_month] = track_ranks.drain().min_by(compare_listening_period_ranks);
            current_month = month;
        }
        let listened = row.get::<_, Option<f64>>(2).map_err(db_err)?.unwrap_or(0.0);
        let rank = track_ranks.entry(track_id).or_default();
        add_listening_seconds(&mut rank.listened_sec, listened);
        rank.play_count = rank.play_count.saturating_add(1);
        first.get_or_insert((track_id, played_at));
        let (previous, longest) = track_gaps.entry(track_id).or_insert((played_at, None));
        let gap = played_at - *previous;
        if gap >= MIN_RETURN_GAP && longest.is_none_or(|(from, to)| gap > to - from) {
            *longest = Some((*previous, played_at));
        }
        *previous = played_at;
    }
    drop(rows);
    drop(stmt);
    month_ranks[current_month] = track_ranks.into_iter().min_by(compare_listening_period_ranks);
    let month_tracks = month_ranks.into_iter().map(|rank| {
        rank.map(|(id, rank)| load_recap_rank(conn, id, rank.play_count, rank.listened_sec))
            .transpose().map(Option::flatten)
    }).collect::<Result<Vec<_>, _>>()?;

    let first_play = match first {
        Some((id, played_at)) => recap_track_by_id(conn, id)?.map(|track| YearRecapMoment { track, played_at, previous_at: None }),
        None => None,
    };
    let mut ranked: Vec<_> = track_gaps
        .into_iter()
        .filter_map(|(id, (_, gap))| gap.map(|(from, to)| (id, from, to)))
        .collect();
    ranked.sort_unstable_by_key(|&(id, from, to)| (std::cmp::Reverse(to - from), to, id));
    let mut return_plays = Vec::with_capacity(ranked.len().min(6));
    for (id, previous, played_at) in ranked.into_iter().take(6) {
        if let Some(track) = recap_track_by_id(conn, id)? {
            return_plays.push(YearRecapMoment { track, played_at, previous_at: Some(previous) });
        }
    }
    Ok(YearMoments { first_play, return_plays, month_tracks })
}

fn recap_track_by_id(conn: &Connection, id: i64) -> Result<Option<Track>, String> {
    let sql = format!("SELECT {} FROM {} WHERE t.id = ?1", TRACK_COLUMNS, TRACK_FROM);
    conn.query_row(&sql, params![id], |row| map_track_at(row, 0)).optional().map_err(db_err)
}

fn load_recap_rank(
    conn: &Connection,
    id: i64,
    play_count: i64,
    listened_sec: f64,
) -> Result<Option<ListeningPeriodTopTrack>, String> {
    recap_track_by_id(conn, id).map(|track| {
        track.map(|track| ListeningPeriodTopTrack { track, listened_sec, play_count })
    })
}

fn recap_genres(raw: &str) -> HashSet<String> {
    raw.split([',', ';', '|'])
        .filter_map(|part| {
            let label = part.to_lowercase().replace(['-', '–', '—', '_'], " ").replace('ё', "е");
            let words = label.split_whitespace().collect::<Vec<_>>().join(" ");
            let name = match words.as_str() {
                "" | "unknown" | "none" | "other" | "music" | "неизвестно" | "музыка" => return None,
                "hiphop" | "hip hop" | "hip hop/rap" | "hip hop & rap" | "хип хоп" => "Hip-hop",
                "indie rock" | "инди рок" => "Indie Rock",
                "alternative rock" | "alt rock" | "альтернативный рок" => "Alternative Rock",
                "rnb" | "r&b" | "r&b/soul" | "r&b & soul" => "R&B",
                "drum and bass" | "drum & bass" | "drum n bass" | "drum bass" | "dnb" => "Drum & Bass",
                "lofi" | "lo fi" => "Lo-fi",
                _ => words.as_str(),
            };
            Some(name.to_string())
        })
        .collect()
}

fn has_explicit_cover_marker(title: &str) -> bool {
    let title = title.to_lowercase();
    title.split(['(', '[', '{']).skip(1).any(|segment| {
        let Some((marker, _)) = segment.split_once([')', ']', '}']) else { return false };
        let marker = marker.trim();
        matches!(marker, "cover" | "кавер")
            || marker.starts_with("cover by ")
            || marker.starts_with("cover of ")
            || marker.starts_with("кавер на ")
    })
}

fn year_listening_patterns(
    conn: &Connection,
    start: i64,
    end: i64,
    total_seconds: f64,
    leading_artist_id: Option<i64>,
) -> Result<YearListeningPatterns, String> {
    use crate::models::YearRecapTopGenre;
    let mut genres = HashMap::<String, YearRecapTopGenre>::new();
    let mut artist_genres = HashMap::<String, YearRecapTopGenre>::new();
    const GENRE_TRACK_LIMIT: usize = 6;
    let mut genre_ranks = HashMap::<String, Vec<(i64, ListeningPeriodRank)>>::new();
    let mut artist_seconds = 0.0;
    let mut cover_plays = 0i64;
    const COVER_LIMIT: usize = 6;
    let mut cover_ranks = Vec::with_capacity(COVER_LIMIT);
    let mut artist_ranks = Vec::new();
    let mut replay = None;
    {
        let mut stmt = conn.prepare(
            "SELECT h.track_id, t.genre, t.title, COUNT(*),
                    SUM(CASE WHEN h.listened_sec >= 0 AND h.listened_sec <= ?3 THEN h.listened_sec ELSE 0 END),
                    t.artist_id
             FROM listening_history h JOIN tracks t ON t.id = h.track_id
             WHERE h.played_at >= ?1 AND h.played_at < ?2
             GROUP BY h.track_id
             ORDER BY 4 DESC, 5 DESC, h.track_id ASC",
        ).map_err(db_err)?;
        let mut rows = stmt.query(params![start, end, f64::MAX]).map_err(db_err)?;
        while let Some(row) = rows.next().map_err(db_err)? {
            let id: i64 = row.get(0).map_err(db_err)?;
            let genre: Option<String> = row.get(1).map_err(db_err)?;
            let title: String = row.get(2).map_err(db_err)?;
            let plays: i64 = row.get(3).map_err(db_err)?;
            let seconds = row.get::<_, f64>(4).map_err(db_err)?.min(f64::MAX);
            let artist_id: Option<i64> = row.get(5).map_err(db_err)?;
            let leading_artist = leading_artist_id.is_some() && artist_id == leading_artist_id;
            replay.get_or_insert((id, plays, seconds));
            if has_explicit_cover_marker(&title) {
                cover_plays = cover_plays.saturating_add(plays);
                if cover_ranks.len() < COVER_LIMIT {
                    cover_ranks.push((id, plays, seconds));
                }
            }
            if leading_artist {
                add_listening_seconds(&mut artist_seconds, seconds);
                artist_ranks.push((id, plays, seconds));
            }
            if seconds <= 0.0 { continue; }
            let tags = genre.as_deref().map(recap_genres).unwrap_or_default();
            if tags.is_empty() { continue; }
            let seconds_per_tag = seconds / tags.len() as f64;
            for genre in tags {
                let rank = (id, ListeningPeriodRank { listened_sec: seconds, play_count: plays });
                let ranked = genre_ranks.entry(genre.clone()).or_default();
                let index = ranked.partition_point(|entry| compare_listening_period_ranks(entry, &rank).is_lt());
                if index < GENRE_TRACK_LIMIT {
                    ranked.insert(index, rank);
                    ranked.truncate(GENRE_TRACK_LIMIT);
                }
                if leading_artist {
                    record_year_genre(&mut artist_genres, genre.clone(), plays, seconds_per_tag);
                }
                record_year_genre(&mut genres, genre, plays, seconds_per_tag);
            }
        }
    }

    let mut genres = rank_year_genres(genres, total_seconds);
    genres.truncate(8);
    let artist_genre = rank_year_genres(artist_genres, artist_seconds)
        .into_iter().find(|genre| genre.unique_tracks >= 2 && genre.plays >= 3);

    artist_ranks.sort_unstable_by(|a, b| {
        b.2.total_cmp(&a.2).then_with(|| b.1.cmp(&a.1)).then_with(|| a.0.cmp(&b.0))
    });
    let load_rank = |(id, play_count, listened_sec)| load_recap_rank(conn, id, play_count, listened_sec);
    let genre_tracks = genres.iter()
        .find(|genre| genre.unique_tracks >= 2 && genre.plays >= 3)
        .and_then(|genre| genre_ranks.get(&genre.genre))
        .into_iter().flatten()
        .filter_map(|(id, rank)| load_recap_rank(conn, *id, rank.play_count, rank.listened_sec).transpose())
        .collect::<Result<Vec<_>, _>>()?;
    let genre_track = genre_tracks.first().cloned();
    let replay = replay.map(load_rank).transpose()?.flatten();
    let cover_tracks = cover_ranks.into_iter().filter_map(|rank| load_rank(rank).transpose())
        .collect::<Result<Vec<_>, _>>()?;
    let artist_tracks = artist_ranks.into_iter().take(5).filter_map(|rank| load_rank(rank).transpose())
        .collect::<Result<Vec<_>, _>>()?;
    let top_cover = cover_tracks.first().map(|entry| entry.track.clone());
    Ok(YearListeningPatterns { genres, artist_genre, replay, cover_plays, top_cover, artist_tracks, cover_tracks, genre_track, genre_tracks })
}

fn record_year_genre(
    genres: &mut HashMap<String, crate::models::YearRecapTopGenre>,
    genre: String,
    plays: i64,
    seconds: f64,
) {
    let entry = genres.entry(genre.clone()).or_insert(crate::models::YearRecapTopGenre {
        genre, listened_sec: 0.0, plays: 0, unique_tracks: 0, share_pct: 0.0,
    });
    add_listening_seconds(&mut entry.listened_sec, seconds);
    entry.plays = entry.plays.saturating_add(plays);
    entry.unique_tracks += 1;
}

fn rank_year_genres(
    genres: HashMap<String, crate::models::YearRecapTopGenre>,
    total_seconds: f64,
) -> Vec<crate::models::YearRecapTopGenre> {
    let mut genres: Vec<_> = genres.into_values().filter(|genre| genre.listened_sec > 0.0).collect();
    for genre in &mut genres {
        genre.share_pct = (genre.listened_sec / total_seconds.max(f64::EPSILON) * 100.0).min(100.0);
    }
    genres.sort_by(|a, b| {
        b.listened_sec.total_cmp(&a.listened_sec)
            .then_with(|| b.plays.cmp(&a.plays))
            .then_with(|| a.genre.cmp(&b.genre))
    });
    genres
}

fn fetch_history_entries(
    conn: &Connection,
    where_clause: &str,
    mut args: Vec<Value>,
    limit: i64,
    offset: i64,
) -> Result<Vec<HistoryEntryDto>, String> {
    let mut sql = format!(
        "SELECT h.id, h.track_id, h.played_at, h.start_sec, h.listened_sec, h.completed, h.skipped, {} FROM {}",
        TRACK_COLUMNS, HISTORY_TRACKS_FROM
    );
    if !where_clause.is_empty() {
        sql.push_str(" WHERE ");
        sql.push_str(where_clause);
    }
    sql.push_str(" ORDER BY h.played_at DESC, h.id DESC");
    sql.push_str(&format!(" LIMIT ?{} OFFSET ?{}", args.len() + 1, args.len() + 2));
    args.push(Value::Integer(limit));
    args.push(Value::Integer(offset));
    let mut stmt = conn.prepare(&sql).map_err(db_err)?;
    let mapped = stmt
        .query_map(params_from_iter(args), |row| {
            Ok(HistoryEntryDto {
                id: row.get(0)?,
                track_id: row.get(1)?,
                played_at: row.get(2)?,
                start_sec: row.get(3)?,
                listened_sec: row.get(4)?,
                completed: row.get(5)?,
                skipped: row.get(6)?,
                track: map_track_at(row, 7)?,
            })
        })
        .map_err(db_err)?;
    let mut entries = Vec::new();
    for row in mapped {
        entries.push(row.map_err(db_err)?);
    }
    Ok(entries)
}

/// Albums and artists exist only to hang tracks off, so a removal that empties one
/// should take it with it. Shared by every path that deletes tracks.
fn prune_orphans(conn: &Connection) -> Result<(), String> {
    conn.execute(
        "DELETE FROM albums WHERE id NOT IN \
         (SELECT DISTINCT album_id FROM tracks WHERE album_id IS NOT NULL)",
        [],
    )
    .map_err(db_err)?;
    conn.execute(
        "DELETE FROM artists WHERE id NOT IN \
         (SELECT DISTINCT artist_id FROM tracks WHERE artist_id IS NOT NULL) \
         AND id NOT IN (SELECT DISTINCT artist_id FROM albums WHERE artist_id IS NOT NULL)",
        [],
    )
    .map_err(db_err)?;
    Ok(())
}

fn merge_local_duplicate(conn: &Connection, keep_id: i64, duplicate_id: i64) -> Result<(), String> {
    conn.execute(
        "UPDATE playlist_tracks SET track_id = ?1 WHERE track_id = ?2",
        params![keep_id, duplicate_id],
    ).map_err(db_err)?;
    conn.execute(
        "UPDATE listening_history SET track_id = ?1 WHERE track_id = ?2",
        params![keep_id, duplicate_id],
    ).map_err(db_err)?;
    conn.execute(
        "INSERT OR IGNORE INTO recommendation_manual_memberships(playlist_id, track_id) \
         SELECT playlist_id, ?1 FROM recommendation_manual_memberships WHERE track_id = ?2",
        params![keep_id, duplicate_id],
    ).map_err(db_err)?;

    // Copy singleton user data only when the older row has no saved version.
    conn.execute(
        "INSERT OR IGNORE INTO track_lyrics_override(track_id, provider, source_artist, source_title, lrc, offset_ms, updated_at) \
         SELECT ?1, provider, source_artist, source_title, lrc, offset_ms, updated_at FROM track_lyrics_override WHERE track_id = ?2",
        params![keep_id, duplicate_id],
    ).map_err(db_err)?;
    conn.execute(
        "INSERT OR IGNORE INTO track_lyrics_editor_documents(track_id, document_json, updated_at, provider, source_artist, source_title, lrc, offset_ms) \
         SELECT ?1, document_json, updated_at, provider, source_artist, source_title, lrc, offset_ms FROM track_lyrics_editor_documents WHERE track_id = ?2",
        params![keep_id, duplicate_id],
    ).map_err(db_err)?;
    conn.execute(
        "INSERT OR IGNORE INTO track_loudness(track_id, gain_db, peak_db, checked) \
         SELECT ?1, gain_db, peak_db, checked FROM track_loudness WHERE track_id = ?2",
        params![keep_id, duplicate_id],
    ).map_err(db_err)?;
    conn.execute(
        "INSERT OR IGNORE INTO track_metadata_entity_override(track_id, artist_id, album_id) \
         SELECT ?1, artist_id, album_id FROM track_metadata_entity_override WHERE track_id = ?2",
        params![keep_id, duplicate_id],
    ).map_err(db_err)?;
    conn.execute(
        "INSERT OR IGNORE INTO track_metadata_original(track_id, snapshot_json, captured_at) \
         SELECT ?1, snapshot_json, captured_at FROM track_metadata_original WHERE track_id = ?2",
        params![keep_id, duplicate_id],
    ).map_err(db_err)?;
    conn.execute(
        "INSERT OR IGNORE INTO track_metadata_original_pictures(track_id, tag_type, position, picture_type, mime_type, description, data) \
         SELECT ?1, tag_type, position, picture_type, mime_type, description, data FROM track_metadata_original_pictures WHERE track_id = ?2",
        params![keep_id, duplicate_id],
    ).map_err(db_err)?;
    conn.execute(
        "INSERT OR IGNORE INTO track_metadata_original_state(track_id, source_path, file_size, file_mtime_ns) \
         SELECT ?1, source_path, file_size, file_mtime_ns FROM track_metadata_original_state WHERE track_id = ?2",
        params![keep_id, duplicate_id],
    ).map_err(db_err)?;
    conn.execute(
        "UPDATE tracks SET \
         play_count = play_count + (SELECT play_count FROM tracks WHERE id = ?2), \
         skip_count = skip_count + (SELECT skip_count FROM tracks WHERE id = ?2), \
         added_at = MIN(added_at, (SELECT added_at FROM tracks WHERE id = ?2)), \
         last_played_at = CASE \
             WHEN last_played_at IS NULL THEN (SELECT last_played_at FROM tracks WHERE id = ?2) \
             WHEN (SELECT last_played_at FROM tracks WHERE id = ?2) IS NULL THEN last_played_at \
             ELSE MAX(last_played_at, (SELECT last_played_at FROM tracks WHERE id = ?2)) END, \
         lyrics = COALESCE(lyrics, (SELECT lyrics FROM tracks WHERE id = ?2)) \
         WHERE id = ?1",
        params![keep_id, duplicate_id],
    ).map_err(db_err)?;
    conn.execute("DELETE FROM tracks WHERE id = ?1", params![duplicate_id]).map_err(db_err)?;
    Ok(())
}

fn upsert_track_input(conn: &Connection, input: &TrackInput) -> Result<(), String> {
    // A scan can finish after a tag edit. Ignore inputs read from an earlier
    // file version so they cannot replace the just-committed metadata.
    let Some((live_size, live_mtime_ns)) = file_stamp_precise(Path::new(&input.path)) else {
        return Ok(());
    };
    if live_size != input.file_size || live_mtime_ns != input.modified_at_ns {
        return Ok(());
    }
    let pending_edit: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM track_metadata_edit_journal j JOIN tracks t ON t.id = j.track_id WHERE t.path = ?1)",
            params![input.path],
            |row| row.get(0),
        )
        .map_err(db_err)?;
    if pending_edit {
        return Ok(());
    }

    let prior_stamp: Option<(i64, i64, bool)> = conn
        .query_row(
            "SELECT t.file_size, t.file_mtime_ns, r.track_id IS NOT NULL FROM tracks t
             LEFT JOIN track_audio_replacements r ON r.track_id=t.id WHERE t.path=?1",
            params![input.path],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(db_err)?;
    if let Some((prior_size, prior_mtime_ns, replaced)) = prior_stamp {
        if prior_size != input.file_size || prior_mtime_ns != input.modified_at_ns {
            conn.execute(
                "DELETE FROM track_content_hashes WHERE track_id = (SELECT id FROM tracks WHERE path = ?1)",
                params![input.path],
            )
            .map_err(db_err)?;
            conn.execute(
                "DELETE FROM track_metadata_entity_override WHERE track_id = (SELECT id FROM tracks WHERE path = ?1)",
                params![input.path],
            )
            .map_err(db_err)?;
            conn.execute(
                "DELETE FROM track_metadata_original WHERE track_id = (SELECT id FROM tracks WHERE path = ?1)",
                params![input.path],
            )
            .map_err(db_err)?;
        }
        // Keep the current library metadata, including any edits made
        // since replacement. A rescan only refreshes the audio properties.
        if replaced {
            conn.execute(
                "UPDATE tracks SET file_size=?2, file_mtime_ns=?3, modified_at=?4, duration_sec=COALESCE(?5,duration_sec),
                 folder_id=?6, missing_at=NULL WHERE path=?1",
                params![input.path, input.file_size, input.modified_at_ns, input.modified_at, input.duration_sec, input.folder_id],
            ).map_err(db_err)?;
            return Ok(());
        }
    }

    let entity_override: Option<(Option<i64>, Option<i64>)> = conn
        .query_row(
            "SELECT artist_id, album_id FROM track_metadata_entity_override WHERE track_id = (SELECT id FROM tracks WHERE path = ?1)",
            params![input.path],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(db_err)?;

    let (artist_id, album_id) = if let Some((artist_id, album_id)) = entity_override {
        (artist_id, album_id)
    } else {
        let artist_id = match &input.artist {
            Some(name) => Some(get_or_create_artist(conn, name)?),
            None => None,
        };
        let album_id = match &input.album {
            Some(title) => {
                let album_artist_name = input.album_artist.as_deref().or(input.artist.as_deref());
                let album_artist_id = match album_artist_name {
                    Some(name) => Some(get_or_create_artist(conn, name)?),
                    None => None,
                };
                Some(get_or_create_album(conn, title, album_artist_id)?)
            }
            None => None,
        };
        (artist_id, album_id)
    };
    if let (Some(cover_path), Some(album_id)) = (&input.cover_path, album_id) {
        conn.execute(
            "UPDATE albums SET cover_path = ?1 WHERE id = ?2 AND cover_path IS NULL",
            params![cover_path, album_id],
        )
        .map_err(db_err)?;
    }
    let artist_name = match artist_id {
        Some(id) => conn.query_row("SELECT name FROM artists WHERE id = ?1", params![id], |row| row.get::<_, String>(0)).optional().map_err(db_err)?.unwrap_or_default(),
        None => String::new(),
    };
    let album_title = match album_id {
        Some(id) => conn.query_row("SELECT title FROM albums WHERE id = ?1", params![id], |row| row.get::<_, String>(0)).optional().map_err(db_err)?.unwrap_or_default(),
        None => String::new(),
    };
    let search_text = build_search_text(
        &input.title,
        &artist_name,
        &album_title,
        input.genre.as_deref().unwrap_or(""),
    );
    conn.execute(
        "INSERT INTO tracks(path, folder_id, title, artist_id, album_id, track_number, disc_number, \
         duration_sec, year, genre, cover_path, file_size, modified_at, added_at, lyrics, search_text, file_mtime_ns) \
         VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17) \
         ON CONFLICT(path) DO UPDATE SET \
         title = excluded.title, artist_id = excluded.artist_id, album_id = excluded.album_id, \
         track_number = excluded.track_number, disc_number = excluded.disc_number, \
         duration_sec = excluded.duration_sec, year = excluded.year, genre = excluded.genre, \
         cover_path = excluded.cover_path, file_size = excluded.file_size, \
         modified_at = excluded.modified_at, file_mtime_ns = excluded.file_mtime_ns, folder_id = excluded.folder_id, \
         lyrics = excluded.lyrics, search_text = excluded.search_text, missing_at = NULL",
        params![
            input.path,
            input.folder_id,
            input.title,
            artist_id,
            album_id,
            input.track_number,
            input.disc_number,
            input.duration_sec,
            input.year,
            input.genre,
            input.cover_path,
            input.file_size,
            input.modified_at,
            now(),
            input.lyrics,
            search_text,
            input.modified_at_ns
        ],
    )
    .map_err(db_err)?;

    // ReplayGain tags, when the file carries them. A row is only created for a
    // track that actually has a value, so "needs analysis" stays a simple
    // absence check for everything else. COALESCE on the conflict arm keeps a
    // rescan of an untagged file from wiping what the analyser measured.
    if input.gain_db.is_some() || input.peak_db.is_some() {
        conn.execute(
            "INSERT INTO track_loudness(track_id, gain_db, peak_db, checked) \
             SELECT id, ?2, ?3, 0 FROM tracks WHERE path = ?1 \
             ON CONFLICT(track_id) DO UPDATE SET \
             gain_db = COALESCE(excluded.gain_db, track_loudness.gain_db), \
             peak_db = COALESCE(excluded.peak_db, track_loudness.peak_db)",
            params![input.path, input.gain_db, input.peak_db],
        )
        .map_err(db_err)?;
    }
    Ok(())
}

fn backfill_search_text_conn(conn: &Connection) -> Result<(), String> {
    let sql = "SELECT t.id, t.title, COALESCE(a.name, ''), COALESCE(al.title, ''), COALESCE(t.genre, '') \
               FROM tracks t LEFT JOIN artists a ON a.id = t.artist_id \
               LEFT JOIN albums al ON al.id = t.album_id \
               WHERE t.search_text = '' AND t.title <> ''";
    let mut stmt = conn.prepare(sql).map_err(db_err)?;
    let mapped = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                build_search_text(
                    &row.get::<_, String>(1)?,
                    &row.get::<_, String>(2)?,
                    &row.get::<_, String>(3)?,
                    &row.get::<_, String>(4)?,
                ),
            ))
        })
        .map_err(db_err)?;
    let mut updates: Vec<(i64, String)> = Vec::new();
    for row in mapped {
        updates.push(row.map_err(db_err)?);
    }
    drop(stmt);
    let tx = conn.unchecked_transaction().map_err(db_err)?;
    for (id, text) in &updates {
        tx.execute(
            "UPDATE tracks SET search_text = ?1 WHERE id = ?2",
            params![text, id],
        )
        .map_err(db_err)?;
    }
    tx.commit().map_err(db_err)?;
    Ok(())
}

fn get_or_create_artist(conn: &Connection, name: &str) -> Result<i64, String> {
    let existing: Option<i64> = conn
        .query_row(
            "SELECT id FROM artists WHERE name = ?1 COLLATE NOCASE",
            params![name],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_err)?;
    if let Some(id) = existing {
        return Ok(id);
    }
    conn.execute("INSERT INTO artists(name) VALUES(?1)", params![name])
        .map_err(db_err)?;
    Ok(conn.last_insert_rowid())
}

fn get_or_create_album(conn: &Connection, title: &str, artist_id: Option<i64>) -> Result<i64, String> {
    let existing: Option<i64> = conn
        .query_row(
            "SELECT id FROM albums WHERE title = ?1 COLLATE NOCASE AND artist_id IS ?2",
            params![title, artist_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_err)?;
    if let Some(id) = existing {
        return Ok(id);
    }
    conn.execute(
        "INSERT INTO albums(title, artist_id) VALUES(?1, ?2)",
        params![title, artist_id],
    )
    .map_err(db_err)?;
    Ok(conn.last_insert_rowid())
}

fn shift_playlist_positions(conn: &Connection, playlist_id: i64) -> Result<(), String> {
    conn.execute(
        "UPDATE playlist_tracks SET position = position - 1000000000 WHERE playlist_id = ?1",
        params![playlist_id],
    )
    .map_err(db_err)?;
    Ok(())
}

fn renumber_playlist(conn: &Connection, playlist_id: i64) -> Result<(), String> {
    shift_playlist_positions(conn, playlist_id)?;
    let mut stmt = conn
        .prepare("SELECT id FROM playlist_tracks WHERE playlist_id = ?1 ORDER BY position")
        .map_err(db_err)?;
    let mapped = stmt
        .query_map(params![playlist_id], |row| row.get::<_, i64>(0))
        .map_err(db_err)?;
    let mut ids = Vec::new();
    for row in mapped {
        ids.push(row.map_err(db_err)?);
    }
    drop(stmt);
    for (index, id) in ids.iter().enumerate() {
        conn.execute(
            "UPDATE playlist_tracks SET position = ?1 WHERE id = ?2",
            params![index as i64, id],
        )
        .map_err(db_err)?;
    }
    Ok(())
}

fn resequence_pinned(conn: &Connection) -> Result<(), String> {
    let mut stmt = conn
        .prepare("SELECT id FROM playlists WHERE pinned = 1 ORDER BY pin_order, id")
        .map_err(db_err)?;
    let mapped = stmt
        .query_map([], |row| row.get::<_, i64>(0))
        .map_err(db_err)?;
    let mut ids = Vec::new();
    for row in mapped {
        ids.push(row.map_err(db_err)?);
    }
    drop(stmt);
    for (index, id) in ids.iter().enumerate() {
        conn.execute(
            "UPDATE playlists SET pin_order = ?1 WHERE id = ?2",
            params![index as i64, id],
        )
        .map_err(db_err)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn lyric_timing_metadata_roundtrips_through_saved_editor_version() {
        let (db, dir) = test_db("lyrictiming");
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let path = dir.join("song.mp3");
        std::fs::write(&path, b"database fixture").unwrap();
        let mut input = track_input(path.to_str().unwrap(), folder.id, "Song", Some("Artist"), None);
        let (size, mtime_ns) = file_stamp_precise(&path).unwrap();
        input.file_size = size;
        input.modified_at_ns = mtime_ns;
        input.modified_at = mtime_ns / 1_000_000_000;
        input.duration_sec = Some(10.0);
        db.upsert_scanned_tracks(&[input], &[]).unwrap();
        let track_id: i64 = db.with_conn(|conn| conn.query_row("SELECT id FROM tracks", [], |row| row.get(0)).map_err(db_err)).unwrap();
        let expected = serde_json::json!({"mode":"synced","lines":[{"text":"one","startMs":1000,"endMs":3000,
            "endOrigin":"source","words":[{"text":"one","startMs":1000,"endMs":3000}]}]});
        let document: LyricsEditorDocument = serde_json::from_value(expected.clone()).unwrap();
        db.save_lyrics_editor_document(track_id, "manual", Some("Artist"), Some("Song"), "[00:01.00]one", 500, &document).unwrap();
        let saved = db.get_lyrics_override(track_id).unwrap().unwrap();
        assert_eq!(serde_json::to_value(saved.editor_document.unwrap()).unwrap(), expected);
        assert_eq!(saved.offset_ms, 500);
        db.set_lyrics_override(track_id, "lrclib", None, None, "[00:02.00]other", 0).unwrap();
        let repinned = db.get_lyrics_override(track_id).unwrap().unwrap();
        assert_eq!(serde_json::to_value(repinned.editor_document.unwrap()).unwrap(), expected);
        assert_eq!(repinned.provider, "lrclib");
        assert_eq!(repinned.edited_version.unwrap().lrc, "[00:01.00]one");
        // Matching text/provider is insufficient when the active source identity
        // changed to NULL; the getter must not hide that change with old metadata.
        db.set_lyrics_override(track_id, "manual", None, None, "[00:01.00]one", 1500).unwrap();
        let null_source = db.get_lyrics_override(track_id).unwrap().unwrap();
        assert!(null_source.is_active);
        assert_eq!(null_source.provider, "manual");
        assert_eq!(null_source.lrc, "[00:01.00]one");
        assert_eq!(null_source.source_artist, None);
        assert_eq!(null_source.source_title, None);
        let retained = null_source.edited_version.unwrap();
        assert_eq!(retained.source_artist.as_deref(), Some("Artist"));
        assert_eq!(retained.source_title.as_deref(), Some("Song"));
        db.clear_lyrics_override(track_id).unwrap();
        let inactive = db.get_lyrics_override(track_id).unwrap().unwrap();
        assert!(!inactive.is_active);
        assert_eq!(inactive.source_artist.as_deref(), Some("Artist"));
        assert_eq!(inactive.source_title.as_deref(), Some("Song"));
        // Normalized crossing-zero metadata is valid at the actual native save
        // boundary and remains intact on read. No zero-duration word is accepted.
        let clipped = serde_json::json!({"mode":"synced","lines":[{"text":"one two","startMs":0,"endMs":1000,
            "endOrigin":"source","words":[{"text":"one ","startMs":0,"endMs":null},
                {"text":"two","startMs":0,"endMs":1000}]}]});
        let clipped_document: LyricsEditorDocument = serde_json::from_value(clipped.clone()).unwrap();
        db.save_lyrics_editor_document(track_id, "manual", None, None, "[00:00.00]one two", 0, &clipped_document).unwrap();
        let saved_clipped = db.get_lyrics_override(track_id).unwrap().unwrap();
        assert_eq!(serde_json::to_value(saved_clipped.editor_document.unwrap()).unwrap(), clipped);
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn lyric_timing_validation_rejects_invalid_words_and_preserves_overlap() {
        let document: super::LyricsEditorDocument = serde_json::from_value(serde_json::json!({
            "mode":"synced","lines":[
                {"text":"one","startMs":1000,"endMs":6000,"endOrigin":"manual",
                    "words":[{"text":"one","startMs":1000,"endMs":900}]},
                {"text":"two","startMs":4000,"endMs":7000,"endOrigin":"manual"}
            ]
        })).unwrap();
        assert!(super::validate_lyrics_editor_document(&document, Some(10.0)).is_err());
        let valid: super::LyricsEditorDocument = serde_json::from_value(serde_json::json!({
            "mode":"synced","lines":[
                {"text":"one","startMs":1000,"endMs":6000,"endOrigin":"manual"},
                {"text":"two","startMs":4000,"endMs":7000,"endOrigin":"manual"}
            ]
        })).unwrap();
        assert!(super::validate_lyrics_editor_document(&valid, Some(10.0)).is_ok());
    }

    use super::*;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    static DIR_SEQ: AtomicU64 = AtomicU64::new(0);

    fn test_dir(tag: &str) -> PathBuf {
        let seq = DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .subsec_nanos();
        let dir = std::env::temp_dir().join(format!(
            "tempo_db_{}_{}_{}_{}",
            tag,
            std::process::id(),
            nanos,
            seq
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn test_db(tag: &str) -> (Db, PathBuf) {
        let dir = test_dir(tag);
        let db = Db::open_at(&dir.join("tempo.db")).unwrap();
        (db, dir)
    }

    #[test]
    fn replacement_keeps_identity_metadata_and_hides_old_path_on_rescan() {
        let (db, dir) = test_db("audio-replacement");
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let old = fixture_file(&dir, "old.mp3");
        let mut original = track_input(&old, folder.id, "User title", Some("User artist"), Some("User album"));
        original.cover_path = Some("old-cover.jpg".into());
        db.upsert_scanned_tracks(&[original], &[]).unwrap();
        let id = db.find_track_id_by_path(&old).unwrap().unwrap();
        let playlist = db.create_playlist("Keep identity").unwrap();
        db.playlist_add_track(playlist.id, id).unwrap();
        db.like_track(id).unwrap();
        let replacement = fixture_file(&dir, "replacement.flac");
        let stamp = file_stamp_precise(Path::new(&replacement)).unwrap();
        db.replace_local_track_audio(id, &old, &replacement, stamp.0, stamp.1, Some(99.0)).unwrap();
        let mut rescanned = track_input(&replacement, folder.id, "Filename metadata", Some("Wrong artist"), Some("Wrong album"));
        rescanned.duration_sec = Some(99.0);
        db.upsert_scanned_tracks(std::slice::from_ref(&rescanned), &[]).unwrap();
        assert_eq!(db.get_playlist_tracks(playlist.id).unwrap()[0].track.id, id);
        assert_eq!(db.list_liked_track_ids().unwrap(), vec![id]);
        let updated = db.get_tracks_by_ids(&[id]).unwrap().remove(0);
        assert_eq!(updated.path, replacement);
        assert_eq!(updated.title, "User title");
        assert_eq!(updated.artist_name.as_deref(), Some("User artist"));
        assert_eq!(updated.album_title.as_deref(), Some("User album"));
        assert_eq!(updated.cover_path.as_deref(), Some("old-cover.jpg"));
        assert_eq!(updated.duration_sec, Some(99.0));
        db.with_conn(|conn| {
            conn.execute("UPDATE tracks SET title='Edited later' WHERE id=?1", params![id]).map_err(db_err)?;
            Ok(())
        }).unwrap();
        db.upsert_scanned_tracks(&[], &[rescanned]).unwrap();
        assert_eq!(db.get_tracks_by_ids(&[id]).unwrap()[0].title, "Edited later");
        assert_eq!(db.find_track_id_by_path(&old).unwrap(), None);
        assert_eq!(db.list_hidden_tracks().unwrap().iter().filter(|row| row.path == old).count(), 1);
        drop(db);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn library_overview_counts_sources_and_keeps_distinct_covers() {
        let (db, dir) = test_db("library_overview");
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let inputs = (0..3).map(|i| {
            let path = fixture_file(&dir, &format!("song-{i}.mp3"));
            let mut input = track_input(&path, folder.id, "Song", Some("Artist"), None);
            if i != 0 {
                input.cover_path = Some("shared.jpg".into());
            }
            input
        }).collect::<Vec<_>>();
        let local_bytes: i64 = inputs.iter().map(|track| track.file_size).sum();
        db.upsert_scanned_tracks(&inputs, &[]).unwrap();
        db.upsert_yt_track("saved", "Saved", "Band", "", 60000, Some("other.jpg"), Some(150)).unwrap();
        db.upsert_yt_track("stream", "Stream", "Other", "", 60000, None, None).unwrap();
        let (totals, covers) = db.library_overview(Some(7)).unwrap();
        assert_eq!((totals.track_count, totals.artist_count, totals.duration_sec), (4, 2, 600));
        assert_eq!((totals.local_count, totals.youtube_count, totals.soundcloud_count), (3, 1, 0));
        assert_eq!((totals.local_bytes, totals.youtube_bytes), (local_bytes, 150));
        assert_eq!(covers.len(), 2);
        assert!(covers.iter().all(|track| track.cover_path.is_some()));
        drop(db);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn library_overview_samples_unique_covers_across_full_visible_library_by_seed() {
        let (db, dir) = test_db("library_overview_sampling");
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let inputs = (0..320).map(|i| {
            let path = fixture_file(&dir, &format!("cover-{i}.mp3"));
            let mut input = track_input(&path, folder.id, &format!("Song {i}"), Some("Artist"), None);
            input.cover_path = Some(if i < 80 { format!("shared-{}.jpg", i % 4) } else { format!("cover-{i}.jpg") });
            input
        }).collect::<Vec<_>>();
        db.upsert_scanned_tracks(&inputs, &[]).unwrap();

        let (_, first) = db.library_overview(Some(1234)).unwrap();
        let (_, repeated) = db.library_overview(Some(1234)).unwrap();
        let (_, other_seed) = db.library_overview(Some(5678)).unwrap();
        assert_eq!(first.len(), 48);
        let paths = first.iter().map(|track| track.cover_path.as_ref().unwrap()).collect::<HashSet<_>>();
        assert_eq!(paths.len(), first.len());
        assert!(paths.iter().any(|path| path.starts_with("shared-")));
        assert_eq!(first.iter().map(|track| track.id).collect::<Vec<_>>(), repeated.iter().map(|track| track.id).collect::<Vec<_>>());
        assert_ne!(first.iter().map(|track| track.id).collect::<HashSet<_>>(), other_seed.iter().map(|track| track.id).collect::<HashSet<_>>());
        drop(db);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn library_tracks_applies_filters_search_and_all_sorts() {
        let (db, dir) = test_db("libraryfilters");
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let path = fixture_file(&dir, "Ete.mp3");
        let mut input = track_input(&path, folder.id, "Été Song", Some("Artist"), None);
        input.duration_sec = Some(123.0);
        db.upsert_scanned_tracks(&[input], &[]).unwrap();
        let id: i64 = db
            .with_conn(|conn| {
                conn.query_row("SELECT id FROM tracks", [], |row| row.get(0))
                    .map_err(db_err)
            })
            .unwrap();
        db.like_track(id).unwrap();
        for sort in ["added", "title", "artist", "duration", "plays"] {
            let rows = db
                .library_tracks("song", 20, 0, sort, "local", "likes")
                .unwrap();
            assert_eq!(rows.len(), 1, "sort={sort}");
            assert_eq!(rows[0].id, id);
        }
        assert!(db
            .library_tracks("missing", 20, 0, "title", "all", "all")
            .unwrap()
            .is_empty());
        assert_eq!(
            db.library_tracks("", 20, 0, "added", "local", "recent")
                .unwrap()
                .len(),
            1
        );
        assert_eq!(
            db.library_tracks("", 20, 0, "added", "local", "popular")
                .unwrap()
                .len(),
            0
        );
        assert_eq!(
            db.library_tracks("", 20, 0, "added", "local", "unplayed")
                .unwrap()
                .len(),
            1
        );
        assert!(db.library_artist_plays().unwrap().is_empty());
        drop(db);
        let _ = std::fs::remove_dir_all(dir);
    }

    fn fixture_file(dir: &Path, name: &str) -> String {
        let path = dir.join(name);
        std::fs::write(&path, [0u8; 1024]).unwrap();
        std::fs::OpenOptions::new().write(true).open(&path).unwrap().set_times(
            std::fs::FileTimes::new().set_modified(UNIX_EPOCH + std::time::Duration::from_secs(111)),
        ).unwrap();
        path.to_str().unwrap().to_owned()
    }

    fn track_input(
        path: &str,
        folder_id: i64,
        title: &str,
        artist: Option<&str>,
        album: Option<&str>,
    ) -> TrackInput {
        let stamp = file_stamp_precise(Path::new(path)).expect("existing media fixture");
        TrackInput {
            path: path.to_string(),
            folder_id,
            title: title.to_string(),
            artist: artist.map(|s| s.to_string()),
            album: album.map(|s| s.to_string()),
            album_artist: None,
            track_number: Some(1),
            disc_number: Some(1),
            duration_sec: Some(180.0),
            year: Some(2020),
            genre: Some("Rock".to_string()),
            cover_path: None,
            file_size: stamp.0,
            modified_at: stamp.1 / 1_000_000_000,
            modified_at_ns: stamp.1,
            lyrics: None,
            gain_db: None,
            peak_db: None,
        }
    }

    #[test]
    fn listening_period_boundary_validation_is_bounded_and_strict() {
        assert!(validate_listening_period_boundaries(&[]).is_err());
        assert!(validate_listening_period_boundaries(&[10]).is_err());
        assert!(validate_listening_period_boundaries(&[10, 10]).is_err());
        assert!(validate_listening_period_boundaries(&[11, 10]).is_err());
        assert!(validate_listening_period_boundaries(&[-1, 1]).is_err());
        assert!(validate_listening_period_boundaries(&[0, LISTENING_PERIOD_MAX_TIMESTAMP + 1]).is_err());
        assert!(validate_listening_period_boundaries(&[0, LISTENING_PERIOD_MAX_SPAN_SECS + 1]).is_err());

        let max_buckets: Vec<i64> = (0..=LISTENING_PERIOD_MAX_BUCKETS as i64).collect();
        assert!(validate_listening_period_boundaries(&max_buckets).is_ok());
        let too_many_boundaries: Vec<i64> = (0..=LISTENING_PERIOD_MAX_BUCKETS as i64 + 1).collect();
        assert!(validate_listening_period_boundaries(&too_many_boundaries).is_err());

        // Local-calendar days may be 23 or 25 hours across daylight-saving changes.
        assert!(validate_listening_period_boundaries(&[1_000_000, 1_000_000 + 23 * 3600]).is_ok());
        assert!(validate_listening_period_boundaries(&[1_000_000, 1_000_000 + 25 * 3600]).is_ok());
    }

    #[test]
    fn hide_track_blacklists_the_path_and_prunes_orphans() {
        let (db, dir) = test_db("hide");
        let media_0 = fixture_file(&dir, "junk.mp3");
        let media_1 = fixture_file(&dir, "keep.mp3");
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let junk = track_input(&media_0, folder.id, "Junk", Some("Noise"), Some("Sounds"));
        let keeper = track_input(&media_1, folder.id, "Keeper", Some("Band"), Some("LP"));
        db.upsert_scanned_tracks(&[junk, keeper], &[]).unwrap();
        let junk_id = db.find_track_id_by_path(&media_0).unwrap().unwrap();

        let path = db.hide_track(junk_id).unwrap();

        assert_eq!(path, media_0);
        assert_eq!(db.count_tracks().unwrap(), 1);
        assert!(db.find_track_id_by_path(&media_0).unwrap().is_none());
        // "Noise"/"Sounds" only existed for that track, so they go with it, while the
        // keeper's own album and artist stay
        let hidden = db.list_hidden_tracks().unwrap();
        assert_eq!(hidden.len(), 1);
        assert_eq!(hidden[0].title.as_deref(), Some("Junk"));
        let counts: (i64, i64) = db
            .with_conn(|c| {
                Ok((
                    c.query_row("SELECT COUNT(*) FROM artists", [], |r| r.get(0)).map_err(db_err)?,
                    c.query_row("SELECT COUNT(*) FROM albums", [], |r| r.get(0)).map_err(db_err)?,
                ))
            })
            .unwrap();
        assert_eq!(counts, (1, 1));

        // the scanner gets lowercased paths, whatever the row was stored as
        let lowered = db.list_hidden_paths().unwrap();
        assert!(lowered.contains(&media_0.to_lowercase()));

        // hiding is idempotent and a second hide of a gone id is an error, not a panic
        assert!(db.hide_track(junk_id).is_err());

        db.unhide_track(&media_0.to_ascii_uppercase()).unwrap();
        assert!(db.list_hidden_tracks().unwrap().is_empty());

        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn migrations_are_idempotent() {
        let (db, dir) = test_db("migrate");
        let version: i64 = db
            .with_conn(|c| c.query_row("PRAGMA user_version", [], |r| r.get(0)).map_err(db_err))
            .unwrap();
        assert_eq!(version, MIGRATIONS.len() as i64);
        db.add_library_folder(r"C:\persist").unwrap();
        drop(db);
        let reopened = Db::open_at(&dir.join("tempo.db")).unwrap();
        let version_again: i64 = reopened
            .with_conn(|c| c.query_row("PRAGMA user_version", [], |r| r.get(0)).map_err(db_err))
            .unwrap();
        assert_eq!(version_again, MIGRATIONS.len() as i64);
        let folders = reopened.list_library_folders().unwrap();
        assert_eq!(folders.len(), 1);
        assert_eq!(folders[0].path, r"C:\persist");
        let table_count: i64 = reopened
            .with_conn(|c| {
                c.query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN \
                     ('library_folders','artists','albums','tracks','playlists','playlist_tracks','listening_history')",
                    [],
                    |r| r.get(0),
                )
                .map_err(db_err)
            })
            .unwrap();
        assert_eq!(table_count, 7);
        drop(reopened);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn folder_crud_reports_track_count() {
        let (db, dir) = test_db("folders");
        let first = db.add_library_folder(r"C:\music\one").unwrap();
        assert!(first.enabled);
        let duplicate = db.add_library_folder(r"C:\music\one").unwrap();
        assert_eq!(first.id, duplicate.id);
        let second = db.add_library_folder(r"C:\music\two").unwrap();
        assert_ne!(first.id, second.id);
        db.with_conn(|c| {
            c.execute(
                "INSERT INTO tracks(path, folder_id, title, added_at) VALUES(?1, ?2, 'T', ?3)",
                params![r"C:\music\one\t.mp3", first.id, now()],
            )
            .map_err(db_err)
        })
        .unwrap();
        let folders = db.list_library_folders().unwrap();
        assert_eq!(folders.len(), 2);
        let counts: HashMap<i64, i64> =
            folders.iter().map(|f| (f.id, f.track_count.unwrap())).collect();
        assert_eq!(counts[&first.id], 1);
        assert_eq!(counts[&second.id], 0);
        db.remove_library_folder(first.id).unwrap();
        let folders = db.list_library_folders().unwrap();
        assert_eq!(folders.len(), 1);
        assert_eq!(folders[0].id, second.id);
        assert_eq!(db.count_tracks().unwrap(), 0);
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn scan_upsert_and_stamp_flow() {
        let (db, dir) = test_db("scan");
        let media_0 = fixture_file(&dir, "a.mp3");
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let fresh = track_input(&media_0, folder.id, "Song A", Some("Artist X"), Some("Album Y"));
        let counts = db.upsert_scanned_tracks(&[fresh], &[]).unwrap();
        assert_eq!(counts, (1, 0));
        let stamps = db.list_file_stamps(folder.id).unwrap();
        assert!(stamps.contains_key(&media_0));
        assert_eq!(stamps[&media_0].size, 1024);
        assert_eq!(stamps[&media_0].mtime_ns, 111_000_000_000);
        let file = std::fs::OpenOptions::new().write(true).open(&media_0).unwrap();
        file.set_len(2048).unwrap();
        file.set_times(std::fs::FileTimes::new().set_modified(
            UNIX_EPOCH + std::time::Duration::from_secs(222),
        )).unwrap();
        drop(file);
        let mut changed =
            track_input(&media_0, folder.id, "Song A Remastered", Some("Artist X"), Some("Album Y"));
        changed.cover_path = Some(r"C:\covers\y.jpg".to_string());
        let counts = db.upsert_scanned_tracks(&[], &[changed]).unwrap();
        assert_eq!(counts, (0, 1));
        let tracks = db.list_tracks("", 10, 0).unwrap();
        assert_eq!(tracks.len(), 1);
        assert_eq!(tracks[0].title, "Song A Remastered");
        assert_eq!(tracks[0].file_size, 2048);
        assert_eq!(tracks[0].modified_at, 222);
        assert_eq!(tracks[0].added_at > 0, true);
        assert_eq!(tracks[0].source, "local");
        assert_eq!(tracks[0].artist_name.as_deref(), Some("Artist X"));
        assert_eq!(tracks[0].album_title.as_deref(), Some("Album Y"));
        let album_cover: Option<String> = db
            .with_conn(|c| {
                c.query_row(
                    "SELECT cover_path FROM albums WHERE title = 'Album Y'",
                    [],
                    |r| r.get(0),
                )
                .map_err(db_err)
            })
            .unwrap();
        assert_eq!(album_cover.as_deref(), Some(r"C:\covers\y.jpg"));
        std::fs::remove_file(&media_0).unwrap();
        let deleted = db.delete_tracks_by_paths(&[media_0.clone()]).unwrap();
        assert_eq!(deleted, 1);
        assert_eq!(db.count_tracks().unwrap(), 1);
        let retained_id = db.find_track_id_by_path(&media_0).unwrap().unwrap();
        let missing_at: Option<i64> = db.with_conn(|c| {
            c.query_row("SELECT missing_at FROM tracks WHERE id = ?1", params![retained_id], |r| r.get(0)).map_err(db_err)
        }).unwrap();
        assert!(missing_at.is_some());
        let orphan_counts: (i64, i64) = db
            .with_conn(|c| {
                let artists_left: i64 = c
                    .query_row("SELECT COUNT(*) FROM artists", [], |r| r.get(0))
                    .map_err(db_err)?;
                let albums_left: i64 = c
                    .query_row("SELECT COUNT(*) FROM albums", [], |r| r.get(0))
                    .map_err(db_err)?;
                Ok((artists_left, albums_left))
            })
            .unwrap();
        assert_eq!(orphan_counts, (1, 1));
        let deleted_again = db.delete_tracks_by_paths(&[media_0.clone()]).unwrap();
        assert_eq!(deleted_again, 0);
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn moved_audio_relinks_by_sha256_and_keeps_track_relationships() {
        let (db, dir) = test_db("identity-relink");
        let old_path = fixture_file(&dir, "original.mp3");
        std::fs::write(&old_path, b"abc").unwrap();
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let input = track_input(&old_path, folder.id, "Original", Some("Artist"), Some("Album"));
        let stamp = file_stamp_precise(Path::new(&old_path)).unwrap();
        db.upsert_scanned_tracks(&[input], &[]).unwrap();
        let track_id = db.find_track_id_by_path(&old_path).unwrap().unwrap();
        let sha256 = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        assert!(db.remember_registered_audio_hash(track_id, &old_path, stamp.0, stamp.1, sha256).unwrap());

        let playlist = db.create_playlist("Keep identity").unwrap();
        db.playlist_add_track(playlist.id, track_id).unwrap();
        db.like_track(track_id).unwrap();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO listening_history(track_id, played_at, listened_sec, completed, skipped) VALUES(?1, ?2, 12.0, 1, 0)",
                params![track_id, now()],
            ).map_err(db_err)?;
            Ok(())
        }).unwrap();

        std::fs::remove_file(&old_path).unwrap();
        assert_eq!(db.delete_tracks_by_paths(&[old_path.clone()]).unwrap(), 1);
        let moved_path = dir.join("renamed.flac");
        std::fs::write(&moved_path, b"abc").unwrap();
        let candidate_stamp = file_stamp_precise(&moved_path).unwrap();
        db.index_audio_file(&IndexedAudioFile {
            path: moved_path.to_string_lossy().into_owned(),
            file_name: "renamed.flac".into(),
            file_size: candidate_stamp.0,
            file_mtime_ns: candidate_stamp.1,
            sha256: sha256.into(),
        }).unwrap();

        let resolved = db.resolve_registered_audio_path(Some(track_id), None, None).unwrap().unwrap();
        assert_eq!(resolved, moved_path.to_string_lossy());
        let tracks = db.get_tracks_by_ids(&[track_id]).unwrap();
        assert_eq!(tracks.len(), 1);
        assert_eq!(tracks[0].id, track_id);
        assert_eq!(tracks[0].path, resolved);
        assert_eq!(db.get_playlist_tracks(playlist.id).unwrap()[0].track.id, track_id);
        assert_eq!(db.list_liked_track_ids().unwrap(), vec![track_id]);
        let history_count: i64 = db.with_conn(|conn| {
            conn.query_row("SELECT COUNT(*) FROM listening_history WHERE track_id = ?1", params![track_id], |r| r.get(0)).map_err(db_err)
        }).unwrap();
        assert_eq!(history_count, 1);
        assert_eq!(db.find_track_id_by_path(&old_path).unwrap(), None);
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn moved_audio_does_not_relink_to_a_hidden_path() {
        let (db, dir) = test_db("identity-hidden-candidate");
        let path = dir.join("hidden.mp3");
        std::fs::write(&path, b"abc").unwrap();
        let stamp = file_stamp_precise(&path).unwrap();
        let sha256 = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        db.index_audio_file(&IndexedAudioFile {
            path: path.to_string_lossy().into_owned(),
            file_name: "hidden.mp3".into(),
            file_size: stamp.0,
            file_mtime_ns: stamp.1,
            sha256: sha256.into(),
        }).unwrap();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO hidden_tracks(path, title, added_at) VALUES(?1, 'Hidden', ?2)",
                params![path.to_string_lossy().to_ascii_uppercase(), now()],
            ).map_err(db_err)?;
            Ok(())
        }).unwrap();

        assert!(db.indexed_audio_candidates(sha256, None).unwrap().is_empty());
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn moved_audio_merges_fresh_scan_duplicate_into_original_track_id() {
        let (db, dir) = test_db("identity-scan-duplicate");
        let old_path = fixture_file(&dir, "old-name.mp3");
        std::fs::write(&old_path, b"abc").unwrap();
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let old_input = track_input(&old_path, folder.id, "Original title", Some("Artist"), Some("Album"));
        let old_stamp = file_stamp_precise(Path::new(&old_path)).unwrap();
        db.upsert_scanned_tracks(&[old_input], &[]).unwrap();
        let original_id = db.find_track_id_by_path(&old_path).unwrap().unwrap();
        let sha256 = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        assert!(db.remember_registered_audio_hash(original_id, &old_path, old_stamp.0, old_stamp.1, sha256).unwrap());
        let playlist = db.create_playlist("Keep original ID").unwrap();
        db.playlist_add_track(playlist.id, original_id).unwrap();
        db.like_track(original_id).unwrap();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO listening_history(track_id, played_at, listened_sec, completed, skipped) VALUES(?1, 2, 10.0, 1, 0)",
                params![original_id],
            ).map_err(db_err)?;
            Ok(())
        }).unwrap();

        std::fs::remove_file(&old_path).unwrap();
        db.delete_tracks_by_paths(&[old_path.clone()]).unwrap();
        let moved_path = dir.join("renamed.flac");
        std::fs::write(&moved_path, b"abc").unwrap();
        let scanned_duplicate = track_input(
            moved_path.to_str().unwrap(),
            folder.id,
            "Scanner title",
            Some("New Artist"),
            Some("New Album"),
        );
        db.upsert_scanned_tracks(&[scanned_duplicate], &[]).unwrap();
        let scanned_id = db.find_track_id_by_path(moved_path.to_str().unwrap()).unwrap().unwrap();
        assert_ne!(scanned_id, original_id);
        let moved_stamp = file_stamp_precise(&moved_path).unwrap();
        db.index_audio_file(&IndexedAudioFile {
            path: moved_path.to_string_lossy().into_owned(),
            file_name: "renamed.flac".into(),
            file_size: moved_stamp.0,
            file_mtime_ns: moved_stamp.1,
            sha256: sha256.into(),
        }).unwrap();

        let resolved = db.resolve_registered_audio_path(Some(original_id), None, None).unwrap().unwrap();
        assert_eq!(resolved, moved_path.to_string_lossy());
        assert_eq!(db.find_track_id_by_path(&resolved).unwrap(), Some(original_id));
        assert_eq!(db.get_tracks_by_ids(&[scanned_id]).unwrap().len(), 0);
        assert_eq!(db.count_tracks().unwrap(), 1);
        assert_eq!(db.get_playlist_tracks(playlist.id).unwrap()[0].track.id, original_id);
        assert_eq!(db.list_liked_track_ids().unwrap(), vec![original_id]);
        let history: i64 = db.with_conn(|conn| {
            conn.query_row("SELECT COUNT(*) FROM listening_history WHERE track_id = ?1", params![original_id], |r| r.get(0)).map_err(db_err)
        }).unwrap();
        assert_eq!(history, 1);
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn moved_soundcloud_cache_merges_scanned_local_duplicate_without_losing_source_id() {
        let (db, dir) = test_db("identity-provider-scan-duplicate");
        let cache = dir.join("sc-cache");
        let music = dir.join("Music");
        std::fs::create_dir_all(&cache).unwrap();
        std::fs::create_dir_all(&music).unwrap();
        let old_cache_path = cache.join("77.mp3");
        std::fs::write(&old_cache_path, b"abc").unwrap();
        let folder = db.add_library_folder(music.to_str().unwrap()).unwrap();
        let original_id = db.upsert_sc_track("77", "Cloud original", "Cloud artist", 1000, None).unwrap();
        db.mark_sc_cached("77", 3).unwrap();
        assert!(db.mark_cached_audio_path("soundcloud", "77", &old_cache_path).unwrap());
        let old_stamp = file_stamp_precise(&old_cache_path).unwrap();
        let sha256 = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        assert!(db.remember_registered_audio_hash(original_id, old_cache_path.to_str().unwrap(), old_stamp.0, old_stamp.1, sha256).unwrap());
        let playlist = db.create_playlist("Cloud history").unwrap();
        db.playlist_add_track(playlist.id, original_id).unwrap();
        db.like_track(original_id).unwrap();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO listening_history(track_id, played_at, listened_sec, completed, skipped) VALUES(?1, 3, 10.0, 1, 0)",
                params![original_id],
            ).map_err(db_err)?;
            Ok(())
        }).unwrap();

        let moved_path = music.join("renamed.mp3");
        std::fs::rename(&old_cache_path, &moved_path).unwrap();
        let local_input = track_input(moved_path.to_str().unwrap(), folder.id, "Scanner copy", Some("File artist"), None);
        db.upsert_scanned_tracks(&[local_input], &[]).unwrap();
        let scan_id = db.find_track_id_by_path(moved_path.to_str().unwrap()).unwrap().unwrap();
        assert_ne!(scan_id, original_id);
        let moved_stamp = file_stamp_precise(&moved_path).unwrap();
        db.index_audio_file(&IndexedAudioFile {
            path: moved_path.to_string_lossy().into_owned(),
            file_name: "renamed.mp3".into(),
            file_size: moved_stamp.0,
            file_mtime_ns: moved_stamp.1,
            sha256: sha256.into(),
        }).unwrap();

        let resolved = db.resolve_registered_audio_path(None, Some("soundcloud"), Some("77")).unwrap().unwrap();
        assert_eq!(resolved, moved_path.to_string_lossy());
        assert_eq!(db.find_track_id_by_path(&resolved).unwrap(), Some(original_id));
        assert_eq!(db.get_tracks_by_ids(&[scan_id]).unwrap().len(), 0);
        let (source, external_id, folder_id): (String, Option<String>, Option<i64>) = db.with_conn(|conn| {
            conn.query_row("SELECT source, external_id, folder_id FROM tracks WHERE id = ?1", params![original_id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?))).map_err(db_err)
        }).unwrap();
        assert_eq!(source, "soundcloud");
        assert_eq!(external_id.as_deref(), Some("77"));
        assert_eq!(folder_id, None);
        assert_eq!(db.get_playlist_tracks(playlist.id).unwrap()[0].track.id, original_id);
        assert_eq!(db.list_liked_track_ids().unwrap(), vec![original_id]);
        let history: i64 = db.with_conn(|conn| {
            conn.query_row("SELECT COUNT(*) FROM listening_history WHERE track_id = ?1", params![original_id], |row| row.get(0)).map_err(db_err)
        }).unwrap();
        assert_eq!(history, 1);
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn matching_name_and_size_without_matching_hash_never_relinks() {
        let (db, dir) = test_db("identity-hash-required");
        let old_path = fixture_file(&dir, "same-name.mp3");
        std::fs::write(&old_path, b"abc").unwrap();
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let input = track_input(&old_path, folder.id, "Song", None, None);
        let stamp = file_stamp_precise(Path::new(&old_path)).unwrap();
        db.upsert_scanned_tracks(&[input], &[]).unwrap();
        let track_id = db.find_track_id_by_path(&old_path).unwrap().unwrap();
        let expected = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        assert!(db.remember_registered_audio_hash(track_id, &old_path, stamp.0, stamp.1, expected).unwrap());
        std::fs::remove_file(&old_path).unwrap();
        db.delete_tracks_by_paths(&[old_path.clone()]).unwrap();
        let candidate = dir.join("other").join("same-name.mp3");
        std::fs::create_dir_all(candidate.parent().unwrap()).unwrap();
        std::fs::write(&candidate, b"xyz").unwrap();
        let candidate_stamp = file_stamp_precise(&candidate).unwrap();
        db.index_audio_file(&IndexedAudioFile {
            path: candidate.to_string_lossy().into_owned(),
            file_name: "same-name.mp3".into(),
            file_size: candidate_stamp.0,
            file_mtime_ns: candidate_stamp.1,
            sha256: "3608bca1e44ea6c4d268eb6db02260269892c0b42b86bbf1e77a6fa16c3c9282".into(),
        }).unwrap();
        assert_eq!(db.resolve_registered_audio_path(Some(track_id), None, None).unwrap(), None);
        assert_eq!(db.find_track_id_by_path(&old_path).unwrap(), Some(track_id));
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn playlist_add_move_remove_renumbers() {
        let (db, dir) = test_db("playlist");
        let pl = db.create_playlist("Focus").unwrap();
        assert_eq!(pl.name, "Focus");
        assert_eq!(pl.track_count, Some(0));
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let names = ["One", "Two", "Three"];
        let mut ids = Vec::new();
        for name in names {
            let path = fixture_file(&dir, &format!("{}.mp3", name.to_lowercase()));
            let input = track_input(&path, folder.id, name, None, None);
            let counts = db.upsert_scanned_tracks(&[input], &[]).unwrap();
            assert_eq!(counts, (1, 0));
            let id: i64 = db
                .with_conn(|c| {
                    c.query_row("SELECT id FROM tracks WHERE path = ?1", params![path], |r| r.get(0))
                        .map_err(db_err)
                })
                .unwrap();
            ids.push(id);
        }
        for id in &ids {
            db.playlist_add_track(pl.id, *id).unwrap();
        }
        let rows = db.get_playlist_tracks(pl.id).unwrap();
        let row_ids: Vec<i64> = rows.iter().map(|r| r.track.id).collect();
        assert_eq!(row_ids, ids);
        let positions: Vec<i64> = rows.iter().map(|r| r.position).collect();
        assert_eq!(positions, vec![0, 1, 2]);
        db.playlist_add_track(pl.id, ids[2]).unwrap();
        let rows = db.get_playlist_tracks(pl.id).unwrap();
        assert_eq!(rows.len(), 4);
        assert_eq!(rows[3].track.id, ids[2]);
        db.playlist_remove_track(pl.id, ids[2]).unwrap();
        let rows = db.get_playlist_tracks(pl.id).unwrap();
        let row_ids: Vec<i64> = rows.iter().map(|r| r.track.id).collect();
        assert_eq!(row_ids, ids);
        let positions: Vec<i64> = rows.iter().map(|r| r.position).collect();
        assert_eq!(positions, vec![0, 1, 2]);
        db.playlist_move_track(pl.id, 2, 0).unwrap();
        let rows = db.get_playlist_tracks(pl.id).unwrap();
        let row_ids: Vec<i64> = rows.iter().map(|r| r.track.id).collect();
        assert_eq!(row_ids, vec![ids[2], ids[0], ids[1]]);
        let positions: Vec<i64> = rows.iter().map(|r| r.position).collect();
        assert_eq!(positions, vec![0, 1, 2]);
        db.playlist_remove_track(pl.id, ids[0]).unwrap();
        let rows = db.get_playlist_tracks(pl.id).unwrap();
        let row_ids: Vec<i64> = rows.iter().map(|r| r.track.id).collect();
        assert_eq!(row_ids, vec![ids[2], ids[1]]);
        let positions: Vec<i64> = rows.iter().map(|r| r.position).collect();
        assert_eq!(positions, vec![0, 1]);
        db.rename_playlist(pl.id, "Deep Focus").unwrap();
        let playlists = db.list_playlists().unwrap();
        let renamed = playlists
            .iter()
            .find(|p| p.id == pl.id)
            .expect("playlist still exists");
        assert_eq!(renamed.name, "Deep Focus");
        assert_eq!(renamed.track_count, Some(2));
        db.delete_playlist(pl.id).unwrap();
        assert!(!db.list_playlists().unwrap().iter().any(|p| p.id == pl.id));
        assert!(db.get_playlist_tracks(pl.id).unwrap().is_empty());
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn record_history_counts_plays_and_skips() {
        let (db, dir) = test_db("history");
        let media_0 = fixture_file(&dir, "t.mp3");
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let input = track_input(&media_0, folder.id, "H", Some("HA"), None);
        let counts = db.upsert_scanned_tracks(&[input], &[]).unwrap();
        assert_eq!(counts, (1, 0));
        let track_id: i64 = db
            .with_conn(|c| c.query_row("SELECT id FROM tracks", [], |r| r.get(0)).map_err(db_err))
            .unwrap();
        db.record_history(track_id, Some(210.5), true, false).unwrap();
        db.record_history(track_id, Some(4.0), false, true).unwrap();
        db.bump_play_count(track_id).unwrap();
        let (plays, skips, last_played): (i64, i64, Option<i64>) = db
            .with_conn(|c| {
                c.query_row(
                    "SELECT play_count, skip_count, last_played_at FROM tracks WHERE id = ?1",
                    params![track_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .map_err(db_err)
            })
            .unwrap();
        assert_eq!(plays, 1);
        assert_eq!(skips, 1);
        assert!(last_played.is_some());
        let (rows, total_listened, completed_sum, skipped_sum): (i64, Option<f64>, i64, i64) = db
            .with_conn(|c| {
                c.query_row(
                    "SELECT COUNT(*), SUM(listened_sec), SUM(completed), SUM(skipped) \
                     FROM listening_history WHERE track_id = ?1",
                    params![track_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )
                .map_err(db_err)
            })
            .unwrap();
        assert_eq!(rows, 2);
        assert_eq!(total_listened, Some(214.5));
        assert_eq!(completed_sum, 1);
        assert_eq!(skipped_sum, 1);
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn catalog_search_and_detail_queries() {
        let (db, dir) = test_db("catalog");
        let media_0 = fixture_file(&dir, "arrival.mp3");
        let media_1 = fixture_file(&dir, "first.mp3");
        let media_2 = fixture_file(&dir, "departure.mp3");
        let media_3 = fixture_file(&dir, "wanderer.mp3");
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let mut inputs = Vec::new();
        inputs.push(track_input(&media_0, folder.id, "Arrival", Some("Aurora"), Some("North")));
        let mut first_light =
            track_input(&media_1, folder.id, "First Light", Some("Aurora"), Some("North"));
        first_light.track_number = Some(2);
        inputs.push(first_light);
        let mut departure =
            track_input(&media_2, folder.id, "Departure", Some("Aurora"), Some("North"));
        departure.disc_number = Some(2);
        inputs.push(departure);
        inputs.push(track_input(&media_3, folder.id, "Wanderer", Some("Borealis"), None));
        let counts = db.upsert_scanned_tracks(&inputs, &[]).unwrap();
        assert_eq!(counts, (4, 0));

        let browse = db.list_tracks("", 10, 0).unwrap();
        assert_eq!(browse.len(), 4);
        assert_eq!(browse[0].title, "Wanderer");

        let by_title = db.list_tracks("first li", 10, 0).unwrap();
        assert_eq!(by_title.len(), 1);
        assert_eq!(by_title[0].artist_name.as_deref(), Some("Aurora"));

        let by_artist = db.list_tracks("AURORA", 10, 0).unwrap();
        let titles: Vec<&str> = by_artist.iter().map(|t| t.title.as_str()).collect();
        assert_eq!(titles, vec!["Arrival", "Departure", "First Light"]);

        assert!(db.list_tracks("100%", 10, 0).unwrap().is_empty());

        let albums = db.list_albums("").unwrap();
        assert_eq!(albums.len(), 1);
        assert_eq!(albums[0].title, "North");
        assert_eq!(albums[0].artist_name.as_deref(), Some("Aurora"));
        assert_eq!(albums[0].track_count, Some(3));

        let detail = db.get_album_detail(albums[0].id).unwrap().unwrap();
        let detail_titles: Vec<&str> = detail.tracks.iter().map(|t| t.title.as_str()).collect();
        assert_eq!(detail_titles, vec!["Arrival", "First Light", "Departure"]);
        assert!(db.get_album_detail(9999).unwrap().is_none());

        let artists = db.list_artists("").unwrap();
        assert_eq!(artists.len(), 2);
        assert_eq!(artists[0].name, "Aurora");
        assert_eq!(artists[0].album_count, Some(1));
        assert_eq!(artists[0].track_count, Some(3));
        assert_eq!(artists[1].album_count, Some(0));
        assert_eq!(artists[1].track_count, Some(1));

        let artist_detail = db.get_artist_detail(artists[0].id).unwrap().unwrap();
        assert_eq!(artist_detail.artist.name, "Aurora");
        assert_eq!(artist_detail.albums.len(), 1);
        assert!(db.get_artist_detail(9999).unwrap().is_none());

        let hits = db.search_all("north").unwrap();
        assert_eq!(hits.tracks.len(), 3);
        assert_eq!(hits.albums.len(), 1);
        assert!(hits.artists.is_empty());
        assert_eq!(db.search_all("zzz").unwrap().tracks.len(), 0);

        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn pinned_rows(db: &Db) -> Vec<(i64, i64)> {
        db.with_conn(|c| {
            let mut stmt = c
                .prepare("SELECT id, pin_order FROM playlists WHERE pinned = 1 ORDER BY pin_order, id")
                .map_err(db_err)?;
            let mapped = stmt
                .query_map([], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)))
                .map_err(db_err)?;
            let mut rows = Vec::new();
            for row in mapped {
                rows.push(row.map_err(db_err)?);
            }
            Ok(rows)
        })
        .unwrap()
    }

    #[test]
    fn migration_v2_upgrades_existing_v1_database() {
        let seq = DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("tempo_db_v1_{}_{}", std::process::id(), seq));
        std::fs::create_dir_all(&dir).unwrap();
        let db_path = dir.join("tempo.db");
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(MIGRATION_1).unwrap();
            conn.execute_batch("PRAGMA user_version = 1;").unwrap();
            conn.execute(
                "INSERT INTO playlists(name, created_at, updated_at) VALUES('Legacy', 5, 5)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO tracks(path, title, added_at) VALUES('C:\\old.mp3', 'Old', 5)",
                [],
            )
            .unwrap();
        }
        let db = Db::open_at(&db_path).unwrap();
        let version: i64 = db
            .with_conn(|c| c.query_row("PRAGMA user_version", [], |r| r.get(0)).map_err(db_err))
            .unwrap();
        assert_eq!(version, MIGRATIONS.len() as i64);
        let playlists = db.list_playlists().unwrap();
        // the auto-created Likes playlist coexists with the legacy one
        assert_eq!(playlists.len(), 2);
        let legacy_id = playlists
            .iter()
            .find(|p| p.name == "Legacy")
            .expect("legacy playlist kept")
            .id;
        let legacy = playlists.iter().find(|p| p.id == legacy_id).unwrap();
        assert_eq!(legacy.pinned, Some(false));
        assert_eq!(legacy.pin_order, None);
        db.set_playlist_pinned(legacy_id, true).unwrap();
        let playlists = db.list_playlists().unwrap();
        let legacy = playlists.iter().find(|p| p.id == legacy_id).unwrap();
        assert_eq!(legacy.pinned, Some(true));
        assert_eq!(legacy.pin_order, Some(1));
        db.set_app_setting("volume", "0.8").unwrap();
        assert_eq!(db.get_app_setting("volume").unwrap().as_deref(), Some("0.8"));
        let track_id: i64 = db
            .with_conn(|c| c.query_row("SELECT id FROM tracks", [], |r| r.get(0)).map_err(db_err))
            .unwrap();
        assert_eq!(db.get_track_lyrics(track_id).unwrap(), None);
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn migration_11_drops_catbox_cover_urls_only() {
        let dir = test_dir("covers_v11");
        {
            let conn = Connection::open(dir.join("tempo.db")).unwrap();
            for migration in &MIGRATIONS[..10] {
                conn.execute_batch(migration).unwrap();
            }
            conn.execute_batch("PRAGMA user_version = 10;").unwrap();
            for (path, url) in [
                (r"C:\covers\a.jpg", "https://files.catbox.moe/vsqz30.jpg"),
                (r"C:\covers\b.jpg", "https://iili.io/nH7ZrWx.jpg"),
            ] {
                conn.execute("INSERT INTO cover_uploads (cover_path, url, uploaded_at) VALUES (?1, ?2, ?3)",
                    params![path, url, now()]).unwrap();
            }
        }

        let reopened = Db::open_at(&dir.join("tempo.db")).unwrap();
        // catbox is an origin discord's media proxy often refuses; those links
        // must re-upload, while links already on the new host stay cached
        assert_eq!(reopened.get_cover_upload(r"C:\covers\a.jpg"), None);
        assert_eq!(
            reopened.get_cover_upload(r"C:\covers\b.jpg").as_deref(),
            Some("https://iili.io/nH7ZrWx.jpg")
        );
        drop(reopened);
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn seed_track(
        db: &Db,
        folder_id: i64,
        path: &str,
        title: &str,
        artist: &str,
        album: Option<&str>,
        duration: f64,
    ) -> i64 {
        let mut input = track_input(path, folder_id, title, Some(artist), album);
        input.duration_sec = Some(duration);
        db.upsert_scanned_tracks(&[input], &[]).unwrap();
        db.with_conn(|c| {
            c.query_row("SELECT id FROM tracks WHERE path = ?1", params![path], |r| r.get(0))
                .map_err(db_err)
        })
        .unwrap()
    }

    fn insert_period_history(
        db: &Db,
        track_id: i64,
        played_at: i64,
        listened_sec: Option<f64>,
        completed: bool,
    ) {
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO listening_history(track_id, played_at, listened_sec, completed, skipped) \
                 VALUES(?1, ?2, ?3, ?4, 0)",
                params![track_id, played_at, listened_sec, completed],
            )
            .map_err(db_err)
        })
        .unwrap();
    }

    fn insert_old_history(db: &Db, track_id: i64, played_at: i64, listened_sec: f64) {
        db.with_conn(|c| {
            c.execute(
                "INSERT INTO listening_history(track_id, played_at, start_sec, listened_sec, completed, skipped) \
                 VALUES(?1, ?2, 0, ?3, 1, 0)",
                params![track_id, played_at, listened_sec],
            )
            .map_err(db_err)
        })
        .unwrap();
    }

    #[test]
    fn year_recap_groups_by_calendar_month_and_ranks_the_whole_year() {
        let (db, dir) = test_db("year_recap");
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let alpha = seed_track(&db, folder.id, &fixture_file(&dir, "alpha.mp3"), "First [Cover]", "Alpha", None, 180.0);
        let beta = seed_track(&db, folder.id, &fixture_file(&dir, "beta.mp3"), "Take Cover", "Beta", None, 180.0);
        db.with_conn(|conn| {
            conn.execute("UPDATE tracks SET genre = ?1 WHERE id = ?2", params!["INDIE-ROCK; Hip Hop/Rap; hip-hop", alpha]).map_err(db_err)?;
            conn.execute("UPDATE tracks SET genre = ?1 WHERE id = ?2", params!["indie rock", beta]).map_err(db_err)?;
            Ok(())
        }).unwrap();
        let first = 1_767_225_600; // 2026-01-01 00:00 UTC
        let mut edges = vec![first];
        for days in [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] {
            edges.push(edges.last().unwrap() + days * 86_400);
        }
        insert_period_history(&db, alpha, first - 1, Some(99.0), true);
        insert_period_history(&db, alpha, first, Some(40.0), true);
        insert_period_history(&db, beta, edges[5], Some(50.0), true);
        insert_period_history(&db, alpha, edges[11], Some(30.0), false);
        insert_period_history(&db, beta, edges[12], Some(99.0), true);

        assert!(db.get_listening_period(&edges, None).is_err());
        assert!(db.get_year_recap(&edges[..12]).is_err());
        let recap = db.get_year_recap(&edges).unwrap();
        assert_eq!((recap.plays, recap.unique_tracks, recap.unique_artists), (3, 2, 2));
        assert_eq!(recap.total_listened_sec, 120.0);
        assert_eq!(recap.months.len(), 12);
        assert_eq!(recap.months[0].listened_sec, 40.0);
        assert_eq!(recap.months[1].plays, 0);
        assert_eq!(recap.months[5].listened_sec, 50.0);
        assert_eq!(recap.months[11].listened_sec, 30.0);
        assert_eq!(recap.month_tracks[0].as_ref().unwrap().track.id, alpha);
        assert!(recap.month_tracks[1].is_none());
        assert_eq!(recap.month_tracks[5].as_ref().unwrap().track.id, beta);
        assert_eq!(recap.genre_track.as_ref().unwrap().track.id, alpha);
        assert_eq!(recap.genre_tracks.iter().map(|rank| rank.track.id).collect::<Vec<_>>(), [alpha, beta]);
        assert_eq!(recap.top_tracks[0].track.id, alpha);
        assert_eq!(recap.top_artists[0].artist.name, "Alpha");
        assert_eq!(recap.replay_track.unwrap().track.id, alpha);
        assert_eq!(recap.cover_plays, 2);
        assert_eq!(recap.top_cover_track.unwrap().id, alpha);
        let first_play = recap.first_play.unwrap();
        assert_eq!((first_play.track.id, first_play.played_at), (alpha, first));
        let returned = recap.return_play.unwrap();
        assert_eq!((returned.track.id, returned.previous_at, returned.played_at), (alpha, Some(first), edges[11]));
        assert_eq!(recap.return_plays.len(), 1);
        assert_eq!(recap.return_plays[0].track.id, alpha);
        assert_eq!(recap.top_artist_tracks[0].track.id, alpha);
        assert_eq!(recap.cover_tracks[0].play_count, 2);
        assert_eq!(recap.top_genres.len(), 2);
        assert_eq!(recap.top_genres[0].genre, "Indie Rock");
        assert_eq!(recap.top_genres[0].listened_sec, 85.0);
        assert_eq!((recap.top_genres[0].plays, recap.top_genres[0].unique_tracks), (3, 2));
        assert_eq!(recap.top_genres[1].genre, "Hip-hop");
        assert_eq!(recap.top_genres[1].listened_sec, 35.0);
        assert!(recap.leading_artist_genre.is_none());

        let gamma = seed_track(&db, folder.id, &fixture_file(&dir, "gamma.mp3"), "Third", "Alpha", None, 180.0);
        db.with_conn(|conn| conn.execute("UPDATE tracks SET genre = 'Indie Rock' WHERE id = ?1", [gamma]).map_err(db_err)).unwrap();
        insert_period_history(&db, gamma, edges[11], Some(50.0), true);
        let artist_genre = db.get_year_recap(&edges).unwrap().leading_artist_genre.unwrap();
        assert_eq!(artist_genre.genre, "Indie Rock");
        assert_eq!((artist_genre.plays, artist_genre.unique_tracks), (3, 2));
        assert_eq!(artist_genre.listened_sec, 85.0);

        insert_period_history(&db, gamma, edges[1], Some(50.0), true);
        insert_period_history(&db, gamma, edges[1] + 86_400, Some(35.0), true);
        insert_period_history(&db, beta, edges[5] + 13 * 86_400, Some(50.0), true);
        let recap = db.get_year_recap(&edges).unwrap();
        let returned: Vec<_> = recap.return_plays.iter().map(|moment| (moment.track.id, moment.previous_at)).collect();
        assert_eq!(returned, [(alpha, Some(first)), (gamma, Some(edges[1] + 86_400))]);
        let artist_track_ids: Vec<_> = recap.top_artist_tracks.iter().map(|entry| entry.track.id).collect();
        assert_eq!(artist_track_ids, [gamma, alpha]);
        assert_eq!(recap.cover_tracks.len(), 1);
        assert_eq!(recap.cover_tracks[0].track.id, alpha);
    }

    #[test]
    fn listening_period_aggregates_interleaved_sessions_by_start_time() {
        let (db, dir) = test_db("listening_period");
        let alpha_path = fixture_file(&dir, "alpha.mp3");
        let unknown_path = fixture_file(&dir, "unknown.mp3");
        let beta_path = fixture_file(&dir, "beta.mp3");
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let alpha = seed_track(&db, folder.id, &alpha_path, "Alpha song", "Alpha", None, 180.0);
        let beta = seed_track(&db, folder.id, &beta_path, "Beta song", "Beta", None, 180.0);
        let unknown_input = track_input(&unknown_path, folder.id, "Unknown song", None, None);
        db.upsert_scanned_tracks(&[unknown_input], &[]).unwrap();
        let unknown = db.find_track_id_by_path(&unknown_path).unwrap().unwrap();
        let beta_artist_id: i64 = db
            .with_conn(|conn| {
                conn.query_row(
                    "SELECT artist_id FROM tracks WHERE id = ?1",
                    params![beta],
                    |row| row.get(0),
                )
                .map_err(db_err)
            })
            .unwrap();
        db.set_artist_image(beta_artist_id, Some("avatars/beta.jpg"))
            .unwrap();

        // Sessions are interleaved across tracks and land exactly on both
        // included starts and internal bucket edges. A session at `to` belongs
        // to the next period. Nonfinite and negative durations add no seconds.
        insert_period_history(&db, alpha, 100, Some(8.0), true);
        insert_period_history(&db, unknown, 101, Some(20.0), false);
        insert_period_history(&db, alpha, 199, Some(2.0), false);
        insert_period_history(&db, beta, 200, Some(100.0), false);
        insert_period_history(&db, alpha, 299, Some(f64::INFINITY), false);
        insert_period_history(&db, beta, 300, Some(-3.0), false);
        insert_period_history(&db, beta, 399, Some(f64::NAN), true);
        insert_period_history(&db, alpha, 500, Some(999.0), true);

        let stats = db.get_listening_period(&[100, 200, 300, 400, 500], None).unwrap();
        assert_eq!((stats.from, stats.to), (100, 500));
        assert_eq!(stats.plays, 7);
        assert_eq!(stats.completed_plays, 2);
        assert!((stats.completion_pct - (2.0 / 7.0 * 100.0)).abs() < 1e-9);
        assert_eq!(stats.unique_tracks, 3);
        assert_eq!(stats.total_listened_sec, 130.0);
        assert_eq!(stats.buckets.len(), 4);
        assert_eq!(
            stats.buckets.iter().map(|bucket| bucket.plays).collect::<Vec<_>>(),
            vec![3, 2, 2, 0]
        );
        assert_eq!(stats.buckets[0].listened_sec, 30.0);
        assert_eq!(stats.buckets[0].completed_plays, 1);
        assert!((stats.buckets[0].completion_pct - (1.0 / 3.0 * 100.0)).abs() < 1e-9);
        assert_eq!(stats.buckets[0].unique_tracks, 2);
        assert_eq!(stats.buckets[1].listened_sec, 100.0);
        assert_eq!(stats.buckets[1].completion_pct, 0.0);
        assert_eq!(stats.buckets[1].unique_tracks, 2);
        assert_eq!(stats.buckets[2].listened_sec, 0.0);
        assert_eq!(stats.buckets[2].completed_plays, 1);
        assert_eq!(stats.buckets[2].completion_pct, 50.0);
        assert_eq!(stats.buckets[2].unique_tracks, 1);
        assert_eq!(stats.buckets[3].listened_sec, 0.0);
        assert_eq!(stats.buckets[3].completed_plays, 0);
        assert_eq!(stats.buckets[3].completion_pct, 0.0);
        assert_eq!(stats.buckets[3].unique_tracks, 0);

        assert_eq!(stats.top_tracks.len(), 3);
        assert_eq!(
            stats.top_tracks.iter().map(|item| item.track.id).collect::<Vec<_>>(),
            vec![beta, unknown, alpha]
        );
        assert_eq!(stats.top_tracks[0].listened_sec, 100.0);
        assert_eq!(stats.top_tracks[1].listened_sec, 20.0);
        assert_eq!(stats.top_tracks[2].listened_sec, 10.0);
        let top_track = stats.top_track.as_ref().unwrap();
        assert_eq!(top_track.track.id, beta);
        assert_eq!(top_track.track.title, "Beta song");
        assert_eq!(top_track.track.artist_name.as_deref(), Some("Beta"));
        assert_eq!(top_track.listened_sec, 100.0);
        assert_eq!(top_track.play_count, 3);
        let top_artist = stats.top_artist.as_ref().unwrap();
        assert_eq!(top_artist.artist.name, "Beta");
        assert_eq!(top_artist.artist.image_path.as_deref(), Some("avatars/beta.jpg"));
        assert_eq!(top_artist.listened_sec, 100.0);
        assert_eq!(top_artist.play_count, 3);

        // The upper edge was excluded above and is the included lower edge here.
        let next_period = db.get_listening_period(&[500, 600], None).unwrap();
        assert_eq!(next_period.plays, 1);
        assert_eq!(next_period.total_listened_sec, 999.0);
        let empty = db.get_listening_period(&[501, 600], None).unwrap();
        assert_eq!(empty.plays, 0);
        assert_eq!(empty.completed_plays, 0);
        assert_eq!(empty.completion_pct, 0.0);
        assert_eq!(empty.unique_tracks, 0);
        assert_eq!(empty.buckets.len(), 1);
        assert_eq!(empty.buckets[0].plays, 0);
        assert_eq!(empty.buckets[0].completion_pct, 0.0);
        assert_eq!(empty.buckets[0].unique_tracks, 0);
        assert!(empty.top_tracks.is_empty());
        assert!(empty.top_track.is_none());
        assert!(empty.top_artist.is_none());

        let reference = db.get_listening_period(&[200, 300], Some(200)).unwrap();
        assert_eq!(reference.previous_active_at, Some(199));
        assert_eq!(reference.plays, 2);
        assert_eq!(reference.total_listened_sec, 100.0);
        let first_period = db.get_listening_period(&[100, 200], Some(100)).unwrap();
        assert_eq!(first_period.previous_active_at, None);
        let after_gap = db.get_listening_period(&[10_000, 10_100], Some(10_000)).unwrap();
        assert_eq!(after_gap.plays, 0);
        assert_eq!(after_gap.previous_active_at, Some(500));
        assert!(db.get_listening_period(&[100, 200], Some(101)).is_err());
        // The profile chart and drill-down sanitize the same history rows.
        let daily = db.get_daily_minutes(now() / 86_400 + 2).unwrap();
        let daily_seconds = daily.iter().map(|day| day.minutes * 60.0).sum::<f64>();
        assert!((daily_seconds - 1129.0).abs() < 0.0001);

        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn listening_period_scopes_filter_both_totals_and_previous_activity() {
        use crate::models::ListeningScope;
        let (db, dir) = test_db("listening_period_scopes");
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let first = seed_track(&db, folder.id, &fixture_file(&dir, "first.mp3"), "First", "Band", Some("Album"), 180.0);
        let second = seed_track(&db, folder.id, &fixture_file(&dir, "second.mp3"), "Second", "Band", Some("Other album"), 180.0);
        let third = seed_track(&db, folder.id, &fixture_file(&dir, "third.mp3"), "Third", "Other band", None, 180.0);
        for (track, old, current, seconds) in [(first, 110, 210, 10.0), (second, 190, 250, 20.0), (third, 195, 270, 30.0)] {
            insert_period_history(&db, track, old, Some(seconds), true);
            insert_period_history(&db, track, current, Some(seconds), false);
        }
        let track = db.get_tracks_by_ids(&[first]).unwrap().remove(0);
        let playlist = db.create_playlist("Focus").unwrap();
        db.playlist_add_track(playlist.id, first).unwrap();
        db.playlist_add_track(playlist.id, third).unwrap();

        for (scope, expected_plays, expected_total, expected_previous) in [
            (ListeningScope::Track(first), 1, 10.0, 110),
            (ListeningScope::Artist(track.artist_id.unwrap()), 2, 30.0, 190),
            (ListeningScope::Album(track.album_id.unwrap()), 1, 10.0, 110),
            (ListeningScope::Playlist(playlist.id), 2, 40.0, 195),
        ] {
            let stats = db.get_scoped_listening_period(&[200, 240, 300], Some(200), Some(scope)).unwrap();
            assert_eq!(stats.plays, expected_plays);
            assert_eq!(stats.total_listened_sec, expected_total);
            assert_eq!(stats.previous_active_at, Some(expected_previous));
        }
        assert!(db.get_scoped_listening_period(&[200, 300], None, Some(ListeningScope::Track(0))).is_err());

        let mut ranked = Vec::new();
        for index in 1..=7 {
            let name = format!("Ranked {index}");
            let path = fixture_file(&dir, &format!("ranked-{index}.mp3"));
            let id = seed_track(&db, folder.id, &path, &name, "Band", Some("Album"), 180.0);
            insert_period_history(&db, id, 310, Some(index as f64), false);
            ranked.push(id);
        }
        ranked.reverse();
        for (scope, limit) in [
            (ListeningScope::Artist(track.artist_id.unwrap()), 6),
            (ListeningScope::Album(track.album_id.unwrap()), 3),
        ] {
            let stats = db.get_scoped_listening_period(&[300, 400], None, Some(scope)).unwrap();
            assert!(stats.top_tracks.iter().map(|item| item.track.id).eq(ranked[..limit].iter().copied()));
        }
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn playlist_history_keeps_legacy_estimates_and_uses_recorded_sources() {
        use crate::models::ListeningScope;
        use crate::recommendation_store::{record, ListeningEvent, RecommendationTrack};

        let (db, dir) = test_db("playlist_history_sources");
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let member = seed_track(&db, folder.id, &fixture_file(&dir, "member.mp3"), "Member", "Band", None, 180.0);
        let removed = seed_track(&db, folder.id, &fixture_file(&dir, "removed.mp3"), "Removed", "Band", None, 180.0);
        let first = db.create_playlist("First").unwrap();
        let second = db.create_playlist("Second").unwrap();
        db.playlist_add_track(first.id, member).unwrap();
        db.playlist_add_track(first.id, removed).unwrap();
        db.playlist_add_track(second.id, member).unwrap();

        let from = now() - 500;
        insert_period_history(&db, member, from + 10, Some(5.0), true);
        for (track_id, playlist_id, offset, seconds) in [
            (removed, Some(first.id), 160, 24.0),
            (member, None, 180, 18.0),
            (member, Some(second.id), 220, 20.0),
        ] {
            let key = format!("local:{track_id}");
            record(&db, ListeningEvent {
                id: format!("playlist-test-{offset}"),
                revision: 1,
                track_key: key.clone(),
                track: RecommendationTrack {
                    track_key: key, source: "local".into(), source_id: track_id.to_string(),
                    db_id: Some(track_id), title: "Track".into(), artists: vec!["Band".into()],
                    album: None, duration_sec: Some(180.0), cover_path: None, external_url: None,
                    provenance: None, traits: None,
                },
                start_reason: "manual".into(), playlist_id, started_at: (from + offset) * 1000,
                ended_at: None, elapsed_sec: seconds, covered_sec: seconds, duration_sec: Some(180.0),
                playback_rate: 1.0, end_reason: Some("select".into()), finished: true, generation: 0,
            }).unwrap();
        }
        db.playlist_remove_track(first.id, removed).unwrap();
        db.record_history(member, Some(7.0), false, false).unwrap();

        let boundaries = [from, now() + 10];
        let first_scope = Some(ListeningScope::Playlist(first.id));
        let first_stats = db.get_scoped_listening_period(&boundaries, None, first_scope).unwrap();
        assert_eq!((first_stats.plays, first_stats.total_listened_sec), (2, 29.0));
        assert_eq!(first_stats.top_track.unwrap().track.id, removed);
        let second_stats = db.get_scoped_listening_period(&boundaries, None, Some(ListeningScope::Playlist(second.id))).unwrap();
        assert_eq!((second_stats.plays, second_stats.total_listened_sec), (2, 25.0));
        let later = db.get_scoped_listening_period(&[from + 200, boundaries[1]], Some(from + 200), first_scope).unwrap();
        assert_eq!(later.plays, 0);
        assert_eq!(later.previous_active_at, Some(from + 160));
        assert_eq!(db.get_listening_period(&boundaries, None).unwrap().plays, 5);
        drop(db);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn listening_period_rank_ties_use_play_count_then_entity_id() {
        let (db, dir) = test_db("listening_period_ties");
        let first_path = fixture_file(&dir, "first.mp3");
        let second_path = fixture_file(&dir, "second.mp3");
        let third_path = fixture_file(&dir, "third.mp3");
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let first = seed_track(&db, folder.id, &first_path, "First", "First artist", None, 180.0);
        let second = seed_track(&db, folder.id, &second_path, "Second", "Second artist", None, 180.0);
        let third = seed_track(&db, folder.id, &third_path, "Third", "Third artist", None, 180.0);
        insert_period_history(&db, first, 1_000, Some(120.0), false);
        insert_period_history(&db, second, 1_100, Some(60.0), false);
        insert_period_history(&db, third, 1_200, Some(60.0), false);
        insert_period_history(&db, second, 1_300, Some(60.0), false);
        insert_period_history(&db, third, 1_400, Some(60.0), false);

        let stats = db.get_listening_period(&[1_000, 2_000], None).unwrap();
        let top_track = stats.top_track.unwrap();
        assert_eq!(top_track.listened_sec, 120.0);
        assert_eq!(top_track.play_count, 2);
        assert_eq!(top_track.track.id, second);
        assert_eq!(stats.top_tracks.len(), 3);
        assert_eq!(
            stats.top_tracks.iter().map(|item| item.track.id).collect::<Vec<_>>(),
            vec![second, third, first]
        );
        let top_artist = stats.top_artist.unwrap();
        assert_eq!(top_artist.listened_sec, 120.0);
        assert_eq!(top_artist.play_count, 2);
        assert_eq!(top_artist.artist.name, "Second artist");

        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn analytics_summary_top_lists_and_recent() {
        let (db, dir) = test_db("analytics");
        let media_0 = fixture_file(&dir, "one.mp3");
        let media_1 = fixture_file(&dir, "two.mp3");
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let t1 = seed_track(&db, folder.id, &media_0, "One", "Alpha", None, 200.0);
        let t2 = seed_track(&db, folder.id, &media_1, "Two", "Beta", None, 100.0);
        db.record_history(t1, Some(150.0), false, false).unwrap();
        db.record_history(t1, Some(200.0), true, false).unwrap();
        db.record_history(t2, Some(50.0), false, true).unwrap();

        let data = db.get_analytics(None, 10, 10).unwrap();
        assert_eq!(data.summary.plays, 3);
        assert_eq!(data.summary.unique_artists, 2);
        assert!((data.summary.total_minutes - 400.0 / 60.0).abs() < 1e-9);
        assert!((data.summary.avg_completion_pct - 75.0).abs() < 1e-9);

        assert_eq!(data.top_tracks.len(), 2);
        assert_eq!(data.top_tracks[0].track.id, t1);
        assert_eq!(data.top_tracks[0].play_count, 2);
        assert_eq!(data.top_tracks[0].track.artist_name.as_deref(), Some("Alpha"));
        assert_eq!(data.top_tracks[1].track.id, t2);
        assert_eq!(data.top_tracks[1].play_count, 1);

        assert_eq!(data.top_artists.len(), 2);
        assert_eq!(data.top_artists[0].artist.name, "Alpha");
        assert_eq!(data.top_artists[0].play_count, 2);
        assert_eq!(data.top_artists[0].artist.album_count, Some(0));
        assert_eq!(data.top_artists[0].artist.track_count, Some(1));
        assert_eq!(data.top_artists[1].artist.name, "Beta");
        assert_eq!(data.top_artists[1].play_count, 1);

        assert_eq!(data.recent.len(), 3);
        assert_eq!(data.recent[0].track_id, t2);
        assert_eq!(data.recent[0].skipped, true);
        assert_eq!(data.recent[0].completed, false);
        assert_eq!(data.recent[0].track.artist_name.as_deref(), Some("Beta"));
        assert_eq!(data.recent[1].completed, true);
        assert_eq!(data.recent[1].listened_sec, Some(200.0));
        assert_eq!(data.recent[2].listened_sec, Some(150.0));

        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn analytics_respects_since_cutoff() {
        let (db, dir) = test_db("since");
        let media_0 = fixture_file(&dir, "a.mp3");
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let t1 = seed_track(&db, folder.id, &media_0, "A", "Solo", None, 300.0);
        insert_old_history(&db, t1, now() - 60 * 60 * 24 * 30, 120.0);
        db.record_history(t1, Some(300.0), true, false).unwrap();

        let all = db.get_analytics(None, 5, 5).unwrap();
        assert_eq!(all.summary.plays, 2);
        assert_eq!(all.summary.unique_artists, 1);
        assert!((all.summary.total_minutes - 7.0).abs() < 1e-9);
        assert!((all.summary.avg_completion_pct - (40.0 + 100.0) / 2.0).abs() < 1e-9);
        assert_eq!(all.top_tracks.len(), 1);
        assert_eq!(all.top_tracks[0].play_count, 2);
        assert_eq!(all.recent.len(), 2);

        let cutoff = now() - 60 * 60 * 24;
        let recent_only = db.get_analytics(Some(cutoff), 5, 5).unwrap();
        assert_eq!(recent_only.summary.plays, 1);
        assert!((recent_only.summary.total_minutes - 5.0).abs() < 1e-9);
        assert_eq!(recent_only.summary.avg_completion_pct, 100.0);
        assert_eq!(recent_only.top_tracks.len(), 1);
        assert_eq!(recent_only.top_tracks[0].play_count, 1);
        assert_eq!(recent_only.top_artists.len(), 1);
        assert_eq!(recent_only.top_artists[0].play_count, 1);
        assert_eq!(recent_only.recent.len(), 1);

        let page = db.get_history_page(Some(cutoff), 10, 0).unwrap();
        assert_eq!(page.len(), 1);
        assert!(page[0].played_at >= cutoff);
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn history_page_orders_desc_and_pages() {
        let (db, dir) = test_db("page");
        let media_0 = fixture_file(&dir, "a.mp3");
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let t1 = seed_track(&db, folder.id, &media_0, "A", "P", None, 90.0);
        for _ in 0..5 {
            db.record_history(t1, Some(10.0), false, false).unwrap();
        }
        let pages: Vec<Vec<HistoryEntryDto>> =
            [(0, 2), (2, 2), (4, 2), (6, 2)]
                .iter()
                .map(|&(offset, limit)| db.get_history_page(None, limit, offset).unwrap())
                .collect();
        assert_eq!(
            pages.iter().map(|p| p.len()).collect::<Vec<_>>(),
            vec![2, 2, 1, 0]
        );
        let mut ids: Vec<i64> = Vec::new();
        for page in &pages {
            ids.extend(page.iter().map(|e| e.id));
        }
        assert_eq!(ids.len(), 5);
        let mut sorted_desc = ids.clone();
        sorted_desc.sort_unstable_by(|a, b| b.cmp(a));
        assert_eq!(ids, sorted_desc);
        assert!(pages[0][0].played_at >= pages[2][0].played_at);
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn clear_history_removes_rows_keeps_aggregates() {
        let (db, dir) = test_db("clear");
        let media_0 = fixture_file(&dir, "a.mp3");
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let t1 = seed_track(&db, folder.id, &media_0, "A", "C", None, 60.0);
        db.bump_play_count(t1).unwrap();
        for _ in 0..3 {
            db.record_history(t1, Some(30.0), false, true).unwrap();
        }
        assert_eq!(db.clear_history().unwrap(), 3);
        let remaining: i64 = db
            .with_conn(|c| {
                c.query_row("SELECT COUNT(*) FROM listening_history", [], |r| r.get(0))
                    .map_err(db_err)
            })
            .unwrap();
        assert_eq!(remaining, 0);
        assert_eq!(db.clear_history().unwrap(), 0);
        let (plays, skips): (i64, i64) = db
            .with_conn(|c| {
                c.query_row(
                    "SELECT play_count, skip_count FROM tracks WHERE id = ?1",
                    params![t1],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .map_err(db_err)
            })
            .unwrap();
        assert_eq!((plays, skips), (1, 3));
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn reset_cover_refs_nulls_track_and_album_covers() {
        let (db, dir) = test_db("covers");
        let media_0 = fixture_file(&dir, "a.mp3");
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let mut input = track_input(&media_0, folder.id, "A", Some("Art"), Some("Lp"));
        input.cover_path = Some(r"C:\covers\a.jpg".to_string());
        db.upsert_scanned_tracks(&[input], &[]).unwrap();
        let track_cover: Option<String> = db
            .with_conn(|c| {
                c.query_row(
                    "SELECT cover_path FROM tracks WHERE path = ?1",
                    params![&media_0],
                    |r| r.get(0),
                )
                .map_err(db_err)
            })
            .unwrap();
        let album_cover: Option<String> = db
            .with_conn(|c| {
                c.query_row(
                    "SELECT cover_path FROM albums WHERE title = 'Lp'",
                    [],
                    |r| r.get(0),
                )
                .map_err(db_err)
            })
            .unwrap();
        assert_eq!(track_cover.as_deref(), Some(r"C:\covers\a.jpg"));
        assert_eq!(album_cover.as_deref(), Some(r"C:\covers\a.jpg"));
        assert_eq!(db.reset_cover_refs().unwrap(), 2);
        let track_cover: Option<String> = db
            .with_conn(|c| {
                c.query_row(
                    "SELECT cover_path FROM tracks WHERE path = ?1",
                    params![&media_0],
                    |r| r.get(0),
                )
                .map_err(db_err)
            })
            .unwrap();
        let album_cover: Option<String> = db
            .with_conn(|c| {
                c.query_row(
                    "SELECT cover_path FROM albums WHERE title = 'Lp'",
                    [],
                    |r| r.get(0),
                )
                .map_err(db_err)
            })
            .unwrap();
        assert_eq!(track_cover, None);
        assert_eq!(album_cover, None);
        assert_eq!(db.reset_cover_refs().unwrap(), 0);
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pinned_playlists_pin_move_unpin_resequence() {
        let (db, dir) = test_db("pins");
        let likes = db
            .list_playlists()
            .unwrap()
            .into_iter()
            .find(|p| p.is_likes == Some(true))
            .expect("likes playlist exists");
        // keep the pinned-set assertions focused on regular playlists
        db.set_playlist_pinned(likes.id, false).unwrap();
        let a = db.create_playlist("A").unwrap();
        let b = db.create_playlist("B").unwrap();
        let c = db.create_playlist("C").unwrap();
        let plain = db.create_playlist("Plain").unwrap();

        // new playlists are created pinned (favorites) in creation order
        assert_eq!(a.pinned, Some(true));
        assert_eq!(a.pin_order, Some(0));
        let order: Vec<i64> = pinned_rows(&db).iter().map(|(id, _)| *id).collect();
        assert_eq!(order, vec![a.id, b.id, c.id, plain.id]);

        // unpin everything to rebuild a chosen order
        for pl in [&a, &b, &c, &plain] {
            db.set_playlist_pinned(pl.id, false).unwrap();
        }
        assert!(pinned_rows(&db).is_empty());

        db.set_playlist_pinned(c.id, true).unwrap();
        db.set_playlist_pinned(a.id, true).unwrap();
        db.set_playlist_pinned(b.id, true).unwrap();
        let order: Vec<i64> = pinned_rows(&db).iter().map(|(id, _)| *id).collect();
        assert_eq!(order, vec![c.id, a.id, b.id]);
        let orders: Vec<i64> = pinned_rows(&db).iter().map(|(_, pos)| *pos).collect();
        assert_eq!(orders, vec![0, 1, 2]);

        db.move_pinned_playlist(b.id, 0).unwrap();
        let order: Vec<i64> = pinned_rows(&db).iter().map(|(id, _)| *id).collect();
        assert_eq!(order, vec![b.id, c.id, a.id]);

        db.move_pinned_playlist(b.id, 99).unwrap();
        let order: Vec<i64> = pinned_rows(&db).iter().map(|(id, _)| *id).collect();
        assert_eq!(order, vec![c.id, a.id, b.id]);

        db.move_pinned_playlist(a.id, -3).unwrap();
        let order: Vec<i64> = pinned_rows(&db).iter().map(|(id, _)| *id).collect();
        assert_eq!(order, vec![a.id, c.id, b.id]);

        db.set_playlist_pinned(c.id, false).unwrap();
        assert_eq!(pinned_rows(&db), vec![(a.id, 0), (b.id, 1)]);
        let playlists = db.list_playlists().unwrap();
        let by_id: HashMap<i64, Playlist> =
            playlists.iter().map(|p| (p.id, p.clone())).collect();
        assert_eq!(by_id[&c.id].pinned, Some(false));
        assert_eq!(by_id[&c.id].pin_order, None);
        assert_eq!(by_id[&plain.id].pinned, Some(false));

        db.set_playlist_pinned(a.id, true).unwrap();
        assert_eq!(pinned_rows(&db), vec![(b.id, 0), (a.id, 1)]);

        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn favorites_order_mixes_kinds_and_tolerates_unknown_ids() {
        let (db, dir) = test_db("favorder");
        let media_0 = fixture_file(&dir, "one.mp3");
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        db.upsert_scanned_tracks(
            &[track_input(&media_0, folder.id, "One", Some("Band"), Some("LP"))],
            &[],
        )
        .unwrap();
        let artist_id = db
            .with_conn(|c| {
                c.query_row("SELECT id FROM artists WHERE name = 'Band'", [], |r| r.get(0))
                    .map_err(db_err)
            })
            .unwrap();
        let album_id: i64 = db
            .with_conn(|c| {
                c.query_row("SELECT id FROM albums WHERE title = 'LP'", [], |r| r.get(0))
                    .map_err(db_err)
            })
            .unwrap();
        db.toggle_favorite_artist(artist_id).unwrap();
        db.toggle_favorite_album(album_id).unwrap();
        let pl = db.create_playlist("Mix").unwrap();

        // seeded by MIGRATION_12 for what already existed, then extended by whatever
        // the sidebar sends - so the only thing worth asserting is the round trip
        let wanted = vec![
            FavoriteOrderEntry { kind: "artist".into(), ref_id: artist_id },
            FavoriteOrderEntry { kind: "playlist".into(), ref_id: pl.id },
            FavoriteOrderEntry { kind: "album".into(), ref_id: album_id },
        ];
        db.set_favorites_order(&wanted).unwrap();
        assert_eq!(db.list_favorites_order().unwrap(), wanted);

        // a kind interleaved with others still gets a contiguous pin_order, and the
        // Likes playlist - pinned but never sent - lands after it rather than colliding
        let likes = db
            .list_playlists()
            .unwrap()
            .into_iter()
            .find(|p| p.is_likes == Some(true))
            .expect("likes playlist exists");
        assert_eq!(pinned_rows(&db), vec![(pl.id, 0), (likes.id, 1)]);

        // an id that no longer resolves survives a round trip: readers skip it, and
        // the next reorder that omits it is what finally collects it
        let with_ghost = vec![
            FavoriteOrderEntry { kind: "album".into(), ref_id: 9999 },
            FavoriteOrderEntry { kind: "artist".into(), ref_id: artist_id },
            // a duplicate would break the primary key; it is dropped instead
            FavoriteOrderEntry { kind: "artist".into(), ref_id: artist_id },
        ];
        db.set_favorites_order(&with_ghost).unwrap();
        assert_eq!(
            db.list_favorites_order().unwrap(),
            vec![
                FavoriteOrderEntry { kind: "album".into(), ref_id: 9999 },
                FavoriteOrderEntry { kind: "artist".into(), ref_id: artist_id },
            ]
        );
        assert!(db
            .set_favorites_order(&[FavoriteOrderEntry { kind: "track".into(), ref_id: 1 }])
            .is_err());

        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn app_settings_upsert_and_read() {
        let (db, dir) = test_db("settings");
        assert_eq!(db.get_app_setting("theme").unwrap(), None);
        db.set_app_setting("theme", "dark").unwrap();
        assert_eq!(db.get_app_setting("theme").unwrap().as_deref(), Some("dark"));
        db.set_app_setting("theme", "midnight").unwrap();
        assert_eq!(
            db.get_app_setting("theme").unwrap().as_deref(),
            Some("midnight")
        );
        db.set_app_setting("volume", "0.4").unwrap();
        assert_eq!(db.get_app_setting("volume").unwrap().as_deref(), Some("0.4"));
        assert_eq!(
            db.get_app_setting("theme").unwrap().as_deref(),
            Some("midnight")
        );
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn lyrics_round_trip_through_scanned_tracks() {
        let (db, dir) = test_db("lyrics");
        let media_0 = fixture_file(&dir, "s.mp3");
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let mut input = track_input(&media_0, folder.id, "Song", Some("Art"), None);
        input.lyrics = Some("first verse".to_string());
        db.upsert_scanned_tracks(&[input], &[]).unwrap();
        let track_id: i64 = db
            .with_conn(|c| c.query_row("SELECT id FROM tracks", [], |r| r.get(0)).map_err(db_err))
            .unwrap();
        assert_eq!(
            db.get_track_lyrics(track_id).unwrap().as_deref(),
            Some("first verse")
        );
        let mut changed = track_input(&media_0, folder.id, "Song", Some("Art"), None);
        changed.lyrics = Some("second verse".to_string());
        db.upsert_scanned_tracks(&[], &[changed]).unwrap();
        assert_eq!(
            db.get_track_lyrics(track_id).unwrap().as_deref(),
            Some("second verse")
        );
        let mut cleared = track_input(&media_0, folder.id, "Song", Some("Art"), None);
        cleared.lyrics = None;
        db.upsert_scanned_tracks(&[], &[cleared]).unwrap();
        assert_eq!(db.get_track_lyrics(track_id).unwrap(), None);
        assert_eq!(db.get_track_lyrics(987654).unwrap(), None);
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn lyrics_override_survives_rescan_and_resets() {
        let (db, dir) = test_db("lyrover");
        let media_0 = fixture_file(&dir, "s.mp3");
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let mut input = track_input(&media_0, folder.id, "Song", Some("Art"), None);
        input.lyrics = Some("scanned verse".to_string());
        db.upsert_scanned_tracks(&[input], &[]).unwrap();
        let track_id: i64 = db
            .with_conn(|c| c.query_row("SELECT id FROM tracks", [], |r| r.get(0)).map_err(db_err))
            .unwrap();

        assert_eq!(db.get_lyrics_override(track_id).unwrap(), None);
        db.set_lyrics_override(
            track_id,
            "lrclib",
            Some("Other Artist"),
            Some("Other Title"),
            "[00:01.00]pinned line",
            -500,
        )
        .unwrap();

        // The whole point of the separate table: a rescan rewrites tracks.lyrics
        // but must not touch what the user pinned.
        let mut changed = track_input(&media_0, folder.id, "Song", Some("Art"), None);
        changed.lyrics = Some("rescanned verse".to_string());
        db.upsert_scanned_tracks(&[], &[changed]).unwrap();
        assert_eq!(
            db.get_track_lyrics(track_id).unwrap().as_deref(),
            Some("rescanned verse")
        );
        let pinned = db.get_lyrics_override(track_id).unwrap().unwrap();
        assert_eq!(pinned.provider, "lrclib");
        assert_eq!(pinned.source_artist.as_deref(), Some("Other Artist"));
        assert_eq!(pinned.source_title.as_deref(), Some("Other Title"));
        assert_eq!(pinned.lrc, "[00:01.00]pinned line");
        assert_eq!(pinned.offset_ms, -500);

        // Re-pinning replaces rather than duplicating, and the offset can be nudged
        // on its own once something is pinned.
        db.set_lyrics_override(track_id, "genius", None, None, "plain words", 0)
            .unwrap();
        let repinned = db.get_lyrics_override(track_id).unwrap().unwrap();
        assert_eq!(repinned.provider, "genius");
        assert_eq!(repinned.source_artist, None);
        assert_eq!(repinned.offset_ms, 0);
        assert!(db.set_lyrics_override_offset(track_id, 1500).unwrap());
        assert_eq!(db.get_lyrics_override(track_id).unwrap().unwrap().offset_ms, 1500);
        assert!(!db.set_lyrics_override_offset(987654, 500).unwrap());

        db.clear_lyrics_override(track_id).unwrap();
        assert_eq!(db.get_lyrics_override(track_id).unwrap(), None);
        // Idempotent, and unknown ids are not an error.
        db.clear_lyrics_override(track_id).unwrap();
        db.clear_lyrics_override(987654).unwrap();
        assert_eq!(db.get_lyrics_override(987654).unwrap(), None);
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn track_search_unicode_case_insensitive_and_fuzzy() {
        let (db, dir) = test_db("usearch");
        let media_0 = fixture_file(&dir, "a.mp3");
        let media_1 = fixture_file(&dir, "z.mp3");
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let mut apple =
            track_input(&media_0, folder.id, "Эппл", Some("Купце"), Some("Апельсин"));
        apple.genre = Some("Рок".to_string());
        let zen = track_input(&media_1, folder.id, "Zenith", Some("Lumen"), None);
        let counts = db.upsert_scanned_tracks(&[apple, zen], &[]).unwrap();
        assert_eq!(counts, (2, 0));
        for q in ["эпп", "ЭПП", "купц"] {
            let hits = db.list_tracks(q, 10, 0).unwrap();
            assert_eq!(hits.len(), 1);
            assert_eq!(hits[0].title, "Эппл");
            assert_eq!(hits[0].artist_name.as_deref(), Some("Купце"));
        }
        let fuzzy = db.list_tracks("апл", 10, 0).unwrap();
        assert_eq!(fuzzy.len(), 1);
        assert_eq!(fuzzy[0].title, "Эппл");
        assert!(db.list_tracks("жжж", 10, 0).unwrap().is_empty());
        assert_eq!(db.search_all("КУПЦ").unwrap().tracks.len(), 1);
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn search_text_backfill_repairs_legacy_rows() {
        let (db, dir) = test_db("backfill");
        let folder = db.add_library_folder(r"C:\legacy").unwrap();
        db.with_conn(|c| {
            c.execute(
                "INSERT INTO tracks(path, folder_id, title, added_at) VALUES(?1, ?2, ?3, ?4)",
                params![r"C:\legacy\o.mp3", folder.id, "Древний Лес", now()],
            )
            .map_err(db_err)
        })
        .unwrap();
        let stale: i64 = db
            .with_conn(|c| {
                c.query_row("SELECT COUNT(*) FROM tracks WHERE search_text = ''", [], |r| r.get(0))
                    .map_err(db_err)
            })
            .unwrap();
        assert_eq!(stale, 1);
        db.backfill_search_text().unwrap();
        let hits = db.list_tracks("ДРЕВНИЙ", 10, 0).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].title, "Древний Лес");
        let fuzzy = db.list_tracks("длес", 10, 0).unwrap();
        assert_eq!(fuzzy.len(), 1);
        assert_eq!(fuzzy[0].id, hits[0].id);
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn album_artist_search_unicode_contains_and_fuzzy() {
        let (db, dir) = test_db("ucatalog");
        let media_0 = fixture_file(&dir, "a.mp3");
        let media_1 = fixture_file(&dir, "b.mp3");
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let mut t1 = track_input(&media_0, folder.id, "Трек", Some("Заря"), Some("Север"));
        t1.genre = Some("Инди".to_string());
        let t2 =
            track_input(&media_1, folder.id, "North Wind", Some("Lumen"), Some("Horizon"));
        db.upsert_scanned_tracks(&[t1, t2], &[]).unwrap();
        let albums = db.list_albums("СЕВЕР").unwrap();
        assert_eq!(albums.len(), 1);
        assert_eq!(albums[0].title, "Север");
        let fuzzy_albums = db.list_albums("севр").unwrap();
        assert_eq!(fuzzy_albums.len(), 1);
        assert_eq!(fuzzy_albums[0].title, "Север");
        let artists = db.list_artists("зар").unwrap();
        assert_eq!(artists.len(), 1);
        assert_eq!(artists[0].name, "Заря");
        let fuzzy_artists = db.list_artists("ЗРЯ").unwrap();
        assert_eq!(fuzzy_artists.len(), 1);
        assert_eq!(fuzzy_artists[0].name, "Заря");
        let hits = db.search_all("север").unwrap();
        assert_eq!(hits.tracks.len(), 1);
        assert_eq!(hits.albums.len(), 1);
        assert!(hits.artists.is_empty());
        assert!(db.list_albums("жжж").unwrap().is_empty());
        assert!(db.list_artists("жжж").unwrap().is_empty());
        assert!(db.search_all("жжж").unwrap().tracks.is_empty());
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn search_folds_yo_and_nfkc_for_both_queries_and_candidates() {
        let (db, dir) = test_db("search_fold");
        let media = fixture_file(&dir, "fold.mp3");
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let input = track_input(
            &media,
            folder.id,
            "Ёлка Test",
            Some("Ёлочка"),
            Some("Тёплый Ａｌｂｕｍ"),
        );
        db.upsert_scanned_tracks(&[input], &[]).unwrap();

        for query in ["елка", "ёлка", "ЕЛКА", "Ｔｅｓｔ"] {
            let hits = db.list_tracks(query, 10, 0).unwrap();
            assert_eq!(hits.len(), 1, "query should match: {query}");
            assert_eq!(hits[0].title, "Ёлка Test");
        }
        assert_eq!(db.list_albums("теплый").unwrap().len(), 1);
        assert_eq!(db.list_albums("album").unwrap().len(), 1);
        assert_eq!(db.list_artists("елоч").unwrap().len(), 1);

        let track_id = db.list_tracks("елка", 1, 0).unwrap()[0].id;
        db.with_conn(|conn| {
            conn.execute(
                "UPDATE tracks SET search_text = ?1 WHERE id = ?2",
                params!["ёлка test ёлочка тёплый ａｌｂｕｍ", track_id],
            )
            .map_err(db_err)
        })
        .unwrap();
        for query in ["елка", "album"] {
            assert_eq!(db.list_tracks(query, 10, 0).unwrap().len(), 1);
        }

        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn upsert_sc_track_is_idempotent_and_updates_fields() {
        let (db, dir) = test_db("scupsert");
        let first = db
            .upsert_sc_track("777001", "Original Title", "SC Artist", 195_000, Some("https://art/1.jpg"))
            .unwrap();
        let second = db
            .upsert_sc_track("777001", "Updated Title", "SC Artist Two", 201_500, None)
            .unwrap();
        assert_eq!(first, second);
        let count: i64 = db
            .with_conn(|c| c.query_row("SELECT COUNT(*) FROM tracks", [], |r| r.get(0)).map_err(db_err))
            .unwrap();
        assert_eq!(count, 1);
        let (path, title, artist_name, duration_sec, cover_path): (
            String,
            String,
            Option<String>,
            Option<f64>,
            Option<String>,
        ) = db
            .with_conn(|c| {
                c.query_row(
                    "SELECT path, title, artist_name, duration_sec, cover_path FROM tracks WHERE id = ?1",
                    params![first],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                )
                .map_err(db_err)
            })
            .unwrap();
        assert_eq!(path, "soundcloud://777001");
        assert_eq!(title, "Updated Title");
        assert_eq!(artist_name.as_deref(), Some("SC Artist Two"));
        assert!((duration_sec.unwrap() - 201.5).abs() < 1e-9);
        assert_eq!(cover_path.as_deref(), Some("https://art/1.jpg"));
        let (source, external_id, folder_is_null): (String, Option<String>, i64) = db
            .with_conn(|c| {
                c.query_row(
                    "SELECT source, external_id, folder_id IS NULL FROM tracks WHERE id = ?1",
                    params![first],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .map_err(db_err)
            })
            .unwrap();
        assert_eq!(source, "soundcloud");
        assert_eq!(external_id.as_deref(), Some("777001"));
        assert_eq!(folder_is_null, 1);
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn soundcloud_rows_hidden_from_library_but_kept_in_playlists() {
        let (db, dir) = test_db("schidden");
        let media_0 = fixture_file(&dir, "sun.mp3");
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let local = seed_track(&db, folder.id, &media_0, "Sunlit Path", "Lumen", None, 120.0);
        let sc_id = db.upsert_sc_track("42", "Nightdrive Zqx", "Neon Wolf", 240_000, None).unwrap();
        assert_ne!(local, sc_id);

        let browse = db.list_tracks("", 50, 0).unwrap();
        let browse_ids: Vec<i64> = browse.iter().map(|t| t.id).collect();
        assert_eq!(browse_ids, vec![local]);

        assert!(db.list_tracks("nightdrive", 50, 0).unwrap().is_empty());
        assert!(db.search_all("nightdrive").unwrap().tracks.is_empty());
        assert!(db.search_all("zqx").unwrap().tracks.is_empty());

        let local_hits = db.list_tracks("sunlit", 50, 0).unwrap();
        assert_eq!(local_hits.len(), 1);
        assert_eq!(local_hits[0].id, local);

        let pl = db.create_playlist("Blend").unwrap();
        db.playlist_add_track(pl.id, sc_id).unwrap();
        db.playlist_add_track(pl.id, local).unwrap();
        let rows = db.get_playlist_tracks(pl.id).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].track.id, sc_id);
        assert_eq!(rows[0].track.source, "soundcloud");
        assert_eq!(rows[0].track.path, "soundcloud://42");
        assert_eq!(rows[0].track.external_id.as_deref(), Some("42"));
        assert_eq!(rows[0].track.artist_name.as_deref(), Some("Neon Wolf"));
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn artist_display_coalesce_prefers_join_then_override() {
        let (db, dir) = test_db("coalname");
        let media_0 = fixture_file(&dir, "a.mp3");
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let local = seed_track(&db, folder.id, &media_0, "Song", "Real Artist", None, 60.0);
        let sc = db
            .upsert_sc_track("55", "Remote Song", "Override Artist", 90_000, None)
            .unwrap();
        let pl = db.create_playlist("Coalesce").unwrap();
        db.playlist_add_track(pl.id, local).unwrap();
        db.playlist_add_track(pl.id, sc).unwrap();
        let rows = db.get_playlist_tracks(pl.id).unwrap();
        assert_eq!(rows[0].track.artist_name.as_deref(), Some("Real Artist"));
        assert!(rows[0].track.artist_id.is_some());
        assert_eq!(rows[1].track.artist_name.as_deref(), Some("Override Artist"));
        assert!(rows[1].track.artist_id.is_none());
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn search_query_variants_cover_layout_and_phonetics() {
        let positional = search_query_variants("ifvfy");
        assert_eq!(positional[0], "ifvfy");
        assert!(positional.contains(&"шаман".to_string()));
        assert!(search_query_variants("zppp").contains(&"зппп".to_string()));
        assert_eq!(search_query_variants("шаман")[0], "шаман");
        assert!(search_query_variants("шаман").contains(&"ifvfy".to_string()));
        assert!(search_query_variants("зппп").contains(&"pggg".to_string()));
        let mixed = search_query_variants("шаman");
        assert_eq!(mixed.len(), 1);
        assert_eq!(mixed[0], "шаman");
    }

    #[test]
    fn track_search_tolerates_layout_swap_and_transliteration() {
        let (db, dir) = test_db("layout");
        let media_0 = fixture_file(&dir, "s.mp3");
        let media_1 = fixture_file(&dir, "z.mp3");
        let media_2 = fixture_file(&dir, "l.mp3");
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let inputs = vec![
            track_input(&media_0, folder.id, "Шаман", Some("Горная"), None),
            track_input(&media_1, folder.id, "Зппп", Some("Круг"), None),
            track_input(&media_2, folder.id, "Zppp", Some("Loop"), None),
        ];
        let counts = db.upsert_scanned_tracks(&inputs, &[]).unwrap();
        assert_eq!(counts, (3, 0));
        for q in ["ifvfy", "Шаман"] {
            let hits = db.list_tracks(q, 10, 0).unwrap();
            assert_eq!(hits.len(), 1, "query {} -> {:?}", q, hits.len());
            assert_eq!(hits[0].title, "Шаман");
        }
        // The paged library must retain the same spelling support under filters.
        let swapped = db.library_tracks("ifvfy", 10, 0, "title", "local", "recent").unwrap();
        assert_eq!(swapped[0].title, "Шаман");
        let page1 = db.library_tracks("zppp", 1, 0, "title", "local", "all").unwrap();
        let page2 = db.library_tracks("zppp", 1, 1, "title", "local", "all").unwrap();
        assert_ne!(page1[0].id, page2[0].id);
        assert!(db.library_tracks("zppp", 1, 2, "title", "local", "all").unwrap().is_empty());
        assert!(db.library_tracks("Шаман", 20, 0, "title", "youtube", "all").unwrap().is_empty());
        let phonetic = db.list_tracks("zppp", 10, 0).unwrap();
        assert!(phonetic.iter().any(|t| t.title == "Зппп"));
        assert!(phonetic.iter().any(|t| t.title == "Zppp"));
        let reverse = db.list_tracks("pggg", 10, 0).unwrap();
        assert!(reverse.iter().any(|t| t.title == "Zppp"), "pggg must find Zppp");
        let cyr_query = db.list_tracks("зппп", 10, 0).unwrap();
        assert!(cyr_query.iter().any(|t| t.title == "Zppp"));
        assert!(cyr_query.iter().any(|t| t.title == "Зппп"));
        assert!(db.list_tracks("шаman", 10, 0).unwrap().is_empty());
        assert!(db.list_tracks("жжж", 10, 0).unwrap().is_empty());
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn likes_playlist_auto_created_cannot_be_deleted_and_tracks_toggle() {
        let (db, dir) = test_db("likes");
        let media_0 = fixture_file(&dir, "a.mp3");
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let t1 = seed_track(&db, folder.id, &media_0, "Song One", "Artist", None, 90.0);
        let t2 = db.upsert_sc_track("900", "SC Song", "SC Artist", 120_000, None).unwrap();

        let playlists = db.list_playlists().unwrap();
        assert_eq!(playlists.len(), 1);
        let likes = &playlists[0];
        assert_eq!(likes.is_likes, Some(true));
        assert_eq!(likes.pinned, Some(true));

        assert!(db.like_track(t1).unwrap());
        assert!(db.like_track(t2).unwrap());
        assert!(!db.like_track(t1).unwrap());

        let liked = db.list_liked_track_ids().unwrap();
        assert_eq!(liked, vec![t1, t2]);

        assert!(db.list_tracks("", 10, 0).unwrap().iter().all(|t| t.id != t2));

        assert!(db.unlike_track(t1).unwrap());
        assert_eq!(db.list_liked_track_ids().unwrap(), vec![t2]);

        assert!(db.delete_playlist(likes.id).is_err());
        assert!(db.list_playlists().unwrap().iter().any(|p| p.id == likes.id));

        db.rename_playlist(likes.id, "My Likes").unwrap();
        assert_eq!(db.list_playlists().unwrap()[0].name, "My Likes");
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn cached_soundcloud_tracks_become_visible_in_library_and_search() {
        let (db, dir) = test_db("scvis");
        let media_0 = fixture_file(&dir, "l.mp3");
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let local = seed_track(&db, folder.id, &media_0, "Local Song", "Local", None, 60.0);
        let sc = db.upsert_sc_track("901", "Cached Song", "Net Artist", 100_000, None).unwrap();

        assert_eq!(db.count_tracks().unwrap(), 1);
        let browse = db.list_tracks("", 10, 0).unwrap();
        assert_eq!(browse.iter().map(|t| t.id).collect::<Vec<_>>(), vec![local]);

        db.mark_sc_cached("901", 4096).unwrap();
        assert_eq!(db.count_tracks().unwrap(), 2);
        let browse = db.list_tracks("", 10, 0).unwrap();
        assert!(browse.iter().any(|t| t.id == sc));
        let hits = db.list_tracks("cached song", 10, 0).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].id, sc);
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn playlist_cover_follows_last_added_track_with_cover() {
        let (db, dir) = test_db("plcover");
        let media_0 = fixture_file(&dir, "a.mp3");
        let media_1 = fixture_file(&dir, "b.mp3");
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let t1 = seed_track(&db, folder.id, &media_0, "One", "A", None, 60.0);
        let t2 = seed_track(&db, folder.id, &media_1, "Two", "B", None, 60.0);
        db.with_conn(|c| {
            c.execute(
                "UPDATE tracks SET cover_path = 'covers/a.png' WHERE id = ?1",
                params![t1],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })
        .unwrap();
        let pl = db.create_playlist("Mix").unwrap();
        db.playlist_add_track(pl.id, t1).unwrap();
        let cover = db
            .list_playlists()
            .unwrap()
            .into_iter()
            .find(|p| p.id == pl.id)
            .unwrap()
            .cover_path;
        assert_eq!(cover.as_deref(), Some("covers/a.png"));

        db.playlist_add_track(pl.id, t2).unwrap();
        let cover = db
            .list_playlists()
            .unwrap()
            .into_iter()
            .find(|p| p.id == pl.id)
            .unwrap()
            .cover_path;
        assert_eq!(cover.as_deref(), Some("covers/a.png"));

        db.with_conn(|c| {
            c.execute(
                "UPDATE tracks SET cover_path = 'covers/b.png' WHERE id = ?1",
                params![t2],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })
        .unwrap();
        let cover = db
            .list_playlists()
            .unwrap()
            .into_iter()
            .find(|p| p.id == pl.id)
            .unwrap()
            .cover_path;
        assert_eq!(cover.as_deref(), Some("covers/b.png"));
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn custom_playlist_cover_persists_and_overrides_track_collages() {
        let (db, dir) = test_db("customplcover");
        let media = [
            fixture_file(&dir, "a.mp3"),
            fixture_file(&dir, "b.mp3"),
            fixture_file(&dir, "c.mp3"),
        ];
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let tracks = [
            seed_track(&db, folder.id, &media[0], "One", "A", None, 60.0),
            seed_track(&db, folder.id, &media[1], "Two", "B", None, 60.0),
            seed_track(&db, folder.id, &media[2], "Three", "C", None, 60.0),
        ];
        db.with_conn(|conn| {
            for (track_id, cover) in tracks.iter().zip(["covers/a.png", "covers/b.png", "covers/c.png"]) {
                conn.execute("UPDATE tracks SET cover_path = ?1 WHERE id = ?2", params![cover, track_id])
                    .map_err(db_err)?;
            }
            Ok(())
        }).unwrap();

        let custom = db.create_playlist_with_cover("Custom cover", Some("covers/selected.png")).unwrap();
        let automatic = db.create_playlist("Track covers").unwrap();
        for track_id in tracks {
            db.playlist_add_track(custom.id, track_id).unwrap();
            db.playlist_add_track(automatic.id, track_id).unwrap();
        }

        let listed = db.list_playlists().unwrap();
        assert_eq!(listed.iter().find(|playlist| playlist.id == custom.id).unwrap().cover_path.as_deref(), Some("covers/selected.png"));
        assert_eq!(listed.iter().find(|playlist| playlist.id == automatic.id).unwrap().cover_path.as_deref(), Some("covers/c.png"));
        let previews = db.list_playlist_cover_previews().unwrap();
        assert_eq!(previews.get(&custom.id).unwrap(), &vec!["covers/selected.png".to_string()]);
        assert_eq!(previews.get(&automatic.id).unwrap().len(), 3);
        assert_eq!(db.library_cover_path(LibraryElementKind::Playlist, custom.id).unwrap().as_deref(), Some("covers/selected.png"));

        drop(db);
        let reopened = Db::open_at(&dir.join("tempo.db")).unwrap();
        let restored = reopened.list_playlists().unwrap().into_iter().find(|playlist| playlist.id == custom.id).unwrap();
        assert_eq!(restored.cover_path.as_deref(), Some("covers/selected.png"));
        assert_eq!(reopened.list_playlist_cover_previews().unwrap().get(&custom.id).unwrap(), &vec!["covers/selected.png".to_string()]);
        drop(reopened);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn list_tracks_sorted_orders_by_each_key() {
        let (db, dir) = test_db("sort");
        let media_0 = fixture_file(&dir, "a.mp3");
        let media_1 = fixture_file(&dir, "b.mp3");
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let played = seed_track(&db, folder.id, &media_0, "Beta", "Zeta", None, 200.0);
        seed_track(&db, folder.id, &media_1, "Alpha", "Yankee", None, 100.0);
        db.upsert_sc_track("777", "Charlie", "Xray", 150_000, None).unwrap();
        db.mark_sc_cached("777", 1000).unwrap();
        db.bump_play_count(played).unwrap();

        let by_title = db.list_tracks_sorted("", "title", 10, 0).unwrap();
        assert_eq!(
            by_title.iter().map(|t| t.title.as_str()).collect::<Vec<_>>(),
            vec!["Alpha", "Beta", "Charlie"]
        );
        let by_artist = db.list_tracks_sorted("", "artist", 10, 0).unwrap();
        assert_eq!(by_artist[0].title, "Charlie");
        let by_duration = db.list_tracks_sorted("", "duration", 10, 0).unwrap();
        assert_eq!(by_duration[0].title, "Beta");
        let by_plays = db.list_tracks_sorted("", "plays", 10, 0).unwrap();
        assert_eq!(by_plays[0].title, "Beta");
        let added = db.list_tracks_sorted("", "added", 10, 0).unwrap();
        assert_eq!(added.last().map(|t| t.title.as_str()), Some("Beta"));
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn hour_picks_return_tracks_played_at_the_current_hour() {
        let (db, dir) = test_db("hourpicks");
        let media_0 = fixture_file(&dir, "m.mp3");
        let media_1 = fixture_file(&dir, "n.mp3");
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let now_track = seed_track(&db, folder.id, &media_0, "Morning", "A", None, 60.0);
        seed_track(&db, folder.id, &media_1, "Night", "B", None, 60.0);
        db.with_conn(|c| {
            c.execute(
                "INSERT INTO listening_history(track_id, played_at, listened_sec, completed, skipped) \
                 VALUES(?1, strftime('%s', 'now'), 60, 1, 0)",
                params![now_track],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })
        .unwrap();
        let picks = db.get_hour_picks(5).unwrap();
        assert_eq!(picks.len(), 1);
        assert_eq!(picks[0].id, now_track);
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn home_dormant_tracks_and_playlist_starts_use_real_history() {
        let (db, dir) = test_db("homehistory");
        let media_0 = fixture_file(&dir, "old.mp3");
        let media_1 = fixture_file(&dir, "recent.mp3");
        let media_2 = fixture_file(&dir, "never.mp3");
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let old = seed_track(&db, folder.id, &media_0, "Old", "A", None, 60.0);
        let recent = seed_track(&db, folder.id, &media_1, "Recent", "A", None, 60.0);
        seed_track(&db, folder.id, &media_2, "Never", "A", None, 60.0);
        db.with_conn(|conn| {
            conn.execute("UPDATE tracks SET last_played_at = ?1 WHERE id = ?2", params![now() - 31 * 86400, old]).map_err(db_err)?;
            Ok(())
        }).unwrap();
        db.bump_play_count(recent).unwrap();
        let dormant = db.get_dormant_tracks(now() - 30 * 86400, 10).unwrap();
        assert_eq!(dormant.iter().map(|track| track.id).collect::<Vec<_>>(), vec![old]);

        let playlist = db.create_playlist("Played often").unwrap();
        assert!(db.list_playlist_play_stats().unwrap().is_empty());
        db.record_playlist_start(playlist.id).unwrap();
        db.record_playlist_start(playlist.id).unwrap();
        let stats = db.list_playlist_play_stats().unwrap();
        assert_eq!(stats.len(), 1);
        assert_eq!(stats[0].playlist_id, playlist.id);
        assert_eq!(stats[0].play_count, 2);
        db.delete_playlist(playlist.id).unwrap();
        assert!(db.list_playlist_play_stats().unwrap().is_empty());
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn flow_lookup_only_returns_possible_library_matches() {
        let (db, dir) = test_db("flowlookup");
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let path = fixture_file(&dir, "one.mp3");
        let id = seed_track(&db, folder.id, &path, "Группа - Всё ещё!", "Группа", None, 100.0);
        let other = fixture_file(&dir, "two.mp3");
        seed_track(&db, folder.id, &other, "Other", "Group", None, 101.0);
        let matches = db.get_flow_matches(&["все еще".into()], &[]).unwrap();
        assert_eq!(matches.len(), 1);
        assert_eq!(matches[0].id, id);
        assert!(db.get_flow_matches(&[], &[]).unwrap().is_empty());
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn home_page_data_keeps_shelf_order_and_bounds_liked_tracks() {
        let (db, dir) = test_db("homepagedata");
        let folder = db.add_library_folder(dir.to_str().unwrap()).unwrap();
        let track_ids: Vec<_> = (0..36)
            .map(|index| {
                let path = fixture_file(&dir, &format!("track-{index}.mp3"));
                seed_track(&db, folder.id, &path, &format!("Track {index}"), "Artist", None, 60.0)
            })
            .collect();
        let likes = db.list_playlists().unwrap().into_iter().find(|playlist| playlist.is_likes == Some(true)).unwrap();
        for track_id in track_ids.iter().take(27) {
            db.like_track(*track_id).unwrap();
        }

        let first_playlist = db.create_playlist("First playlist").unwrap();
        let second_playlist = db.create_playlist("Second playlist").unwrap();
        db.playlist_add_track(first_playlist.id, track_ids[0]).unwrap();
        db.playlist_add_track(second_playlist.id, track_ids[1]).unwrap();
        db.record_playlist_start(first_playlist.id).unwrap();
        db.record_playlist_start(second_playlist.id).unwrap();
        db.record_playlist_start(second_playlist.id).unwrap();

        let current = now();
        db.with_conn(|conn| {
            let mut insert = conn.prepare(
                "INSERT INTO listening_history(track_id, played_at, listened_sec, completed, skipped) \
                 VALUES(?1, ?2, 60, 1, 0)"
            ).map_err(db_err)?;
            insert.execute(params![track_ids[35], current - 31 * 86400]).map_err(db_err)?;
            for (index, track_id) in track_ids.iter().take(35).enumerate() {
                insert.execute(params![track_id, current - 200 - index as i64]).map_err(db_err)?;
            }
            for seconds_ago in 0..110 {
                insert.execute(params![track_ids[0], current - seconds_ago]).map_err(db_err)?;
            }
            Ok(())
        }).unwrap();

        let home = db.get_home_page_data().unwrap();
        assert_eq!(home.total, 36);
        assert_eq!(home.mix_library.len(), 36);
        assert_eq!(home.mix_library[0].id, *track_ids.last().unwrap());
        assert_eq!(home.played.iter().map(|track| track.id).collect::<Vec<_>>(), track_ids[..32]);
        assert_eq!(home.liked_tracks.len(), 24);
        assert_eq!(home.liked_tracks[0].id, track_ids[26]);
        assert_eq!(home.likes_playlist.unwrap().id, likes.id);
        assert!(home.has_playlist_history);
        assert_eq!(home.featured_playlists[0].id, second_playlist.id);

        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
