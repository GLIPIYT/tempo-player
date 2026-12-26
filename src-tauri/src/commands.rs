use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use futures_util::StreamExt;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::database::{Db, MetadataDbUpdate};
use crate::metadata::{self, ArtworkChange, EditableMetadata, StagedTagWrite};
use crate::models::{
    Album, AlbumDetail, AnalyticsData, Artist, ArtistDetail, CoversCacheInfo, FavoriteOrderEntry,
    HiddenTrack, HistoryEntryDto, LibraryFolder, ListeningPeriodStats, LoudnessJob,
    LyricsEditorDocument, LyricsOverride, Playlist, LibraryElementKind, PlaylistTrack, ScanPhase,
    ScanProgress, ScanSummary, SearchResults, Track,
    TrackArtworkEdit, TrackMetadataEditRequest, TrackMetadataEditorState, TrackMetadataOriginal,
};
use crate::scanner;

pub struct AppState {
    pub db: Arc<Db>,
    pub covers_dir: PathBuf,
    pub fonts_dir: PathBuf,
    pub backgrounds_dir: PathBuf,
    pub avatars_dir: PathBuf,
    pub sc_cache_dir: PathBuf,
    /// Kept apart from the SoundCloud cache: clearing one must not delete the
    /// other's files.
    pub yt_cache_dir: PathBuf,
    /// Tools the app fetches for itself, currently just yt-dlp.
    pub bin_dir: PathBuf,
}

#[tauri::command]
pub async fn resolve_library_audio_path(state: State<'_, AppState>, track_id: i64) -> Result<Option<String>, String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || db.resolve_registered_audio_path(Some(track_id), None, None))
        .await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn list_custom_mix_rules(state: State<'_, AppState>) -> Result<Vec<crate::custom_mixes::CustomMixRule>, String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || db.list_custom_mix_rules()).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn save_custom_mix_rule(state: State<'_, AppState>, rule: crate::custom_mixes::CustomMixRule) -> Result<crate::custom_mixes::CustomMixRule, String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || db.save_custom_mix_rule(rule)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn delete_custom_mix_rule(state: State<'_, AppState>, rule_id: i64) -> Result<(), String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || db.delete_custom_mix_rule(rule_id)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn get_custom_mix_candidates(state: State<'_, AppState>) -> Result<Vec<crate::custom_mixes::CustomMixCandidate>, String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || db.get_custom_mix_candidates()).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn get_flow_matches(
    state: State<'_, AppState>,
    titles: Vec<String>,
    soundcloud_ids: Vec<String>,
) -> Result<Vec<Track>, String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || db.get_flow_matches(&titles, &soundcloud_ids))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn get_home_page_data(state: State<'_, AppState>) -> Result<crate::models::HomePageData, String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || db.get_home_page_data()).await.map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn get_custom_mix_snapshot(state: State<'_, AppState>, rule_id: i64) -> Result<Option<crate::custom_mixes::CustomMixSnapshot>, String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || db.get_custom_mix_snapshot(rule_id)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn save_custom_mix_snapshot(state: State<'_, AppState>, rule_id: i64, snapshot: crate::custom_mixes::CustomMixSnapshot) -> Result<(), String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || db.save_custom_mix_snapshot(rule_id, snapshot)).await.map_err(|e| e.to_string())?
}

fn sc_cache_options(state: &AppState, configured: Option<String>) -> crate::soundcloud_store::CacheOptions {
    let ytdlp_path = configured.unwrap_or_else(|| {
        state.db.get_app_setting(crate::native_audio::models::NATIVE_STATE_SETTING)
            .ok().flatten()
            .and_then(|json| serde_json::from_str::<serde_json::Value>(&json).ok())
            .and_then(|value| value.pointer("/settings/ytdlpPath").and_then(|value| value.as_str()).map(str::to_owned))
            .unwrap_or_default()
    });
    crate::soundcloud_store::CacheOptions { bin_dir: state.bin_dir.clone(), ytdlp_path, temporary_flow: false }
}

const SCAN_EVENT: &str = "scan://progress";
const PROGRESS_INTERVAL_MS: u64 = 150;

fn ytdlp_cache_locks(
) -> &'static Mutex<HashMap<PathBuf, Weak<tokio::sync::Mutex<()>>>> {
    static LOCKS: OnceLock<Mutex<HashMap<PathBuf, Weak<tokio::sync::Mutex<()>>>>> =
        OnceLock::new();
    LOCKS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn ytdlp_cache_lock(path: &Path) -> Arc<tokio::sync::Mutex<()>> {
    let mut locks = ytdlp_cache_locks()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    locks.retain(|_, lock| lock.strong_count() > 0);
    if let Some(lock) = locks.get(path).and_then(Weak::upgrade) {
        return lock;
    }
    let lock = Arc::new(tokio::sync::Mutex::new(()));
    locks.insert(path.to_path_buf(), Arc::downgrade(&lock));
    lock
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn clean_unc(path: &Path) -> String {
    let s = path.to_string_lossy().into_owned();
    s.strip_prefix(r"\\?\").unwrap_or(&s).to_string()
}

fn is_under(path: &str, root: &str) -> bool {
    let p = path.replace('/', "\\").to_lowercase();
    let r = root.replace('/', "\\").to_lowercase();
    let r = r.trim_end_matches('\\');
    p.starts_with(&format!("{r}\\"))
}

fn emit_progress(
    app: &AppHandle,
    phase: ScanPhase,
    scanned_files: u32,
    added: u32,
    updated: u32,
    removed: u32,
    unchanged: u32,
    errors: u32,
    current_file: Option<String>,
) {
    let _ = app.emit(
        SCAN_EVENT,
        ScanProgress {
            phase,
            scanned_files,
            added,
            updated,
            removed,
            unchanged,
            errors,
            current_file,
        },
    );
}

fn scan_folder_blocking(
    db: &Db,
    covers_dir: &Path,
    app: &AppHandle,
    folder_id: i64,
    root: &str,
    force: bool,
) -> Result<ScanSummary, String> {
    static SCAN_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    let _scan_guard = SCAN_LOCK.get_or_init(|| Mutex::new(())).lock().map_err(|_| "library scan lock poisoned".to_string())?;
    if !Path::new(root).is_dir() || !db.list_library_folders()?.iter()
        .any(|folder| folder.id == folder_id && folder.path == root) {
        return Err("library folder unavailable".into());
    }
    let started = Instant::now();
    emit_progress(app, ScanPhase::Started, 0, 0, 0, 0, 0, 0, None);

    let known: HashMap<String, crate::models::FileStamp> = if force {
        HashMap::new()
    } else {
        // A replacement file may intentionally live outside its original
        // folder. It cannot be considered missing by this directory walk.
        let mut stamps = db.list_file_stamps(folder_id)?;
        stamps.retain(|path, _| is_under(path, root));
        stamps
    };

    let last_emit = Arc::new(AtomicU64::new(now_millis()));
    let emitter_app = app.clone();
    let throttle = last_emit.clone();
    let on_tick = move |tick: scanner::Tick| {
        let now = now_millis();
        let prev = throttle.load(Ordering::Relaxed);
        if now.saturating_sub(prev) >= PROGRESS_INTERVAL_MS
            && throttle
                .compare_exchange(prev, now, Ordering::Relaxed, Ordering::Relaxed)
                .is_ok()
        {
            emit_progress(
                &emitter_app,
                ScanPhase::Progress,
                tick.scanned_files,
                0,
                0,
                0,
                0,
                0,
                tick.current_file,
            );
        }
    };

    let outcome = scanner::scan_incremental(
        Path::new(root),
        folder_id,
        &known,
        &db.list_hidden_paths()?,
        covers_dir,
        &on_tick,
    );

    let (added, updated) = db.upsert_scanned_tracks(&outcome.new, &outcome.updated)?;
    let removed_count = db.delete_tracks_by_paths(&outcome.removed)?;
    if added + updated + removed_count > 0 {
        crate::library_identity::request_background_refresh();
    }

    let summary = ScanSummary {
        scanned_files: outcome.scanned_files,
        added,
        updated,
        removed: removed_count,
        unchanged: outcome.unchanged,
        errors: outcome.errors,
        duration_ms: started.elapsed().as_millis() as u64,
    };
    emit_progress(
        app,
        ScanPhase::Completed,
        summary.scanned_files,
        summary.added,
        summary.updated,
        summary.removed,
        summary.unchanged,
        summary.errors,
        None,
    );
    Ok(summary)
}

fn scan_folders_sequential(
    db: &Db,
    covers_dir: &Path,
    app: &AppHandle,
    force: bool,
) -> Result<ScanSummary, String> {
    let folders = db.list_library_folders()?;
    let mut total = ScanSummary {
        scanned_files: 0,
        added: 0,
        updated: 0,
        removed: 0,
        unchanged: 0,
        errors: 0,
        duration_ms: 0,
    };
    let mut failures = 0usize;
    for folder in folders {
        match scan_folder_blocking(db, covers_dir, app, folder.id, &folder.path, force) {
            Ok(s) => {
                total.scanned_files += s.scanned_files;
                total.added += s.added;
                total.updated += s.updated;
                total.removed += s.removed;
                total.unchanged += s.unchanged;
                total.errors += s.errors;
                total.duration_ms += s.duration_ms;
            }
            Err(_) => failures += 1,
        }
    }
    if failures > 0 && total.scanned_files == 0 {
        return Err(format!("{failures} folder(s) failed to scan"));
    }
    Ok(total)
}

fn get_folder_path(state: &AppState, folder_id: i64) -> Result<String, String> {
    state
        .db
        .list_library_folders()?
        .into_iter()
        .find(|f| f.id == folder_id)
        .map(|f| f.path)
        .ok_or_else(|| "folder not found".to_string())
}

const MAX_EMBEDDED_ARTWORK_BYTES: usize = 16 * 1024 * 1024;

fn current_file_stamp_seconds(path: &Path) -> Result<(i64, i64), String> {
    let metadata = std::fs::metadata(path).map_err(|error| format!("cannot access audio file: {error}"))?;
    let size = i64::try_from(metadata.len()).map_err(|_| "audio file is too large to edit".to_string())?;
    let modified_at = metadata
        .modified()
        .ok()
        .and_then(|modified| modified.duration_since(UNIX_EPOCH).ok())
        .map(|duration| i64::try_from(duration.as_secs()).unwrap_or(i64::MAX))
        .unwrap_or(0);
    Ok((size, modified_at))
}

fn precise_stamp_matches(stamp: (u64, u128), size: i64, modified_at_ns: i64) -> bool {
    i64::try_from(stamp.0).ok() == Some(size)
        && i64::try_from(stamp.1).ok() == Some(modified_at_ns)
}

fn checked_local_track_path(
    target: &crate::database::MetadataEditTarget,
) -> Result<(PathBuf, PathBuf), String> {
    let path = std::fs::canonicalize(&target.path)
        .map_err(|error| format!("the local audio file is unavailable: {error}"))?;
    let root = std::fs::canonicalize(&target.library_folder_path)
        .map_err(|error| format!("the library folder is unavailable: {error}"))?;
    if path == root || !path.starts_with(&root) {
        return Err("The audio file is no longer inside its library folder".into());
    }
    if !path.is_file() {
        return Err("The selected track is not a file on disk".into());
    }
    Ok((path, root))
}

fn is_public_artwork_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => {
            let [a, b, c, _] = ip.octets();
            !ip.is_unspecified()
                && !ip.is_loopback()
                && !ip.is_private()
                && !ip.is_link_local()
                && !ip.is_broadcast()
                && !ip.is_multicast()
                && a != 0
                && !(a == 100 && (64..=127).contains(&b)) // shared address space
                && !(a == 192 && b == 0 && c == 0) // protocol assignments
                && !(a == 192 && b == 0 && c == 2) // documentation
                && !(a == 192 && b == 88 && c == 99) // deprecated 6to4 relay anycast
                && !(a == 198 && (b == 18 || b == 19)) // benchmarking
                && !(a == 198 && b == 51 && c == 100) // documentation
                && !(a == 203 && b == 0 && c == 113) // documentation
                && a < 224
        }
        IpAddr::V6(ip) => {
            if let Some(mapped) = ip.to_ipv4_mapped() {
                return is_public_artwork_ip(IpAddr::V4(mapped));
            }
            let segments = ip.segments();
            let global_unicast = segments[0] & 0xe000 == 0x2000;
            global_unicast
                && !ip.is_unspecified()
                && !ip.is_loopback()
                && !ip.is_multicast()
                && !(segments[0] == 0x2001 && segments[1] <= 0x01ff) // IETF special-purpose block
                && !(segments[0] == 0x2002) // 6to4 embeds an IPv4 destination
                && !(segments[0] == 0x3fff && segments[1] & 0xfff0 == 0) // documentation
        }
    }
}

fn allowed_artwork_url(url: &reqwest::Url) -> bool {
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || match url.scheme() {
            "http" => url.port().is_some_and(|port| port != 80),
            "https" => url.port().is_some_and(|port| port != 443),
            _ => true,
        }
    {
        return false;
    }
    let Some(host) = url.host_str() else { return false };
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    if host == "localhost" || host.ends_with(".localhost") || host.ends_with(".local") {
        return false;
    }
    match host.parse::<IpAddr>() {
        Ok(ip) => is_public_artwork_ip(ip),
        Err(_) => true,
    }
}

async fn resolve_public_artwork_addrs(
    url: &reqwest::Url,
) -> Result<Option<Vec<SocketAddr>>, String> {
    let host = url.host_str().ok_or("The artwork URL has no host")?;
    if host.parse::<IpAddr>().is_ok() {
        return Ok(None);
    }
    let port = url.port_or_known_default().ok_or("The artwork URL has no port")?;
    let resolved = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        tokio::net::lookup_host((host, port)),
    )
    .await
    .map_err(|_| "Artwork host lookup timed out".to_string())?
    .map_err(|error| format!("Could not resolve artwork host: {error}"))?;
    let addrs: Vec<SocketAddr> = resolved
        .filter(|address| is_public_artwork_ip(address.ip()))
        .map(|address| SocketAddr::new(address.ip(), 0))
        .collect();
    if addrs.is_empty() {
        return Err("Artwork host does not resolve to a public address".into());
    }
    Ok(Some(addrs))
}

async fn artwork_client(url: &reqwest::Url) -> Result<reqwest::Client, String> {
    let resolved = resolve_public_artwork_addrs(url).await?;
    let mut builder = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::none());
    if let Some(addrs) = resolved {
        let host = url.host_str().ok_or("The artwork URL has no host")?;
        builder = builder.resolve_to_addrs(host, &addrs);
        let without_dot = host.trim_end_matches('.');
        if without_dot != host {
            builder = builder.resolve_to_addrs(without_dot, &addrs);
        }
    }
    builder
        // A configured proxy would resolve the URL on our behalf and bypass
        // the validated, pinned DNS results above.
        .no_proxy()
        .build()
        .map_err(|error| format!("cannot prepare the artwork download: {error}"))
}

async fn read_selected_artwork(path: &str) -> Result<(Vec<u8>, String), String> {
    let data = if path.starts_with("https://") || path.starts_with("http://") {
        let mut url = reqwest::Url::parse(path)
            .map_err(|error| format!("invalid artwork URL: {error}"))?;
        if !allowed_artwork_url(&url) {
            return Err("This artwork URL is not allowed".into());
        }
        let mut response = None;
        for redirect_count in 0..=5 {
            let client = artwork_client(&url).await?;
            let current = client
                .get(url.clone())
                .send()
                .await
                .map_err(|error| format!("cannot download the selected artwork: {error}"))?;
            if current.status().is_redirection() {
                if redirect_count == 5 {
                    return Err("The artwork server redirected too many times".into());
                }
                let location = current
                    .headers()
                    .get(reqwest::header::LOCATION)
                    .and_then(|value| value.to_str().ok())
                    .ok_or("The artwork redirect did not contain a valid location")?;
                url = url
                    .join(location)
                    .map_err(|error| format!("invalid artwork redirect: {error}"))?;
                if !allowed_artwork_url(&url) {
                    return Err("The artwork redirect points to a disallowed address".into());
                }
                continue;
            }
            response = Some(current);
            break;
        }
        let response = response.ok_or("The artwork download did not complete")?;
        if !response.status().is_success() {
            return Err(format!("the artwork server returned HTTP {}", response.status()));
        }
        if response
            .content_length()
            .is_some_and(|length| length > MAX_EMBEDDED_ARTWORK_BYTES as u64)
        {
            return Err("Artwork files must be 16 MB or smaller".into());
        }
        let mut data = Vec::new();
        let mut stream = response.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|error| format!("artwork download failed: {error}"))?;
            if data.len().saturating_add(chunk.len()) > MAX_EMBEDDED_ARTWORK_BYTES {
                return Err("Artwork files must be 16 MB or smaller".into());
            }
            data.extend_from_slice(&chunk);
        }
        data
    } else {
        let file_path = Path::new(path);
        let file_size = std::fs::metadata(file_path)
            .map_err(|error| format!("the selected artwork is unavailable: {error}"))?
            .len();
        if file_size > MAX_EMBEDDED_ARTWORK_BYTES as u64 {
            return Err("Artwork files must be 16 MB or smaller".into());
        }
        tokio::fs::read(file_path)
            .await
            .map_err(|error| format!("cannot read the selected artwork: {error}"))?
    };

    decode_artwork(data)
}

async fn read_local_artwork(path: &str) -> Result<(Vec<u8>, String), String> {
    if path.starts_with("http://") || path.starts_with("https://") {
        return Err("Choose an image file from this computer".into());
    }
    let file_path = Path::new(path);
    if !file_path.is_absolute() {
        return Err("Choose an image file using the file picker".into());
    }
    let extension = file_path
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if !matches!(extension.as_str(), "jpg" | "jpeg" | "png") {
        return Err("Choose a JPEG or PNG image".into());
    }
    let file_size = std::fs::metadata(file_path)
        .map_err(|error| format!("the selected artwork is unavailable: {error}"))?
        .len();
    if file_size > MAX_EMBEDDED_ARTWORK_BYTES as u64 {
        return Err("Artwork files must be 16 MB or smaller".into());
    }
    let data = tokio::fs::read(file_path)
        .await
        .map_err(|error| format!("cannot read the selected artwork: {error}"))?;
    decode_artwork(data)
}

fn decode_artwork(data: Vec<u8>) -> Result<(Vec<u8>, String), String> {
    if data.is_empty() {
        return Err("The selected artwork is empty".into());
    }
    if data.len() > MAX_EMBEDDED_ARTWORK_BYTES {
        return Err("Artwork files must be 16 MB or smaller".into());
    }
    let mut reader = image::ImageReader::new(std::io::Cursor::new(&data))
        .with_guessed_format()
        .map_err(|_| "The selected artwork format is not supported".to_string())?;
    let format = reader
        .format()
        .ok_or_else(|| "The selected artwork format is not supported".to_string())?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(8192);
    limits.max_image_height = Some(8192);
    limits.max_alloc = Some(128 * 1024 * 1024);
    reader.limits(limits);
    let decoded = reader
        .decode()
        .map_err(|_| "The image could not be decoded safely".to_string())?;
    match format {
        image::ImageFormat::Jpeg => Ok((data, "image/jpeg".to_string())),
        image::ImageFormat::Png => Ok((data, "image/png".to_string())),
        image::ImageFormat::WebP => {
            // SoundCloud artwork commonly arrives as WebP. Embed a bounded
            // JPEG copy because the audio tag writer only accepts JPEG/PNG.
            // Composite transparency on white rather than turning transparent
            // pixels into black when converting to RGB.
            let rgba = decoded.thumbnail(2048, 2048).to_rgba8();
            let rgb = image::RgbImage::from_fn(rgba.width(), rgba.height(), |x, y| {
                let pixel = rgba.get_pixel(x, y).0;
                let alpha = u32::from(pixel[3]);
                let composite = |channel: u8| {
                    ((u32::from(channel) * alpha + 255 * (255 - alpha) + 127) / 255) as u8
                };
                image::Rgb([composite(pixel[0]), composite(pixel[1]), composite(pixel[2])])
            });
            let mut jpeg = Vec::new();
            image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 90)
                .encode_image(&rgb)
                .map_err(|_| "The SoundCloud artwork could not be converted to JPEG".to_string())?;
            if jpeg.len() > MAX_EMBEDDED_ARTWORK_BYTES {
                return Err("Converted artwork files must be 16 MB or smaller".into());
            }
            Ok((jpeg, "image/jpeg".to_string()))
        }
        _ => Err("Only JPEG, PNG, and WebP artwork can be embedded".into()),
    }
}

fn cleanup_uncommitted_metadata_edit(
    db: &Db,
    track_id: i64,
    file_path: &Path,
    staged: &StagedTagWrite,
) -> Result<(), String> {
    metadata::recover_file_edit(
        file_path,
        &staged.stage_path,
        &staged.backup_path,
        staged.source_stamp,
        staged.stage_stamp,
    )?;
    db.abort_track_metadata_file_edit(track_id)
}

async fn commit_staged_track_edit(
    db: Arc<Db>,
    covers_dir: PathBuf,
    track_id: i64,
    database_path: String,
    file_path: PathBuf,
    staged: StagedTagWrite,
    selected_ids: (Option<i64>, Option<i64>),
    preserve_entity_assignment: bool,
    resolve_entities: bool,
    clear_original_snapshot: bool,
) -> Result<Track, String> {
    if let Err(error) = db.begin_track_metadata_file_edit(
        track_id,
        &database_path,
        &staged.stage_path.to_string_lossy(),
        &staged.backup_path.to_string_lossy(),
        &staged.snapshot,
        staged.source_stamp,
        staged.stage_stamp,
    ) {
        metadata::remove_staging_file(&staged.stage_path);
        return Err(error);
    }

    let install_path = file_path.clone();
    let install_stage = staged.clone();
    let install_result = tauri::async_runtime::spawn_blocking(move || {
        metadata::install_staged_write(&install_path, &install_stage)
    })
    .await
    .map_err(|error| error.to_string())?;
    if let Err(error) = install_result {
        return match cleanup_uncommitted_metadata_edit(&db, track_id, &file_path, &staged) {
            Ok(()) => Err(error),
            Err(recovery_error) => Err(format!(
                "{error}; the edit remains journaled for recovery: {recovery_error}"
            )),
        };
    }

    match metadata::precise_file_stamp(&file_path) {
        Ok(stamp) if stamp == staged.stage_stamp => {}
        Ok(_) => {
            return match cleanup_uncommitted_metadata_edit(&db, track_id, &file_path, &staged) {
                Ok(()) => Err("The audio file changed while the edited tags were being installed; the original was restored".into()),
                Err(recovery_error) => Err(format!("The audio file changed during installation; recovery is pending: {recovery_error}")),
            };
        }
        Err(error) => {
            return match cleanup_uncommitted_metadata_edit(&db, track_id, &file_path, &staged) {
                Ok(()) => Err(error),
                Err(recovery_error) => Err(format!("{error}; recovery is pending: {recovery_error}")),
            };
        }
    }

    let update_path = file_path.clone();
    let update_covers = covers_dir.clone();
    let update = match tauri::async_runtime::spawn_blocking(move || {
        metadata_update_from_file(
            &update_path,
            &update_covers,
            selected_ids,
            preserve_entity_assignment,
            resolve_entities,
            clear_original_snapshot,
        )
    })
    .await
    .map_err(|error| error.to_string())?
    {
        Ok(update) => update,
        Err(error) => {
            return match cleanup_uncommitted_metadata_edit(&db, track_id, &file_path, &staged) {
                Ok(()) => Err(error),
                Err(recovery_error) => Err(format!("{error}; recovery is pending: {recovery_error}")),
            };
        }
    };

    if metadata::precise_file_stamp(&file_path).ok() != Some(staged.stage_stamp) {
        return match cleanup_uncommitted_metadata_edit(&db, track_id, &file_path, &staged) {
            Ok(()) => Err("The audio file changed while its saved tags were being checked; the original was restored".into()),
            Err(recovery_error) => Err(format!("The audio file changed during verification; recovery is pending: {recovery_error}")),
        };
    }

    let updated_track = match db.finish_track_metadata_file_edit(track_id, &update) {
        Ok(track) => track,
        Err(error) => {
            return match cleanup_uncommitted_metadata_edit(&db, track_id, &file_path, &staged) {
                Ok(()) => Err(error),
                Err(recovery_error) => Err(format!("{error}; recovery is pending: {recovery_error}")),
            };
        }
    };

    let installed_stamp = metadata::precise_file_stamp(&file_path).ok();
    let backup_stamp_is_original = !staged.backup_path.exists()
        || metadata::precise_file_stamp(&staged.backup_path).ok() == Some(staged.source_stamp);
    let backup_cleaned = if installed_stamp == Some(staged.stage_stamp) && backup_stamp_is_original {
        match std::fs::remove_file(&staged.backup_path) {
            Ok(()) => true,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => true,
            Err(error) => {
                eprintln!("committed metadata backup {} will be cleaned on next launch: {error}", staged.backup_path.display());
                false
            }
        }
    } else {
        eprintln!(
            "committed metadata backup {} was preserved because the installed file or backup no longer matches its journal stamp",
            staged.backup_path.display()
        );
        false
    };
    if backup_cleaned {
        let _ = db.clear_committed_track_metadata_journal(track_id);
    }
    Ok(updated_track)
}

fn metadata_update_from_file(
    path: &Path,
    covers_dir: &Path,
    selected_ids: (Option<i64>, Option<i64>),
    preserve_entity_assignment: bool,
    resolve_entities: bool,
    clear_original_snapshot: bool,
) -> Result<MetadataDbUpdate, String> {
    let parsed = metadata::read_metadata(path, covers_dir)
        .map_err(|error| format!("cannot read the saved metadata back from disk: {error}"))?;
    let title = parsed
        .title
        .filter(|title| !title.trim().is_empty())
        .or_else(|| path.file_stem().map(|stem| stem.to_string_lossy().into_owned()))
        .unwrap_or_else(|| path.to_string_lossy().into_owned());
    let (file_size, modified_at) = current_file_stamp_seconds(path)?;
    let (_, modified_at_ns) = metadata::precise_file_stamp(path)?;
    let modified_at_ns = i64::try_from(modified_at_ns)
        .map_err(|_| "audio file timestamp is outside the supported range")?;
    Ok(MetadataDbUpdate {
        title,
        artist_id: selected_ids.0,
        album_id: selected_ids.1,
        artist_name: parsed.artist,
        album_title: parsed.album,
        album_artist_name: parsed.album_artist,
        track_number: parsed.track_number,
        disc_number: parsed.disc_number,
        year: parsed.year,
        genre: parsed.genre,
        cover_path: parsed.cover_path,
        file_size,
        modified_at,
        modified_at_ns,
        preserve_entity_assignment,
        resolve_entities,
        clear_original_snapshot,
    })
}

#[tauri::command]
pub fn get_library_folders(state: State<'_, AppState>) -> Result<Vec<LibraryFolder>, String> {
    state.db.list_library_folders()
}

#[tauri::command]
pub fn get_track_metadata_original(
    state: State<'_, AppState>,
    track_id: i64,
) -> Result<Option<TrackMetadataOriginal>, String> {
    state.db.get_track_metadata_original(track_id)
}

#[tauri::command]
pub fn get_track_metadata_editor_state(
    state: State<'_, AppState>,
    track_id: i64,
) -> Result<TrackMetadataEditorState, String> {
    let target = state.db.metadata_edit_target(track_id, None, None)?;
    let (file_path, _) = checked_local_track_path(&target)?;
    let live_stamp = metadata::precise_file_stamp(&file_path)?;
    if !precise_stamp_matches(
        live_stamp,
        target.track.file_size,
        target.file_mtime_ns,
    ) {
        return Err("The audio file changed outside Tempo. Rescan the library before editing it".into());
    }
    Ok(TrackMetadataEditorState {
        file_size: target.track.file_size,
        modified_at_ns: target.file_mtime_ns.to_string(),
        original: state.db.get_track_metadata_original(track_id)?,
    })
}

#[tauri::command]
pub async fn replace_local_track_audio(
    state: State<'_, AppState>,
    track_id: i64,
    source_path: String,
) -> Result<Track, String> {
    let db = state.db.clone();
    let covers = state.covers_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        import_replacement(&db, &covers, track_id, Path::new(&source_path))
    }).await.map_err(|e| e.to_string())?
}

fn import_replacement(db: &Db, covers: &Path, track_id: i64, source: &Path) -> Result<Track, String> {
    let target = db.metadata_edit_target(track_id, None, None)?;
    let (old, _) = checked_local_track_path(&target)?;
    let original = Path::new(&target.track.path);
    let parent = original.parent().ok_or("Track folder is unavailable")?;
    let selected = source.canonicalize().map_err(|e| format!("Could not open selected audio: {e}"))?;
    if selected == old {
        return Err("Choose a different audio file".into());
    }
    if !selected.is_file() || !scanner::has_audio_extension(&selected) {
        return Err("Choose a supported audio file".into());
    }
    let ext = selected.extension().and_then(|v| v.to_str()).ok_or("Invalid audio extension")?;
    let mut input = std::fs::File::open(&selected).map_err(|e| format!("Could not open selected audio: {e}"))?;
    // Use a short name independent of the previous copy, even on repeated replacements.
    let mut suffix = 0u32;
    let (destination, mut output) = loop {
        let candidate = parent.join(format!("tempo-replacement-{track_id}-{suffix}.{ext}"));
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&candidate) {
            Ok(file) => break (candidate, file),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => suffix += 1,
            Err(error) => return Err(format!("Could not create replacement audio: {error}")),
        }
    };
    let imported = (|| {
        std::io::copy(&mut input, &mut output).map_err(|e| format!("Could not copy replacement audio: {e}"))?;
        output.sync_all().map_err(|e| format!("Could not save replacement audio: {e}"))?;
        drop(output);
        let parsed = metadata::read_metadata(&destination, covers)
            .map_err(|e| format!("Could not read replacement audio: {e}"))?;
        let duration = parsed.duration_sec.filter(|d| d.is_finite() && *d > 0.0)
            .ok_or("The selected file has no readable duration")?;
        let stamp = metadata::precise_file_stamp(&destination)?;
        db.replace_local_track_audio(
            track_id, &target.track.path, &destination.to_string_lossy(),
            i64::try_from(stamp.0).map_err(|_| "Replacement file is too large")?,
            i64::try_from(stamp.1).map_err(|_| "Replacement timestamp is out of range")?,
            Some(duration),
        )
    })();
    if let Err(error) = imported {
        let _ = std::fs::remove_file(&destination);
        return Err(error);
    }
    crate::library_identity::notify_after_relink();
    db.get_tracks_by_ids(&[track_id])?.into_iter().next()
        .ok_or_else(|| "Replaced track could not be reloaded".into())
}

#[tauri::command]
pub fn get_library_cover(
    state: State<'_, AppState>,
    kind: LibraryElementKind,
    id: i64,
) -> Result<Option<String>, String> {
    state.db.library_cover_path(kind, id)
}

#[tauri::command]
pub async fn update_local_track_metadata(
    state: State<'_, AppState>,
    request: TrackMetadataEditRequest,
) -> Result<Track, String> {
    let track_id = request.track_id;
    let new_artist_name = request
        .new_artist_name
        .map(|name| name.trim().to_string())
        .filter(|name| !name.is_empty());
    let new_album_title = request
        .new_album_title
        .map(|title| title.trim().to_string())
        .filter(|title| !title.is_empty());
    if new_artist_name
        .as_ref()
        .is_some_and(|name| name.chars().count() > 240)
    {
        return Err("Artist name is too long".into());
    }
    if new_album_title
        .as_ref()
        .is_some_and(|title| title.chars().count() > 240)
    {
        return Err("Album title is too long".into());
    }
    let artist_id = if new_artist_name.is_some() {
        None
    } else {
        request.artist_id
    };
    let album_id = if new_album_title.is_some() {
        None
    } else {
        request.album_id
    };
    let target = state.db.metadata_edit_target(track_id, artist_id, album_id)?;
    let expected_mtime_ns = request
        .expected_file_mtime_ns
        .parse::<i64>()
        .map_err(|_| "The editor file stamp is invalid".to_string())?;
    if target.track.file_size != request.expected_file_size
        || target.file_mtime_ns != expected_mtime_ns
    {
        return Err("This track changed after the editor opened. Reopen it before saving".into());
    }
    let (file_path, _library_root) = checked_local_track_path(&target)?;
    let live_stamp = metadata::precise_file_stamp(&file_path)?;
    if !precise_stamp_matches(live_stamp, request.expected_file_size, expected_mtime_ns) {
        return Err("The audio file changed outside Tempo. Rescan the library and reopen the editor".into());
    }

    let artwork = match request.artwork {
        TrackArtworkEdit::Keep => ArtworkChange::Keep,
        TrackArtworkEdit::Remove => ArtworkChange::Remove,
        TrackArtworkEdit::FromLocalPath { path } => {
            let (data, mime_type) = read_local_artwork(&path).await?;
            ArtworkChange::Replace { data, mime_type }
        }
        TrackArtworkEdit::CopyFromLibrary { kind, id } => {
            let cover_path = state
                .db
                .library_cover_path(kind, id)?
                .ok_or_else(|| "The selected library item has no artwork".to_string())?;
            let (data, mime_type) = read_selected_artwork(&cover_path).await?;
            ArtworkChange::Replace { data, mime_type }
        }
    };
    let fields = EditableMetadata {
        title: request.title,
        artist: new_artist_name.clone().or(target.artist_name.clone()),
        album: new_album_title.clone().or(target.album_title.clone()),
        album_artist: if new_album_title.is_some() {
            new_artist_name.clone().or(target.artist_name.clone())
        } else {
            target.album_artist_name.clone()
        },
        track_number: request.track_number,
        disc_number: request.disc_number,
        year: request.year,
        genre: request.genre,
    };
    let stage_path = file_path.clone();
    let stage_covers = state.covers_dir.clone();
    let stage_track_id = track_id;
    let original_artist_id = target.track.artist_id;
    let original_album_id = target.track.album_id;
    let staged = tauri::async_runtime::spawn_blocking(move || {
        metadata::stage_metadata_edit(
            &stage_path,
            stage_track_id,
            &fields,
            &artwork,
            &stage_covers,
            original_artist_id,
            original_album_id,
        )
    })
    .await
    .map_err(|error| error.to_string())??;

    if !precise_stamp_matches(
        staged.source_stamp,
        request.expected_file_size,
        expected_mtime_ns,
    ) {
        metadata::remove_staging_file(&staged.stage_path);
        return Err("The audio file changed while its tags were being prepared. Reopen the editor and try again".into());
    }

    commit_staged_track_edit(
        state.db.clone(),
        state.covers_dir.clone(),
        track_id,
        target.path,
        file_path,
        staged,
        (artist_id, album_id),
        true,
        new_artist_name.is_some() || new_album_title.is_some(),
        false,
    )
    .await
}

#[tauri::command]
pub async fn restore_track_metadata(
    state: State<'_, AppState>,
    track_id: i64,
) -> Result<Track, String> {
    let target = state.db.metadata_edit_target(track_id, None, None)?;
    let original = state
        .db
        .load_original_track_metadata_snapshot(track_id)?
        .ok_or_else(|| "This track has no saved original metadata".to_string())?;
    let (file_path, _library_root) = checked_local_track_path(&target)?;
    let expected_stamp = (target.track.file_size as u64, target.file_mtime_ns as u128);
    if metadata::precise_file_stamp(&file_path)? != expected_stamp {
        return Err("The audio file changed outside Tempo. Rescan the library before restoring its original tags".into());
    }
    let stage_path = file_path.clone();
    let stage_snapshot = original.clone();
    let staged = tauri::async_runtime::spawn_blocking(move || {
        metadata::stage_original_restore(&stage_path, track_id, &stage_snapshot)
    })
    .await
    .map_err(|error| error.to_string())??;
    if !precise_stamp_matches(
        staged.source_stamp,
        target.track.file_size,
        target.file_mtime_ns,
    ) {
        metadata::remove_staging_file(&staged.stage_path);
        return Err("The audio file changed while its original tags were being prepared. Rescan and retry".into());
    }
    let selected_ids = (original.fields.artist_id, original.fields.album_id);
    commit_staged_track_edit(
        state.db.clone(),
        state.covers_dir.clone(),
        track_id,
        target.path,
        file_path,
        staged,
        selected_ids,
        false,
        true,
        true,
    )
    .await
}

#[tauri::command]
pub fn add_library_folder(state: State<'_, AppState>, path: String) -> Result<LibraryFolder, String> {
    let canonical = std::fs::canonicalize(&path).map_err(|e| format!("invalid folder: {e}"))?;
    let clean = clean_unc(&canonical);
    state.db.add_library_folder(&clean)
}

#[tauri::command]
pub fn remove_library_folder(state: State<'_, AppState>, folder_id: i64) -> Result<(), String> {
    state.db.remove_library_folder(folder_id)?;
    state.db.with_conn(|conn| {
        conn.execute(
            "DELETE FROM albums WHERE id NOT IN (SELECT DISTINCT album_id FROM tracks WHERE album_id IS NOT NULL)",
            [],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM artists WHERE id NOT IN (SELECT DISTINCT artist_id FROM tracks WHERE artist_id IS NOT NULL)",
            [],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    })
}

#[tauri::command]
pub async fn rescan_folder(
    app: AppHandle,
    state: State<'_, AppState>,
    folder_id: i64,
    force: Option<bool>,
) -> Result<ScanSummary, String> {
    let root = get_folder_path(&state, folder_id)?;
    let db = state.db.clone();
    let covers = state.covers_dir.clone();
    let force = force.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        scan_folder_blocking(&db, &covers, &app, folder_id, &root, force)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn rescan_library(
    app: AppHandle,
    state: State<'_, AppState>,
    force: Option<bool>,
) -> Result<ScanSummary, String> {
    let db = state.db.clone();
    let covers = state.covers_dir.clone();
    let force = force.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || scan_folders_sequential(&db, &covers, &app, force))
        .await
        .map_err(|e| e.to_string())?
}

pub fn startup_rescan(app: AppHandle) {
    let state = app.state::<AppState>();
    if let Err(error) = recover_pending_metadata_edits(&state.db) {
        eprintln!("Tempo skipped startup library scan because a metadata edit needs recovery: {error}");
        return;
    }
    let _ = scan_folders_sequential(&state.db, &state.covers_dir, &app, false);
}

/// Count directory entries without opening audio files. Each root has its own
/// baseline so an unplugged drive cannot stall imports from the other folders.
pub fn start_periodic_rescan(app: AppHandle) {
    std::thread::spawn(move || {
        let state = app.state::<AppState>();
        let mut previous = HashMap::<i64, usize>::new();
        loop {
            std::thread::sleep(std::time::Duration::from_secs(300));
            let Ok(folders) = state.db.list_library_folders() else { continue };
            previous.retain(|id, _| folders.iter().any(|folder| folder.id == *id));
            for folder in folders.into_iter().filter(|folder| folder.enabled) {
                let Some(count) = audio_file_count(Path::new(&folder.path)) else { continue };
                let expected = previous.get(&folder.id).copied()
                    .or_else(|| folder.track_count.and_then(|n| usize::try_from(n).ok()));
                if expected == Some(count) {
                    previous.insert(folder.id, count);
                    continue;
                }
                if scan_folder_blocking(&state.db, &state.covers_dir, &app, folder.id, &folder.path, false).is_ok() {
                    previous.insert(folder.id, count);
                }
            }
        }
    });
}

fn audio_file_count(root: &Path) -> Option<usize> {
    if !root.is_dir() { return None; }
    let mut count = 0;
    for entry in walkdir::WalkDir::new(root).follow_links(false) {
        let entry = entry.ok()?;
        if entry.file_type().is_file() && scanner::has_audio_extension(entry.path()) {
            count += 1;
        }
    }
    Some(count)
}

fn recover_pending_metadata_edits(db: &Db) -> Result<(), String> {
    for edit in db.pending_track_metadata_file_edits()? {
        let path = PathBuf::from(&edit.path);
        let stage_path = PathBuf::from(&edit.stage_path);
        let backup_path = PathBuf::from(&edit.backup_path);
        if edit.committed {
            if !path.exists() {
                return Err(format!(
                    "the committed track {} is missing; its backup was preserved at {}",
                    edit.path, edit.backup_path
                ));
            }
            if metadata::precise_file_stamp(&path)? != edit.stage_stamp {
                return Err(format!(
                    "the committed track {} changed after its metadata edit; its recovery backup was preserved at {}",
                    edit.path, edit.backup_path
                ));
            }
            if stage_path.exists() {
                if metadata::precise_file_stamp(&stage_path)? != edit.stage_stamp {
                    return Err(format!(
                        "the committed staging file changed unexpectedly and was left at {}",
                        stage_path.display()
                    ));
                }
                std::fs::remove_file(&stage_path).map_err(|error| {
                    format!("cannot clean the committed staging file {}: {error}", stage_path.display())
                })?;
            }
            if backup_path.exists() {
                if metadata::precise_file_stamp(&backup_path)? != edit.source_stamp {
                    return Err(format!(
                        "the committed recovery backup changed unexpectedly and was left at {}",
                        backup_path.display()
                    ));
                }
                std::fs::remove_file(&backup_path).map_err(|error| {
                    format!("cannot clean the committed recovery backup {}: {error}", backup_path.display())
                })?;
            }
            db.clear_committed_track_metadata_journal(edit.track_id)?;
        } else {
            metadata::recover_file_edit(
                &path,
                &stage_path,
                &backup_path,
                edit.source_stamp,
                edit.stage_stamp,
            )?;
            db.abort_track_metadata_file_edit(edit.track_id)?;
        }
    }
    Ok(())
}

#[tauri::command]
pub fn list_tracks(
    state: State<'_, AppState>,
    query: String,
    limit: i64,
    offset: i64,
    sort: Option<String>,
) -> Result<Vec<Track>, String> {
    state
        .db
        .list_tracks_sorted(&query, sort.as_deref().unwrap_or("added"), limit, offset)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryOverview {
    #[serde(flatten)]
    totals: crate::database::LibraryTotals,
    soundcloud_bytes: i64,
    limit_bytes: i64,
    covers: Vec<Track>,
}

#[tauri::command]
pub async fn library_overview(state: State<'_, AppState>, seed: Option<u32>) -> Result<LibraryOverview, String> {
    let db = state.db.clone();
    let sc_dir = state.sc_cache_dir.clone();
    let yt_dir = state.yt_cache_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (mut totals, covers) = db.library_overview(seed)?;
        // Prefetched audio can exist before a track has a library row.
        // The two totals overlap, so never add the whole cache twice.
        totals.youtube_bytes = totals.youtube_bytes.max(directory_audio_bytes(&yt_dir));
        let cache = crate::soundcloud_store::cache_info(&db, &sc_dir);
        Ok(LibraryOverview {
            totals,
            soundcloud_bytes: cache.total_bytes,
            limit_bytes: cache.limit_bytes,
            covers,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

fn directory_audio_bytes(path: &Path) -> i64 {
    let Ok(entries) = std::fs::read_dir(path) else { return 0 };
    entries.flatten()
        .filter(|entry| crate::soundcloud_store::is_cached_audio_file(&entry.path()))
        .filter_map(|entry| entry.metadata().ok())
        .filter(|metadata| metadata.is_file())
        .map(|metadata| metadata.len() as i64)
        .sum()
}

#[tauri::command]
pub async fn library_tracks(
    state: State<'_, AppState>,
    query: String,
    limit: i64,
    offset: i64,
    sort: String,
    source: String,
    view: String,
) -> Result<Vec<Track>, String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        db.library_tracks(
            &query,
            limit.clamp(1, 500),
            offset.max(0),
            &sort,
            &source,
            &view,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn library_artist_plays(
    state: State<'_, AppState>,
) -> Result<Vec<(i64, i64)>, String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || db.library_artist_plays())
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn count_tracks(state: State<'_, AppState>) -> Result<i64, String> {
    state.db.count_tracks()
}

#[tauri::command]
pub fn search_all(state: State<'_, AppState>, query: String) -> Result<SearchResults, String> {
    state.db.search_all(&query)
}

#[tauri::command]
pub fn list_albums(state: State<'_, AppState>, query: String) -> Result<Vec<Album>, String> {
    state.db.list_albums(&query)
}

#[tauri::command]
pub fn get_album(state: State<'_, AppState>, album_id: i64) -> Result<AlbumDetail, String> {
    state
        .db
        .get_album_detail(album_id)?
        .ok_or_else(|| "album not found".to_string())
}

#[tauri::command]
pub fn list_artists(state: State<'_, AppState>, query: String) -> Result<Vec<Artist>, String> {
    state.db.list_artists(&query)
}

#[tauri::command]
pub fn get_artist(state: State<'_, AppState>, artist_id: i64) -> Result<ArtistDetail, String> {
    state
        .db
        .get_artist_detail(artist_id)?
        .ok_or_else(|| "artist not found".to_string())
}

#[tauri::command]
pub fn create_playlist(
    state: State<'_, AppState>,
    name: String,
    cover_path: Option<String>,
) -> Result<Playlist, String> {
    state.db.create_playlist_with_cover(&name, cover_path.as_deref())
}

#[tauri::command]
pub fn rename_playlist(state: State<'_, AppState>, playlist_id: i64, name: String) -> Result<(), String> {
    state.db.rename_playlist(playlist_id, &name)
}

#[tauri::command]
pub fn delete_playlist(state: State<'_, AppState>, playlist_id: i64) -> Result<(), String> {
    state.db.delete_playlist(playlist_id)
}

#[tauri::command]
pub fn list_playlists(state: State<'_, AppState>) -> Result<Vec<Playlist>, String> {
    state.db.list_playlists()
}

#[tauri::command]
pub fn list_playlist_cover_previews(state: State<'_, AppState>) -> Result<std::collections::HashMap<i64, Vec<String>>, String> {
    state.db.list_playlist_cover_previews()
}

#[tauri::command]
pub fn list_playlist_play_stats(state: State<'_, AppState>) -> Result<Vec<crate::models::PlaylistPlayStat>, String> {
    state.db.list_playlist_play_stats()
}

#[tauri::command]
pub fn record_playlist_start(state: State<'_, AppState>, playlist_id: i64) -> Result<(), String> {
    state.db.record_playlist_start(playlist_id)
}

#[tauri::command]
pub fn get_playlist(state: State<'_, AppState>, playlist_id: i64) -> Result<Vec<PlaylistTrack>, String> {
    state.db.get_playlist_tracks(playlist_id)
}

#[tauri::command]
pub fn playlist_add_track(state: State<'_, AppState>, playlist_id: i64, track_id: i64) -> Result<(), String> {
    state.db.playlist_add_track_manual(playlist_id, track_id)
}

#[tauri::command]
pub fn playlist_remove_track(state: State<'_, AppState>, playlist_id: i64, track_id: i64) -> Result<(), String> {
    state.db.playlist_remove_track(playlist_id, track_id)
}

#[tauri::command]
pub fn playlist_move_track(
    state: State<'_, AppState>,
    playlist_id: i64,
    from_pos: i64,
    to_pos: i64,
) -> Result<(), String> {
    state.db.playlist_move_track(playlist_id, from_pos, to_pos)
}

#[tauri::command]
pub fn bump_play_count(state: State<'_, AppState>, track_id: i64) -> Result<(), String> {
    state.db.bump_play_count(track_id)
}

#[tauri::command]
pub fn record_history(
    state: State<'_, AppState>,
    track_id: i64,
    listened_sec: Option<f64>,
    completed: bool,
    skipped: bool,
) -> Result<(), String> {
    state.db.record_history(track_id, listened_sec, completed, skipped)
}

fn import_file_into(dir: &Path, src: &str) -> Result<String, String> {
    let src_path = Path::new(src);
    let file_name = src_path
        .file_name()
        .ok_or_else(|| "invalid file name".to_string())?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let dest = dir.join(file_name);
    std::fs::copy(src_path, &dest).map_err(|e| e.to_string())?;
    Ok(dest.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn import_font(state: State<'_, AppState>, path: String) -> Result<String, String> {
    import_file_into(&state.fonts_dir, &path)
}

#[tauri::command]
pub fn import_background(state: State<'_, AppState>, path: String) -> Result<String, String> {
    import_file_into(&state.backgrounds_dir, &path)
}

#[tauri::command]
pub fn import_avatar(state: State<'_, AppState>, path: String) -> Result<String, String> {
    import_file_into(&state.avatars_dir, &path)
}

#[tauri::command]
pub fn import_artist_image(
    state: State<'_, AppState>,
    artist_id: i64,
    path: String,
) -> Result<(), String> {
    let src = PathBuf::from(&path);
    let file_name = src
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .ok_or_else(|| "invalid file name".to_string())?;
    let dir = state.avatars_dir.join("artists");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let dest = dir.join(format!("{}-{}", artist_id, file_name));
    std::fs::copy(&src, &dest).map_err(|e| e.to_string())?;
    state.db.set_artist_image(artist_id, Some(&dest.to_string_lossy()))
}

#[tauri::command]
pub fn set_playlist_pinned(state: State<'_, AppState>, playlist_id: i64, pinned: bool) -> Result<(), String> {
    state.db.set_playlist_pinned(playlist_id, pinned)
}

#[tauri::command]
pub fn move_pinned_playlist(state: State<'_, AppState>, playlist_id: i64, new_order: i64) -> Result<(), String> {
    state.db.move_pinned_playlist(playlist_id, new_order)
}

/// The sidebar's shared favorites order. Kinds the sidebar cannot resolve are its
/// problem, not ours - see `Db::list_favorites_order`.
#[tauri::command]
pub fn list_favorites_order(state: State<'_, AppState>) -> Result<Vec<FavoriteOrderEntry>, String> {
    state.db.list_favorites_order()
}

/// Takes the whole sequence the sidebar drew, not a single move.
#[tauri::command]
pub fn set_favorites_order(
    state: State<'_, AppState>,
    items: Vec<FavoriteOrderEntry>,
) -> Result<(), String> {
    state.db.set_favorites_order(&items)
}

#[tauri::command]
pub fn get_app_setting(state: State<'_, AppState>, key: String) -> Result<Option<String>, String> {
    state.db.get_app_setting(&key)
}

#[tauri::command]
pub fn set_app_setting(state: State<'_, AppState>, key: String, value: String) -> Result<(), String> {
    state.db.set_app_setting(&key, &value)
}

#[tauri::command]
pub fn get_track_lyrics(state: State<'_, AppState>, track_id: i64) -> Result<Option<String>, String> {
    state.db.get_track_lyrics(track_id)
}

#[tauri::command]
pub fn get_analytics(state: State<'_, AppState>, since_secs: Option<i64>) -> Result<AnalyticsData, String> {
    state.db.get_analytics(since_secs, 10, 20)
}

#[tauri::command]
pub fn get_history(state: State<'_, AppState>, limit: i64, offset: i64) -> Result<Vec<HistoryEntryDto>, String> {
    state.db.get_history_page(None, limit, offset)
}

#[tauri::command]
pub async fn get_listening_period(
    state: State<'_, AppState>,
    boundaries: Vec<i64>,
    reference_before: Option<i64>,
    scope: Option<crate::models::ListeningScope>,
) -> Result<ListeningPeriodStats, String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || match scope {
        Some(scope) => db.get_scoped_listening_period(&boundaries, reference_before, Some(scope)),
        None => db.get_listening_period(&boundaries, reference_before),
    })
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn get_year_recap(
    state: State<'_, AppState>,
    boundaries: Vec<i64>,
) -> Result<crate::models::YearRecapStats, String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || db.get_year_recap(&boundaries))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn clear_history(state: State<'_, AppState>) -> Result<u32, String> {
    state.db.clear_history()
}

fn covers_cache_info(dir: &Path) -> CoversCacheInfo {
    let mut total_bytes = 0i64;
    let mut file_count = 0i64;
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            if let Ok(meta) = entry.metadata() {
                if meta.is_file() {
                    total_bytes += meta.len() as i64;
                    file_count += 1;
                }
            }
        }
    }
    CoversCacheInfo {
        path: dir.to_string_lossy().into_owned(),
        total_bytes,
        file_count,
    }
}

#[tauri::command]
pub async fn get_covers_cache_info(state: State<'_, AppState>) -> Result<CoversCacheInfo, String> {
    let dir = state.covers_dir.clone();
    tauri::async_runtime::spawn_blocking(move || covers_cache_info(&dir))
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn clear_covers_cache(state: State<'_, AppState>) -> Result<(), String> {
    let dir = &state.covers_dir;
    if dir.exists() {
        let entries = std::fs::read_dir(dir).map_err(|e| e.to_string())?;
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_file() {
                std::fs::remove_file(&path).map_err(|e| e.to_string())?;
            }
        }
    }
    crate::artwork_thumbnail::reset_cache_usage(dir);
    state.db.reset_cover_refs()?;
    Ok(())
}

#[tauri::command]
pub fn set_taskbar_progress(
    app: AppHandle,
    position: f64,
    duration: f64,
    playing: Option<bool>,
) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "main window not found".to_string())?;
    let progress_state = if duration > 0.0 {
        let frac = (position / duration).clamp(0.0, 1.0);
        let status = if playing.unwrap_or(false) {
            tauri::window::ProgressBarStatus::Normal
        } else {
            tauri::window::ProgressBarStatus::Paused
        };
        tauri::window::ProgressBarState {
            status: Some(status),
            progress: Some((frac * 100.0) as u64),
        }
    } else {
        tauri::window::ProgressBarState {
            status: Some(tauri::window::ProgressBarStatus::None),
            progress: None,
        }
    };
    window.set_progress_bar(progress_state).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn sc_popular_tracks(query: String) -> Result<Vec<crate::soundcloud::ScTrack>, String> {
    crate::soundcloud::popular_tracks(&query).await
}

#[tauri::command]
pub async fn sc_search_tracks(query: String, limit: u32, offset: u32) -> Result<Vec<crate::soundcloud::ScTrack>, String> {
    crate::soundcloud::search_tracks(&query, limit, offset).await
}

#[tauri::command]
pub async fn sc_search_playlists(
    query: String,
    limit: u32,
    offset: u32,
) -> Result<Vec<crate::soundcloud::ScPlaylist>, String> {
    crate::soundcloud::search_playlists(&query, limit, offset).await
}

#[tauri::command]
pub async fn sc_search_artists(
    query: String,
    limit: u32,
    offset: u32,
) -> Result<Vec<crate::soundcloud::ScArtist>, String> {
    crate::soundcloud::search_artists(&query, limit, offset).await
}

#[tauri::command]
pub async fn sc_related_tracks(
    seed_ids: Vec<String>,
    limit: u32,
) -> Result<Vec<crate::soundcloud::ScTrack>, String> {
    crate::soundcloud::related_tracks(&seed_ids, limit).await
}

// These endpoints read straight from SoundCloud and write nothing to the
// library: they are what lets a playlist or artist be looked at before deciding
// whether to keep it.

#[tauri::command]
pub async fn sc_get_playlist(id: String) -> Result<crate::soundcloud::ScPlaylistDetail, String> {
    crate::soundcloud::get_playlist(&id).await
}

#[tauri::command]
pub async fn sc_get_artist(id: String) -> Result<crate::soundcloud::ScArtist, String> {
    crate::soundcloud::get_user(&id).await
}

#[tauri::command]
pub async fn sc_artist_tracks(
    id: String,
    limit: u32,
    offset: u32,
) -> Result<Vec<crate::soundcloud::ScTrack>, String> {
    crate::soundcloud::user_tracks(&id, limit, offset).await
}

#[tauri::command]
pub async fn sc_artist_playlists(
    id: String,
    limit: u32,
    offset: u32,
) -> Result<Vec<crate::soundcloud::ScPlaylist>, String> {
    crate::soundcloud::user_playlists(&id, limit, offset).await
}

#[tauri::command]
pub async fn sc_stream_url(track_id: String) -> Result<String, String> {
    crate::soundcloud::get_stream_url(&track_id).await
}

#[tauri::command]
pub async fn sc_waveform(
    app: AppHandle,
    track_id: String,
    cache_disk: bool,
) -> Result<Vec<f32>, String> {
    let cache_dir = if cache_disk { app.path().app_cache_dir().ok() } else { None };
    crate::soundcloud::get_waveform(&track_id, cache_disk, cache_dir.as_deref()).await
}

#[tauri::command]
pub async fn fetch_online_lyrics(
    app: AppHandle,
    artist: String,
    title: String,
    album: Option<String>,
    duration_sec: Option<f64>,
) -> Result<Option<crate::lyrics::OnlineLyrics>, String> {
    let token_cache_file = app
        .path()
        .app_local_data_dir()
        .ok()
        .map(|path| path.join("musixmatch-user-token.json"));
    crate::lyrics::fetch_online_lyrics(
        &artist,
        &title,
        album.as_deref(),
        duration_sec,
        token_cache_file,
    )
    .await
}

#[tauri::command]
pub async fn fetch_online_lyrics_all(
    app: AppHandle,
    artist: String,
    title: String,
    album: Option<String>,
    duration_sec: Option<f64>,
) -> Result<Vec<crate::lyrics::OnlineLyricsCandidate>, String> {
    let token_cache_file = app
        .path()
        .app_local_data_dir()
        .ok()
        .map(|path| path.join("musixmatch-user-token.json"));
    crate::lyrics::fetch_online_lyrics_all(
        &artist,
        &title,
        album.as_deref(),
        duration_sec,
        token_cache_file,
    )
    .await
}

#[tauri::command]
pub async fn sc_get_playback(
    app: AppHandle,
    state: State<'_, AppState>,
    track_id: String,
    permalink_url: Option<String>,
    configured: String,
    force_ytdlp: bool,
    wait_for_cache: bool,
    temporary_flow: Option<bool>,
) -> Result<crate::soundcloud_store::ScPlayback, String> {
    let root = crate::soundcloud_store::cache_dir(&state.db, &state.sc_cache_dir);
    crate::soundcloud_store::get_playback(
        state.db.clone(),
        root,
        state.covers_dir.clone(),
        &track_id,
        permalink_url.as_deref(),
        &configured,
        &state.bin_dir,
        force_ytdlp,
        Some(app),
        wait_for_cache,
        temporary_flow.unwrap_or(false),
    )
    .await
}

#[tauri::command]
pub async fn sc_session_status(app: AppHandle) -> Result<crate::soundcloud_session::SessionStatus, String> {
    crate::soundcloud_session::status(app).await
}

#[tauri::command]
pub async fn sc_session_login(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || crate::soundcloud_session::open_login(&app))
        .await.map_err(|_| "SoundCloud sign-in window could not start".to_string())?
}

#[tauri::command]
pub async fn sc_session_logout(app: AppHandle) -> Result<(), String> {
    crate::soundcloud_session::logout(app).await
}

#[tauri::command]
pub fn sc_capture_settings(state: State<'_, AppState>) -> crate::soundcloud_capture_policy::CaptureSettings {
    crate::soundcloud_capture_policy::settings(&state.db)
}

#[tauri::command]
pub fn sc_set_capture_settings(
    state: State<'_, AppState>, settings: crate::soundcloud_capture_policy::CaptureSettings,
) -> Result<crate::soundcloud_capture_policy::CaptureSettings, String> {
    crate::soundcloud_capture_policy::set_settings(&state.db, settings)
}

/// Returns which requested SoundCloud IDs already exist in the local cache.
/// This check is cache-only and never contacts SoundCloud or starts a download.
#[tauri::command]
pub fn sc_get_cached_track_ids(
    state: State<'_, AppState>,
    track_ids: Vec<String>,
) -> Result<Vec<String>, String> {
    let mut cached = Vec::new();
    for track_id in track_ids.into_iter().take(256) {
        if track_id.is_empty() || !track_id.bytes().all(|byte| byte.is_ascii_digit()) {
            continue;
        }
        if crate::soundcloud_store::existing_cached_file(&state.db, &state.sc_cache_dir, &track_id)?.is_some() {
            cached.push(track_id);
        }
    }
    Ok(cached)
}

/// Warms the cache for a track that is about to play.
///
/// With cache-before-play on, the next track in the queue is fetched while the
/// current one plays, so the wait only ever happens once rather than on every
/// track. Does nothing when the file is already on disk.
#[tauri::command]
pub async fn sc_precache(
    app: AppHandle,
    state: State<'_, AppState>,
    track: crate::soundcloud::ScTrack,
    ytdlp_path: Option<String>,
    temporary_flow: Option<bool>,
) -> Result<(), String> {
    let mut options = sc_cache_options(&state, ytdlp_path);
    options.temporary_flow = temporary_flow.unwrap_or(false);
    if !options.temporary_flow {
        // Explicit cache requests can reuse an already downloaded Flow file.
        crate::soundcloud_store::flow_cache::keep(&state.db, std::slice::from_ref(&track.id))?;
    }
    let root = crate::soundcloud_store::cache_dir(&state.db, &state.sc_cache_dir);
    crate::soundcloud_store::precache_track(
        state.db.clone(),
        root,
        state.covers_dir.clone(),
        &track,
        options,
        Some(app.clone()),
    )
    .await?;
    let Some(cached_path) = crate::soundcloud_store::existing_cached_file(
        &state.db,
        &state.sc_cache_dir,
        &track.id,
    )? else {
        return Ok(());
    };
    let (_, avatar) = file_sc_track_for_library(&state, &track, None, None)?;
    let size = std::fs::metadata(&cached_path).map_err(|error| error.to_string())?.len() as i64;
    state.db.mark_sc_cached(&track.id, size)?;
    let _ = state.db.enrich_sc_track_from_tags(&track.id, &cached_path, &state.covers_dir);
    if let Some((artist_id, url)) = avatar {
        let db = state.db.clone();
        let directory = state.avatars_dir.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(error) = save_sc_avatar_if_missing(&db, &directory, artist_id, &url).await {
                eprintln!("SoundCloud artist avatar could not be saved: {error}");
            }
        });
    }
    let _ = app.emit(crate::soundcloud_store::LIBRARY_CHANGED_EVENT, track.id);
    Ok(())
}

#[tauri::command]
pub async fn sc_sweep_flow_cache(
    state: State<'_, AppState>,
    enabled: bool,
    current_id: Option<String>,
    previous_id: Option<String>,
) -> Result<usize, String> {
    let db = state.db.clone();
    let root = state.sc_cache_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::soundcloud_store::flow_cache::sweep(
            &db, &root, enabled, current_id.as_deref(), previous_id.as_deref(),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn add_sc_track_to_playlist(
    app: AppHandle,
    state: State<'_, AppState>,
    playlist_id: i64,
    track: crate::soundcloud::ScTrack,
    ytdlp_path: Option<String>,
) -> Result<i64, String> {
    let track_id = import_sc_track_for_library(&state, &track, None, None).await?;
    state.db.playlist_add_track_manual(playlist_id, track_id)?;
    let db = state.db.clone();
    let root = crate::soundcloud_store::cache_dir(&state.db, &state.sc_cache_dir);
    let covers = state.covers_dir.clone();
    let options = sc_cache_options(&state, ytdlp_path);
    tauri::async_runtime::spawn(async move {
        if let Err(error) = crate::soundcloud_store::precache_track(db, root, covers, &track, options, Some(app)).await {
            eprintln!("SoundCloud playlist track cache failed: {error}");
        }
    });
    Ok(track_id)
}

/// Turns a SoundCloud playlist into a local one: every track is filed under its
/// uploader, and nothing is downloaded until the cache job starts.
///
/// With `playlist_id` it appends to that playlist instead of creating one,
/// which is what the "the name already exists" choice resolves to. Downloading
/// stays the cache job's business, so an import that is never cached is still
/// a perfectly valid playlist.
#[tauri::command]
pub async fn sc_import_playlist(
    state: State<'_, AppState>,
    name: String,
    tracks: Vec<crate::soundcloud::ScTrack>,
    playlist_id: Option<i64>,
    manual_intent: Option<bool>,
) -> Result<i64, String> {
    let target = match playlist_id {
        Some(id) => id,
        // Unpinned: an imported playlist is not one the user just made, and
        // pinning it would put it in favorites without being asked. Favoriting
        // pins it afterwards, deliberately.
        None => state.db.create_playlist_pinned(&name, false)?.id,
    };
    let mut avatars = HashMap::<i64, String>::new();
    for track in tracks {
        let (track_id, avatar) = file_sc_track_for_library(&state, &track, None, None)?;
        if let Some((artist_id, url)) = avatar {
            avatars.entry(artist_id).or_insert(url);
        }
        if manual_intent.unwrap_or(false) { state.db.playlist_add_track_manual(target, track_id)?; }
        else { state.db.playlist_add_track(target, track_id)?; }
    }
    save_sc_avatars_bounded(&state, avatars).await;
    Ok(target)
}

/// Explicitly saves a SoundCloud track to the library before its cache job
/// starts. Stream-only playback continues to use `sc_upsert_track` instead.
#[tauri::command]
pub async fn sc_import_track(
    state: State<'_, AppState>,
    track: crate::soundcloud::ScTrack,
) -> Result<i64, String> {
    import_sc_track_for_library(&state, &track, None, None).await
}

async fn import_sc_track_for_library(
    state: &AppState,
    track: &crate::soundcloud::ScTrack,
    artist_override: Option<i64>,
    avatar_override: Option<&str>,
) -> Result<i64, String> {
    let (track_id, avatar) = file_sc_track_for_library(state, track, artist_override, avatar_override)?;
    if let Some((artist_id, url)) = avatar {
        if let Err(error) = save_sc_avatar_if_missing(&state.db, &state.avatars_dir, artist_id, &url).await {
            eprintln!("SoundCloud artist avatar could not be saved: {error}");
        }
    }
    Ok(track_id)
}

fn file_sc_track_for_library(
    state: &AppState,
    track: &crate::soundcloud::ScTrack,
    artist_override: Option<i64>,
    avatar_override: Option<&str>,
) -> Result<(i64, Option<(i64, String)>), String> {
    let track_id = state.db.upsert_sc_track(
        &track.id,
        &track.title,
        &track.artist,
        track.duration_ms,
        track.cover_url(),
    )?;
    let artist_name = track.artist.trim();
    let artist_id = match artist_override {
        Some(id) => Some(id),
        None if !artist_name.is_empty() && !artist_name.eq_ignore_ascii_case("unknown") => {
            Some(state.db.ensure_artist(artist_name)?)
        }
        None => None,
    };
    let mut avatar = None;
    if let Some(artist_id) = artist_id {
        state.db.attach_sc_track(track_id, artist_id, None)?;
        if let Some(url) = avatar_override.or(track.artist_avatar_url.as_deref()) {
            avatar = Some((artist_id, url.to_string()));
        }
    }
    Ok((track_id, avatar))
}

async fn save_sc_avatars_bounded(state: &AppState, avatars: HashMap<i64, String>) {
    let db = state.db.clone();
    let directory = state.avatars_dir.clone();
    futures_util::stream::iter(avatars)
        .map(|(artist_id, url)| {
            let db = db.clone();
            let directory = directory.clone();
            async move {
                if let Err(error) = save_sc_avatar_if_missing(&db, &directory, artist_id, &url).await {
                    eprintln!("SoundCloud artist avatar could not be saved: {error}");
                }
            }
        })
        .buffer_unordered(4)
        .collect::<Vec<_>>()
        .await;
}

const SC_AVATAR_MAX_BYTES: usize = 8 * 1024 * 1024;

fn is_allowed_sc_avatar_url(url: &reqwest::Url) -> bool {
    let host = url.host_str().unwrap_or_default();
    let soundcloud_image_host = matches!(host, "i1.sndcdn.com" | "i2.sndcdn.com" | "i3.sndcdn.com" | "i4.sndcdn.com");
    let image_path = [".jpg", ".jpeg", ".png", ".webp"]
        .iter()
        .any(|extension| url.path().to_ascii_lowercase().ends_with(extension));
    url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port_or_known_default() == Some(443)
        && soundcloud_image_host
        && image_path
}

async fn save_sc_avatar_if_missing(
    db: &Db,
    avatars_dir: &Path,
    artist_id: i64,
    raw_url: &str,
) -> Result<(), String> {
    if !db.artist_image_is_missing(artist_id)? {
        return Ok(());
    }
    let url = reqwest::Url::parse(raw_url).map_err(|_| "invalid SoundCloud avatar URL".to_string())?;
    if !is_allowed_sc_avatar_url(&url) {
        return Err("SoundCloud returned an unsupported avatar URL".to_string());
    }
    let client = reqwest::Client::builder()
        .user_agent("Tempo/1.0 (SoundCloud artist artwork)")
        .timeout(std::time::Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() >= 3 || !is_allowed_sc_avatar_url(attempt.url()) {
                attempt.stop()
            } else {
                attempt.follow()
            }
        }))
        .build()
        .map_err(|error| error.to_string())?;
    let response = client
        .get(url)
        .send()
        .await
        .map_err(|error| format!("SoundCloud avatar request failed: {error}"))?;
    if !response.status().is_success() {
        return Err(format!("SoundCloud avatar returned HTTP {}", response.status()));
    }
    if response
        .content_length()
        .is_some_and(|length| length > SC_AVATAR_MAX_BYTES as u64)
    {
        return Err("SoundCloud avatar is too large".to_string());
    }
    if !is_allowed_sc_avatar_url(response.url()) {
        return Err("SoundCloud avatar redirected to an unsupported host".to_string());
    }
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default();
    if !content_type.to_ascii_lowercase().starts_with("image/") {
        return Err("SoundCloud avatar response was not an image".to_string());
    }
    let mut stream = response.bytes_stream();
    let mut bytes = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|error| format!("SoundCloud avatar download failed: {error}"))?;
        if bytes.len().saturating_add(chunk.len()) > SC_AVATAR_MAX_BYTES {
            return Err("SoundCloud avatar is too large".to_string());
        }
        bytes.extend_from_slice(&chunk);
    }
    let extension = match image::guess_format(&bytes).map_err(|_| "invalid SoundCloud avatar image".to_string())? {
        image::ImageFormat::Jpeg => "jpg",
        image::ImageFormat::Png => "png",
        image::ImageFormat::WebP => "webp",
        _ => return Err("SoundCloud avatar format is unsupported".to_string()),
    };
    let directory = avatars_dir.join("artists");
    tokio::fs::create_dir_all(&directory)
        .await
        .map_err(|error| error.to_string())?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let filename = format!("{artist_id}-soundcloud-{stamp}.{extension}");
    let path = directory.join(&filename);
    let temporary = directory.join(format!(".{filename}.part"));
    tokio::fs::write(&temporary, &bytes)
        .await
        .map_err(|error| error.to_string())?;
    if let Err(error) = tokio::fs::rename(&temporary, &path).await {
        let _ = tokio::fs::remove_file(&temporary).await;
        return Err(error.to_string());
    }
    let stored_path = path.to_string_lossy().into_owned();
    match db.set_artist_image_if_missing(artist_id, &stored_path) {
        Ok(true) => Ok(()),
        Ok(false) => {
            let _ = tokio::fs::remove_file(path).await;
            Ok(())
        }
        Err(error) => {
            let _ = tokio::fs::remove_file(path).await;
            Err(error)
        }
    }
}

/// Downloads a list of tracks, emitting `sc-cache://progress` as it goes.
///
/// Returns as soon as the job has finished rather than streaming; the caller is
/// expected not to await it, and to follow the progress events instead.
#[tauri::command]
pub async fn sc_cache_tracks(
    app: AppHandle,
    state: State<'_, AppState>,
    job_id: String,
    label: String,
    track_ids: Vec<String>,
    ytdlp_path: Option<String>,
) -> Result<(), String> {
    let root = crate::soundcloud_store::cache_dir(&state.db, &state.sc_cache_dir);
    crate::soundcloud_store::flow_cache::keep(&state.db, &track_ids)?;
    crate::soundcloud_store::run_cache_job(
        app,
        state.db.clone(),
        root,
        state.covers_dir.clone(),
        job_id,
        label,
        track_ids,
        sc_cache_options(&state, ytdlp_path),
    )
    .await;
    Ok(())
}

#[tauri::command]
pub async fn sc_cache_cancel(job_id: String) {
    crate::soundcloud_store::cancel_job(&job_id).await;
}

// ── yt-dlp ─────────────────────────────────────────────────────────────────
//
// Every call takes the configured binary path rather than reading settings in
// Rust: the path lives in the frontend's settings, and passing it keeps one
// source of truth instead of two that can disagree.

#[tauri::command]
pub async fn ytdlp_status(
    state: State<'_, AppState>,
    configured: String,
) -> Result<crate::ytdlp::YtdlpStatus, String> {
    let bin_dir = state.bin_dir.clone();
    let managed = configured.trim().is_empty();
    tauri::async_runtime::spawn_blocking(move || {
        crate::ytdlp::status(&configured, &bin_dir, managed)
    })
    .await
    .map_err(|e| e.to_string())
}

/// Fetches the app's own copy, or refreshes it when GitHub has a newer one.
///
/// Called on startup. A path set by hand is left alone: that one belongs to
/// whoever set it.
#[tauri::command]
pub async fn ytdlp_ensure(
    state: State<'_, AppState>,
    configured: String,
) -> Result<crate::ytdlp::YtdlpStatus, String> {
    let bin_dir = state.bin_dir.clone();
    Ok(crate::ytdlp::ensure(&configured, &bin_dir).await)
}

#[tauri::command]
pub async fn ytdlp_search(
    state: State<'_, AppState>,
    configured: String,
    query: String,
    limit: u32,
) -> Result<Vec<crate::ytdlp::YtSearchHit>, String> {
    if let Ok(hits) = crate::youtube_music::search_tracks(&query, limit).await {
        return Ok(hits);
    }
    let bin_dir = state.bin_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::ytdlp::search(&configured, &bin_dir, &query, limit)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The library row a saved collection was filed under, if it has been saved.
#[tauri::command]
pub fn find_yt_collection_row(
    state: State<'_, AppState>,
    kind: String,
    name: String,
    artist: String,
) -> Result<Option<i64>, String> {
    state.db.find_yt_collection_row(&kind, &name, &artist)
}

/// Opens an album, artist or playlist for preview.
#[tauri::command]
pub async fn ytdlp_open_collection(
    state: State<'_, AppState>,
    configured: String,
    url: String,
) -> Result<crate::ytdlp::YtCollectionDetail, String> {
    if let Ok(detail) = crate::youtube_music::open_collection(&url).await {
        return Ok(detail);
    }
    let bin_dir = state.bin_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::ytdlp::open_collection(&configured, &bin_dir, &url)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Searches YouTube Music's albums, artists or playlists.
///
/// Separate from the track search because the answer is different in kind: a
/// flat search returns these as bare ids, with no name to show.
#[tauri::command]
pub async fn ytdlp_search_collections(
    state: State<'_, AppState>,
    configured: String,
    query: String,
    limit: u32,
    section: String,
) -> Result<Vec<crate::ytdlp::YtCollectionHit>, String> {
    if let Ok(hits) = crate::youtube_music::search_collections(&query, &section, limit).await {
        return Ok(hits);
    }
    let bin_dir = state.bin_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::ytdlp::search_collections(&configured, &bin_dir, &query, limit, &section)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Resolves the name, cover and size of each collection with bounded parallelism.
///
/// Returns as soon as the work has been started; results arrive on
/// `ytdlp://browsed` as each page finishes.
#[tauri::command]
pub async fn ytdlp_browse(
    app: AppHandle,
    state: State<'_, AppState>,
    configured: String,
    job_id: String,
    hits: Vec<crate::ytdlp::YtCollectionHit>,
) -> Result<(), String> {
    let bin_dir = state.bin_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::ytdlp::browse_stream(app, &configured, &bin_dir, &job_id, &hits)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Fills in the artist, album and duration a flat search cannot provide.
///
/// Returns as soon as the work has been started. Results arrive one at a time
/// on `ytdlp://enriched`, because resolving a track takes about a second and a
/// half and waiting for the batch would leave the list blank for half a minute.
#[tauri::command]
pub async fn ytdlp_enrich(
    app: AppHandle,
    state: State<'_, AppState>,
    configured: String,
    job_id: String,
    ids: Vec<String>,
) -> Result<(), String> {
    // Anything the library already knows is answered from there and never
    // asked about again. A track that has been played once carries its artist,
    // album and duration on its row, and without this every search spent a
    // second and a half per result re-reading what it had already been told.
    let known = state.db.known_yt_tracks(&ids).unwrap_or_default();
    let mut unknown = Vec::new();
    for id in ids {
        match known.get(&id) {
            Some(entry) => {
                let _ = app.emit(
                    crate::ytdlp::ENRICH_EVENT,
                    crate::ytdlp::YtEnrichment {
                        job_id: job_id.clone(),
                        id,
                        artist: entry.artist.clone(),
                        album: entry.album.clone(),
                        duration_ms: entry.duration_ms,
                        thumbnail_url: None,
                    },
                );
            }
            None => unknown.push(id),
        }
    }

    let bin_dir = state.bin_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::ytdlp::enrich_streaming(app, &configured, &bin_dir, &job_id, &unknown)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn ytdlp_enrich_cancel(job_id: String) {
    crate::ytdlp::cancel_enrichment(&job_id);
}

/// Resolves one track's metadata, for the player to file it under the right
/// artist and album without waiting for the search to get that far.
#[tauri::command]
pub async fn ytdlp_resolve_one(
    state: State<'_, AppState>,
    configured: String,
    video_id: String,
) -> Result<Option<crate::ytdlp::YtEnrichment>, String> {
    let bin_dir = state.bin_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::ytdlp::resolve_one(&configured, &bin_dir, &video_id)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Files a played YouTube track in the library, with its artist and album.
#[tauri::command]
pub fn upsert_yt_track(
    state: State<'_, AppState>,
    video_id: String,
    title: String,
    artist: String,
    album: String,
    duration_ms: i64,
    artwork_url: Option<String>,
    cached_path: Option<String>,
) -> Result<i64, String> {
    let cached_size = cached_path
        .as_deref()
        .and_then(|p| std::fs::metadata(p).ok())
        .map(|m| m.len() as i64);
    state.db.upsert_yt_track(
        &video_id,
        &title,
        &artist,
        &album,
        duration_ms,
        artwork_url.as_deref(),
        cached_size,
    )
}

/// Downloads one track's audio and returns where it landed.
///
/// The file is the cache: a second request for the same key finds it and
/// returns immediately, so nothing is downloaded twice.
#[tauri::command]
pub async fn ytdlp_cache(
    state: State<'_, AppState>,
    configured: String,
    url: String,
    key: String,
) -> Result<String, String> {
    // The key is a YouTube video id, which is safe as a filename, but it comes
    // from the frontend so it is still not trusted as a path.
    let safe: String = key
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    if safe.is_empty() {
        return Err("invalid cache key".to_string());
    }
    let dir = state.yt_cache_dir.clone();
    if let Some(path) = state.db.resolve_registered_audio_path(None, Some("youtube"), Some(&safe))? {
        return Ok(path);
    }
    let destination = dir.join(&safe);
    // Playback, queue prefetch and collection downloads share this cache.
    // Serialize the check and download for one destination so yt-dlp cannot
    // have concurrent processes write the same output file.
    let lock = ytdlp_cache_lock(&destination);
    let _cache_guard = lock.lock().await;

    // Already downloaded? The extension is whatever yt-dlp chose, so look for
    // the stem rather than a name we would have to guess.
    if let Ok(entries) = std::fs::read_dir(&dir) {
        if let Some(found) = entries
            .filter_map(|e| e.ok())
            .map(|e| e.path())
            .find(|p| {
                p.file_name()
                    .map(|n| n.to_string_lossy().starts_with(&safe))
                    .unwrap_or(false)
            })
        {
            state.db.mark_cached_audio_path("youtube", &safe, &found)?;
            crate::library_identity::request_background_refresh();
            return Ok(found.to_string_lossy().to_string());
        }
    }

    let bin_dir = state.bin_dir.clone();
    let cache_db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let path = crate::ytdlp::download(&configured, &bin_dir, &url, &destination)?;
        cache_db.mark_cached_audio_path("youtube", &safe, &path)?;
        crate::library_identity::request_background_refresh();
        Ok(path.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// An artist's releases with their tracks, so a cache can bring the albums
/// along instead of leaving a pile of loose tracks behind.
#[tauri::command]
pub async fn sc_artist_releases(
    id: String,
) -> Result<Vec<crate::soundcloud::ScPlaylistDetail>, String> {
    crate::soundcloud::user_releases_with_tracks(&id).await
}

/// Brings a SoundCloud artist into the library.
///
/// `merge_into` files the tracks under an existing local artist rather than
/// creating one named after the SoundCloud account - the answer to "I already
/// have this artist under a different spelling". `album_of` maps a track id to
/// the release it came from, which is how the albums arrive with the tracks.
#[tauri::command]
pub async fn sc_import_artist(
    state: State<'_, AppState>,
    name: String,
    avatar_url: Option<String>,
    tracks: Vec<crate::soundcloud::ScTrack>,
    album_of: std::collections::HashMap<String, String>,
    merge_into: Option<i64>,
) -> Result<i64, String> {
    let artist_id = match merge_into {
        Some(id) => id,
        None => state.db.ensure_artist(&name)?,
    };
    // one album row per release, however many of its tracks were picked
    let mut albums: std::collections::HashMap<String, i64> = std::collections::HashMap::new();
    let mut artist_avatar = avatar_url.clone();
    for track in tracks {
        let (track_id, track_avatar) = file_sc_track_for_library(
            &state,
            &track,
            Some(artist_id),
            artist_avatar.as_deref(),
        )?;
        if artist_avatar.is_none() {
            artist_avatar = track_avatar.map(|(_, url)| url);
        }
        let album_id = match album_of.get(&track.id) {
            Some(title) => {
                let id = match albums.get(title) {
                    Some(known) => *known,
                    None => {
                        let created = state.db.ensure_album(title, Some(artist_id))?;
                        albums.insert(title.clone(), created);
                        created
                    }
                };
                Some(id)
            }
            None => None,
        };
        state.db.attach_sc_track(track_id, artist_id, album_id)?;
    }
    if let Some(url) = artist_avatar.as_deref() {
        if let Err(error) = save_sc_avatar_if_missing(&state.db, &state.avatars_dir, artist_id, url).await {
            eprintln!("SoundCloud artist avatar could not be saved: {error}");
        }
    }
    Ok(artist_id)
}

#[tauri::command]
pub async fn sc_upsert_track(
    app: AppHandle,
    state: State<'_, AppState>,
    track: crate::soundcloud::ScTrack,
) -> Result<i64, String> {
    let track_id = state.db.upsert_sc_track(
        &track.id,
        &track.title,
        &track.artist,
        track.duration_ms,
        track.cover_url(),
    )?;
    if let Some(cached_path) = crate::soundcloud_store::existing_cached_file(
        &state.db,
        &state.sc_cache_dir,
        &track.id,
    )? {
        let size = std::fs::metadata(&cached_path).map_err(|error| error.to_string())?.len() as i64;
        state.db.mark_sc_cached(&track.id, size)?;
        let (_, avatar) = file_sc_track_for_library(&state, &track, None, None)?;
        let _ = state.db.enrich_sc_track_from_tags(&track.id, &cached_path, &state.covers_dir);
        if let Some((artist_id, url)) = avatar {
            let db = state.db.clone();
            let directory = state.avatars_dir.clone();
            tauri::async_runtime::spawn(async move {
                if let Err(error) = save_sc_avatar_if_missing(&db, &directory, artist_id, &url).await {
                    eprintln!("SoundCloud artist avatar could not be saved: {error}");
                }
            });
        }
        let _ = app.emit(crate::soundcloud_store::LIBRARY_CHANGED_EVENT, track.id);
    }
    Ok(track_id)
}

#[tauri::command]
pub async fn sc_cache_info(state: State<'_, AppState>) -> Result<crate::soundcloud_store::ScCacheInfo, String> {
    let db = state.db.clone();
    let dir = state.sc_cache_dir.clone();
    tauri::async_runtime::spawn_blocking(move || crate::soundcloud_store::cache_info(&db, &dir))
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn set_sc_cache_dir(state: State<'_, AppState>, path: String) -> Result<(), String> {
    crate::soundcloud_store::set_cache_dir(&state.db, &path)
}

#[tauri::command]
pub fn clear_sc_cache(state: State<'_, AppState>) -> Result<(u32, u32), String> {
    let result = crate::soundcloud_store::clear_cache(&state.db, &state.sc_cache_dir)?;
    crate::soundcloud_store::flow_cache::clear(&state.db)?;
    Ok(result)
}

#[tauri::command]
pub fn sc_set_cache_limit(state: State<'_, AppState>, bytes: i64) -> Result<(), String> {
    crate::soundcloud_store::set_cache_limit(&state.db, &state.sc_cache_dir, bytes)
}

#[tauri::command]
pub fn like_track(state: State<'_, AppState>, track_id: i64) -> Result<(), String> {
    state.db.like_track(track_id).map(|_| ())
}

#[tauri::command]
pub fn unlike_track(state: State<'_, AppState>, track_id: i64) -> Result<(), String> {
    state.db.unlike_track(track_id).map(|_| ())
}

#[tauri::command]
pub fn list_liked_track_ids(state: State<'_, AppState>) -> Result<Vec<i64>, String> {
    state.db.list_liked_track_ids()
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowLike {
    id: i64,
    source: String,
    external_id: Option<String>,
    title: String,
    artist_name: Option<String>,
    genre: Option<String>,
    duration_sec: Option<f64>,
}

// Fetch only missing likes. A home snapshot intentionally has just one
// shelf's worth, and loading entire playlists also brings in paths and art.
#[tauri::command]
pub async fn flow_like_details(state: State<'_, AppState>, ids: Vec<i64>) -> Result<Vec<FlowLike>, String> {
    if ids.is_empty() { return Ok(Vec::new()); }
    if ids.len() > 400 { return Err("Too many track IDs".into()); }
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || db.with_conn(|conn| {
        let placeholders = vec!["?"; ids.len()].join(",");
        let mut stmt = conn.prepare(&format!(
            "SELECT t.id, t.source, t.external_id, t.title, COALESCE(a.name, t.artist_name), t.genre, t.duration_sec
             FROM tracks t LEFT JOIN artists a ON a.id = t.artist_id
             WHERE t.id IN ({placeholders})"
        )).map_err(|e| e.to_string())?;
        let rows = stmt.query_map(rusqlite::params_from_iter(ids), |row| Ok(FlowLike {
            id: row.get(0)?, source: row.get(1)?, external_id: row.get(2)?, title: row.get(3)?,
            artist_name: row.get(4)?, genre: row.get(5)?, duration_sec: row.get(6)?,
        })).map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    })).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn get_top_tracks(state: State<'_, AppState>, limit: i64) -> Result<Vec<crate::models::TopTrackItem>, String> {
    state.db.get_top_tracks(limit)
}

#[tauri::command]
pub fn get_dormant_tracks(state: State<'_, AppState>, before_secs: i64, limit: i64) -> Result<Vec<Track>, String> {
    state.db.get_dormant_tracks(before_secs, limit)
}

#[tauri::command]
pub fn get_hour_picks(state: State<'_, AppState>, limit: i64) -> Result<Vec<Track>, String> {
    state.db.get_hour_picks(limit)
}

#[tauri::command]
pub fn get_daily_minutes(state: State<'_, AppState>, days: i64) -> Result<Vec<crate::models::DailyMinutes>, String> {
    state.db.get_daily_minutes(days)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn discord_set_presence(
    client_id: String,
    details: String,
    state: Option<String>,
    // large_text: the next lyric line, shown as a third row under state
    large_text: Option<String>,
    start_ms: Option<u64>,
    end_ms: Option<u64>,
    large_image: Option<String>,
    small_image: Option<String>,
    // reason: why the frontend pushed this update (debug aid, ignored here)
    reason: Option<String>,
) -> Result<(), String> {
    let _ = reason;
    crate::discord::set_presence(
        client_id,
        details,
        state,
        large_text,
        start_ms,
        end_ms,
        large_image,
        small_image,
    );
    Ok(())
}

#[tauri::command]
pub fn discord_clear_presence() -> Result<(), String> {
    crate::discord::clear_presence();
    Ok(())
}

const IMAGE_HOST_API: &str = "https://freeimage.host/api/1/upload";
/// Published on <https://freeimage.host/api> for anyone to use, so this is a
/// default rather than a secret. Measured against Discord's media proxy: every
/// upload here was proxied on the first try, where catbox answered 502 for half
/// of them - the proxy needs an origin that sends Content-Length and caches.
const IMAGE_HOST_KEY: &str = "6d207e02198a847aa98d0a2a901485a5";
/// identifies Tempo to the image host, as its API guidelines ask for
const USER_AGENT: &str = concat!(
    "Tempo/",
    env!("CARGO_PKG_VERSION"),
    " (+https://github.com/GLIPIYT/tempo-player)"
);
/// the host accepts 64 MB; covers are tiny, the cap just guards against
/// accidentally pushing something absurd
const UPLOAD_MAX_BYTES: u64 = 20 * 1024 * 1024;
/// Discord's media proxy fetches the image itself and gives up on large or slow
/// origins, so covers are normalised to a small jpeg before upload. Library
/// artwork is routinely 3000x3000 / 1.7 MB, which the proxy refused to serve.
const COVER_MAX_EDGE: u32 = 512;

fn cover_mime(path: &str) -> &'static str {
    let ext = Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "png" => "image/png",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        _ => "image/jpeg",
    }
}

/// Re-encodes a cover as a small jpeg. Returns None when the image cannot be
/// decoded, in which case the original bytes are uploaded as-is.
fn shrink_cover(data: &[u8]) -> Option<Vec<u8>> {
    let decoded = image::ImageReader::new(std::io::Cursor::new(data))
        .with_guessed_format()
        .ok()?
        .decode()
        .ok()?;
    let sized = if decoded.width().max(decoded.height()) > COVER_MAX_EDGE {
        decoded.resize(
            COVER_MAX_EDGE,
            COVER_MAX_EDGE,
            image::imageops::FilterType::Lanczos3,
        )
    } else {
        decoded
    };
    let rgb = sized.to_rgb8();
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 85)
        .encode_image(&rgb)
        .ok()?;
    Some(out)
}

/// Warms Discord's media proxy for an `mp:external` reference. The proxy
/// fetches the origin lazily and answers 502 while that is in flight, so
/// without this the very first client to look at the presence sees a broken
/// image placeholder.
///
/// A reference is remembered only once it has actually been served. A failed
/// warm is forgotten, so the next presence update carrying the same reference
/// tries again - the cached url outlives this process, and giving up on it
/// permanently is what left covers broken until the file itself changed.
pub(crate) fn warm_media_proxy(url: String) {
    use std::collections::HashSet;
    use std::sync::Mutex;
    /// references already served, plus the ones being warmed right now
    static WARMED: Mutex<Option<HashSet<String>>> = Mutex::new(None);
    fn forget(url: &str) {
        if let Ok(mut guard) = WARMED.lock() {
            if let Some(seen) = guard.as_mut() {
                seen.remove(url);
            }
        }
    }
    {
        let Ok(mut guard) = WARMED.lock() else { return };
        let seen = guard.get_or_insert_with(HashSet::new);
        if !seen.insert(url.clone()) {
            return;
        }
    }
    tauri::async_runtime::spawn(async move {
        let Ok(client) = reqwest::Client::builder()
            .user_agent(USER_AGENT)
            .build()
        else {
            forget(&url);
            return;
        };
        // the proxy can take well over ten seconds to ingest a fresh origin
        for attempt in 0..8u32 {
            if attempt > 0 {
                tokio::time::sleep(std::time::Duration::from_secs(2 * attempt as u64)).await;
            }
            match client.get(&url).send().await {
                Ok(resp) if resp.status().is_success() => {
                    #[cfg(debug_assertions)]
                    eprintln!("[tempo proxy] warmed after {} attempt(s)", attempt + 1);
                    return;
                }
                _ => continue,
            }
        }
        eprintln!("[tempo proxy] could not warm {url} - will retry on the next update");
        forget(&url);
    });
}

/// Pulls `image.url` out of the host's JSON reply, or the error it reported.
fn parse_upload_reply(body: &str) -> Result<String, String> {
    let reply: serde_json::Value =
        serde_json::from_str(body).map_err(|e| format!("image host returned invalid json: {e}"))?;
    if let Some(url) = reply["image"]["url"].as_str() {
        if url.starts_with("https://") {
            return Ok(url.to_string());
        }
        return Err(format!("image host returned a non-https url: {url}"));
    }
    let reason = reply["error"]["message"]
        .as_str()
        .or_else(|| reply["status_txt"].as_str())
        .unwrap_or("no image url in reply");
    Err(format!("image host rejected the upload: {reason}"))
}

/// Uploads a local cover to a public image host and returns the HTTPS URL.
/// Discord Rich Presence only renders artwork from public URLs, so this is the
/// bridge for local covers. The URL is cached in sqlite keyed by the cover
/// path, so each cover is uploaded exactly once; the host also deduplicates by
/// content, so a cache miss cannot pile up copies of the same artwork.
#[tauri::command]
pub async fn upload_cover(
    state: State<'_, AppState>,
    cover_path: String,
) -> Result<String, String> {
    if let Some(url) = state.db.get_cover_upload(&cover_path) {
        return Ok(url);
    }
    let path = PathBuf::from(&cover_path);
    let meta = tokio::fs::metadata(&path)
        .await
        .map_err(|e| format!("cover unreadable: {e}"))?;
    if !meta.is_file() {
        return Err("cover path is not a file".into());
    }
    if meta.len() > UPLOAD_MAX_BYTES {
        return Err("cover is too large to upload".into());
    }
    let original = tokio::fs::read(&path)
        .await
        .map_err(|e| format!("cover unreadable: {e}"))?;
    let fallback_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("cover.jpg")
        .to_string();
    let fallback_mime = cover_mime(&cover_path);
    let (data, name, mime) = match tokio::task::spawn_blocking(move || {
        let shrunk = shrink_cover(&original);
        (original, shrunk)
    })
    .await
    .map_err(|e| e.to_string())?
    {
        (_, Some(small)) => (small, "cover.jpg".to_string(), "image/jpeg"),
        (raw, None) => (raw, fallback_name, fallback_mime),
    };
    let part = reqwest::multipart::Part::bytes(data)
        .file_name(name)
        .mime_str(mime)
        .map_err(|e| e.to_string())?;
    let form = reqwest::multipart::Form::new()
        .text("key", IMAGE_HOST_KEY)
        .text("action", "upload")
        .text("format", "json")
        .part("source", part);
    let client = reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .build()
        .map_err(|e| format!("http client: {e}"))?;
    let resp = client
        .post(IMAGE_HOST_API)
        .multipart(form)
        .send()
        .await
        .map_err(|e| format!("upload request failed: {e}"))?;
    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    // the host reports "invalid key" / "file too big" as a 400 with the reason
    // in the body, so parse first and only fall back to the bare status
    let url = match parse_upload_reply(&body) {
        Ok(url) if status.is_success() => url,
        Ok(_) => return Err(format!("image host responded with HTTP {status}")),
        Err(reason) if !status.is_success() => {
            return Err(format!("{reason} (HTTP {status})"));
        }
        Err(reason) => return Err(reason),
    };
    // Cached unconditionally: the host answered 200 with a url, and a freshly
    // uploaded file can legitimately need a moment before it serves. Probing
    // the origin here used to discard valid uploads and re-upload them forever.
    let _ = state.db.save_cover_upload(&cover_path, &url);
    Ok(url)
}

#[tauri::command]
pub fn set_track_lyrics(state: State<'_, AppState>, track_id: i64, lyrics: String) -> Result<(), String> {
    state.db.set_track_lyrics(track_id, &lyrics)
}

/// The lyrics the user pinned to this track, if any. Read before the automatic
/// cache so the overlay and the Discord presence never disagree.
#[tauri::command]
pub fn get_lyrics_override(
    state: State<'_, AppState>,
    track_id: i64,
) -> Result<Option<LyricsOverride>, String> {
    state.db.get_lyrics_override(track_id)
}

/// Pins lyrics to a track: a provider, what was searched for, and the text itself.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn set_lyrics_override(
    state: State<'_, AppState>,
    track_id: i64,
    provider: String,
    source_artist: Option<String>,
    source_title: Option<String>,
    lrc: String,
    offset_ms: i64,
) -> Result<(), String> {
    state.db.set_lyrics_override(
        track_id,
        &provider,
        source_artist.as_deref(),
        source_title.as_deref(),
        &lrc,
        offset_ms,
    )
}

/// Nudges a pinned selection in time. False means nothing is pinned yet, and the
/// caller has to pin the current lyrics before an offset has anywhere to live.
#[tauri::command]
pub fn set_lyrics_override_offset(
    state: State<'_, AppState>,
    track_id: i64,
    offset_ms: i64,
) -> Result<bool, String> {
    state.db.set_lyrics_override_offset(track_id, offset_ms)
}

/// Back to automatic lyrics.
#[tauri::command]
pub fn clear_lyrics_override(state: State<'_, AppState>, track_id: i64) -> Result<(), String> {
    state.db.clear_lyrics_override(track_id)
}

#[tauri::command]
pub fn toggle_favorite_artist(state: State<'_, AppState>, artist_id: i64) -> Result<bool, String> {
    state.db.toggle_favorite_artist(artist_id)
}

/// Removes a local track from the library and blacklists its path. The file itself
/// is left alone. Returns the path so the frontend can offer an undo.
#[tauri::command]
pub fn hide_track(state: State<'_, AppState>, track_id: i64) -> Result<String, String> {
    state.db.hide_track(track_id)
}

#[tauri::command]
pub fn list_hidden_tracks(state: State<'_, AppState>) -> Result<Vec<HiddenTrack>, String> {
    state.db.list_hidden_tracks()
}

/// Lifts the blacklist and re-reads that one file, so a restore does not cost a
/// full folder rescan. A file that has since been moved or deleted just comes back
/// on the next scan of its folder instead.
#[tauri::command]
pub fn unhide_track(state: State<'_, AppState>, path: String) -> Result<bool, String> {
    state.db.unhide_track(&path)?;
    let folder_id = state
        .db
        .list_library_folders()?
        .into_iter()
        .find(|f| is_under(&path, &f.path))
        .map(|f| f.id);
    let Some(folder_id) = folder_id else {
        return Ok(false);
    };
    let file = Path::new(&path);
    if !file.is_file() {
        return Ok(false);
    }
    let title_fallback = file
        .file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.clone());
    let (file_size, modified_at, modified_at_ns) = std::fs::metadata(file)
        .map(|meta| {
            let modified = meta
                .modified()
                .ok()
                .and_then(|time| time.duration_since(UNIX_EPOCH).ok());
            let mtime = modified.map(|delta| delta.as_secs() as i64).unwrap_or(0);
            let modified_ns = modified
                .and_then(|delta| i64::try_from(delta.as_nanos()).ok())
                .unwrap_or(0);
            (meta.len() as i64, mtime, modified_ns)
        })
        .unwrap_or((0, 0, 0));
    let meta = crate::metadata::read_metadata(file, &state.covers_dir).ok();
    let input = crate::models::TrackInput {
        path: path.clone(),
        folder_id,
        title: meta
            .as_ref()
            .and_then(|m| m.title.clone())
            .unwrap_or(title_fallback),
        artist: meta.as_ref().and_then(|m| m.artist.clone()),
        album: meta.as_ref().and_then(|m| m.album.clone()),
        album_artist: meta.as_ref().and_then(|m| m.album_artist.clone()),
        track_number: meta.as_ref().and_then(|m| m.track_number),
        disc_number: meta.as_ref().and_then(|m| m.disc_number),
        duration_sec: meta.as_ref().and_then(|m| m.duration_sec),
        year: meta.as_ref().and_then(|m| m.year),
        genre: meta.as_ref().and_then(|m| m.genre.clone()),
        cover_path: meta.as_ref().and_then(|m| m.cover_path.clone()),
        file_size,
        modified_at,
        modified_at_ns,
        lyrics: meta.as_ref().and_then(|m| m.lyrics.clone()),
        gain_db: meta.as_ref().and_then(|m| m.gain_db),
        peak_db: meta.as_ref().and_then(|m| m.peak_db),
    };
    state.db.upsert_scanned_tracks(&[input], &[])?;
    Ok(true)
}

#[tauri::command]
pub fn list_favorite_artists(state: State<'_, AppState>) -> Result<Vec<crate::models::Artist>, String> {
    state.db.list_favorite_artists()
}

#[tauri::command]
pub fn is_favorite_artist(state: State<'_, AppState>, artist_id: i64) -> Result<bool, String> {
    state.db.is_favorite_artist(artist_id)
}

#[tauri::command]
pub fn toggle_favorite_album(state: State<'_, AppState>, album_id: i64) -> Result<bool, String> {
    state.db.toggle_favorite_album(album_id)
}

#[tauri::command]
pub fn list_favorite_albums(state: State<'_, AppState>) -> Result<Vec<crate::models::Album>, String> {
    state.db.list_favorite_albums()
}

#[tauri::command]
pub fn is_favorite_album(state: State<'_, AppState>, album_id: i64) -> Result<bool, String> {
    state.db.is_favorite_album(album_id)
}

#[tauri::command]
pub fn export_playlist_m3u8(
    state: State<'_, AppState>,
    playlist_id: i64,
    path: String,
) -> Result<usize, String> {
    let rows = state.db.get_playlist_tracks(playlist_id)?;
    let cache_dir = crate::soundcloud_store::cache_dir(&state.db, &state.sc_cache_dir);
    write_tracks_m3u8(rows.into_iter().map(|row| row.track), &path, &cache_dir)
}

/// Saves the editable document together with its start-only playback projection.
#[tauri::command]
pub fn save_lyrics_editor_document(
    state: State<'_, AppState>,
    track_id: i64,
    provider: String,
    source_artist: Option<String>,
    source_title: Option<String>,
    lrc: String,
    offset_ms: i64,
    editor_document: LyricsEditorDocument,
) -> Result<(), String> {
    state.db.save_lyrics_editor_document(
        track_id,
        &provider,
        source_artist.as_deref(),
        source_title.as_deref(),
        &lrc,
        offset_ms,
        &editor_document,
    )
}

/// Submits a user-edited lyric document to LRCLIB using its challenge flow.
#[tauri::command]
pub async fn publish_lyrics_to_lrclib(
    request: crate::lrclib_publish::LrclibPublishRequest,
) -> Result<u16, String> {
    crate::lrclib_publish::publish_lyrics(request)
        .await
        .map(|response| response.status)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn export_tracks_m3u8(
    state: State<'_, AppState>,
    track_ids: Vec<i64>,
    path: String,
) -> Result<usize, String> {
    if track_ids.is_empty() || track_ids.len() > 500 {
        return Err("invalid track count".into());
    }
    let tracks = state.db.get_tracks_by_ids(&track_ids)?;
    let cache_dir = crate::soundcloud_store::cache_dir(&state.db, &state.sc_cache_dir);
    write_tracks_m3u8(tracks, &path, &cache_dir)
}

fn write_tracks_m3u8(
    tracks: impl IntoIterator<Item = Track>,
    path: &str,
    cache_dir: &Path,
) -> Result<usize, String> {
    let mut out = String::from("#EXTM3U\n");
    let mut count = 0usize;
    for track in tracks {
        let location = match track.source.as_str() {
            "soundcloud" => {
                let Some(external_id) = &track.external_id else { continue };
                let Some(file) = crate::soundcloud_store::find_cached_file(cache_dir, external_id) else {
                    continue;
                };
                file.to_string_lossy().into_owned()
            }
            _ => track.path.clone(),
        };
        let artist = track.artist_name.clone().unwrap_or_default();
        let dur = track.duration_sec.map(|d| d.round() as i64).unwrap_or(-1);
        out.push_str(&format!("#EXTINF:{},{} - {}\n{}\n", dur, artist, track.title, location));
        count += 1;
    }
    std::fs::write(&path, out).map_err(|e| format!("failed to write m3u8: {e}"))?;
    Ok(count)
}

#[tauri::command]
pub fn import_playlist_m3u8(
    state: State<'_, AppState>,
    path: String,
    name: String,
    manual_intent: Option<bool>,
) -> Result<Playlist, String> {
    let content = std::fs::read_to_string(&path).map_err(|e| format!("failed to read m3u8: {e}"))?;
    let mut track_ids: Vec<i64> = Vec::new();
    for line in content.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let clean = line.strip_prefix(r"file://").unwrap_or(line);
        let clean = clean.strip_prefix(r"file:///").unwrap_or(clean);
        if let Some(id) = state.db.find_track_id_by_path(clean)? {
            if !track_ids.contains(&id) {
                track_ids.push(id);
            }
        }
    }
    let playlist = state.db.create_playlist(&name)?;
    for id in &track_ids {
        if manual_intent.unwrap_or(false) { state.db.playlist_add_track_manual(playlist.id, *id)?; }
        else { state.db.playlist_add_track(playlist.id, *id)?; }
    }
    Ok(playlist)
}

#[tauri::command]
pub fn get_artist_tracks(state: State<'_, AppState>, artist_id: i64) -> Result<Vec<Track>, String> {
    state.db.get_artist_tracks(artist_id)
}

/// The `/select,<path>` argument for the file manager. Windows Explorer only honours
/// backslashes here - a forward-slash path opens the folder without highlighting
/// anything - so separators are normalised. Built as one argv entry, never a shell
/// string, so a quote or `&` in a filename is just a character.
fn reveal_arg(path: &str) -> String {
    #[cfg(windows)]
    let path = path.replace('/', "\\");
    format!("/select,{path}")
}

/// Opens the OS file manager with the track's file selected. Nothing is written and
/// nothing is executed from the path - it is only ever handed to the file manager as
/// a single argument. `Ok(false)` means the file has moved since it was indexed,
/// which is a normal outcome rather than an error, so the caller can say so in the
/// user's own language.
#[tauri::command]
pub fn reveal_in_file_manager(path: String) -> Result<bool, String> {
    let file = Path::new(&path);
    if !file.exists() {
        return Ok(false);
    }
    #[cfg(windows)]
    {
        // explorer.exe reports exit code 1 even when it worked, so the status is
        // deliberately not checked - only a failure to start is an error.
        crate::child::quiet(&mut std::process::Command::new("explorer"))
            .arg(reveal_arg(&path))
            .spawn()
            .map(|_| true)
            .map_err(|e| format!("failed to open explorer: {e}"))
    }
    #[cfg(not(windows))]
    {
        let target = file.parent().unwrap_or(file);
        crate::child::quiet(&mut std::process::Command::new("xdg-open"))
            .arg(target)
            .spawn()
            .map(|_| true)
            .map_err(|e| format!("failed to open the file manager: {e}"))
    }
}

/// Turns "closing the window keeps Tempo in the tray" on or off.
///
/// This also owns the tray icon itself: it is only created while the setting is
/// on, because on Windows a tray icon keeps the process alive after its last
/// window closes. An always-present icon meant `tauri dev` left the previous
/// process running on every restart, and each leftover instance opened its own
/// Discord presence.
#[tauri::command]
pub fn set_close_to_tray(app: AppHandle, enabled: bool) -> Result<(), String> {
    crate::tray::set_enabled(&app, enabled).map_err(|e| e.to_string())
}

/// Pushes translated tray-menu labels in, so the menu follows the UI language.
#[tauri::command]
pub fn set_tray_labels(
    app: AppHandle,
    show: String,
    toggle: String,
    prev: String,
    next: String,
    quit: String,
) -> Result<(), String> {
    crate::tray::set_labels(
        &app,
        crate::tray::TrayLabels {
            show,
            toggle,
            prev,
            next,
            quit,
        },
    )
    .map_err(|e| e.to_string())
}

/// Local tracks the loudness analyser has not measured yet.
///
/// The measurement itself runs in the webview - it can decode every format the
/// app supports through the browser's own decoder, which saves pulling a
/// decoding library into the Rust side.
#[tauri::command]
pub fn list_tracks_needing_loudness(
    state: State<AppState>,
    limit: i64,
) -> Result<Vec<LoudnessJob>, String> {
    let rows = state.db.list_tracks_needing_loudness(limit.clamp(1, 500))?;
    Ok(rows
        .into_iter()
        .map(|(id, path)| LoudnessJob { id, path })
        .collect())
}

#[tauri::command]
pub fn count_tracks_needing_loudness(state: State<AppState>) -> Result<i64, String> {
    state.db.count_tracks_needing_loudness()
}

/// Stores one analyser result. Passing nulls still marks the file as attempted,
/// so one the decoder chokes on is not retried forever.
#[tauri::command]
pub fn set_track_loudness(
    state: State<AppState>,
    track_id: i64,
    gain_db: Option<f64>,
    peak_db: Option<f64>,
) -> Result<(), String> {
    state.db.set_track_loudness(track_id, gain_db, peak_db)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reveal_arg_is_one_argv_entry_with_native_separators() {
        // the whole point: quotes and shell metacharacters stay literal, because
        // this string is passed as a single argument and never through a shell
        let arg = reveal_arg(r#"C:/mu sic/a & b "x".mp3"#);
        #[cfg(windows)]
        assert_eq!(arg, r#"/select,C:\mu sic\a & b "x".mp3"#);
        #[cfg(not(windows))]
        assert_eq!(arg, r#"/select,C:/mu sic/a & b "x".mp3"#);
        assert!(arg.starts_with("/select,"));
    }

    #[test]
    fn upload_reply_yields_the_image_url() {
        let ok = r#"{"status_code":200,"image":{"name":"cover","url":"https://iili.io/nH7ZrWx.jpg","size":"22841"},"status_txt":"OK"}"#;
        assert_eq!(
            parse_upload_reply(ok).unwrap(),
            "https://iili.io/nH7ZrWx.jpg"
        );
    }

    #[test]
    fn upload_reply_errors_are_reported_not_cached() {
        // the host reports failures as a 400 whose body carries the reason
        let denied = r#"{"status_code":400,"error":{"message":"Invalid API v1 key.","code":100},"status_txt":"Bad Request"}"#;
        let err = parse_upload_reply(denied).unwrap_err();
        assert!(err.contains("Invalid API v1 key"), "got: {err}");

        assert!(parse_upload_reply("not json at all").is_err());
        assert!(parse_upload_reply("{}").is_err());

        // discord only renders https assets, so a plain-http url is a failure
        let insecure = r#"{"image":{"url":"http://iili.io/x.jpg"}}"#;
        assert!(parse_upload_reply(insecure).is_err());
    }

    #[test]
    fn cover_mime_follows_the_extension() {
        assert_eq!(cover_mime("C:/covers/a.png"), "image/png");
        assert_eq!(cover_mime("C:/covers/a.WEBP"), "image/webp");
        // unknown and extensionless paths fall back to jpeg
        assert_eq!(cover_mime("C:/covers/a.bin"), "image/jpeg");
        assert_eq!(cover_mime("C:/covers/a"), "image/jpeg");
    }

    #[test]
    fn shrink_cover_downscales_to_the_proxy_friendly_edge() {
        let wide = image::DynamicImage::new_rgb8(1200, 900);
        let mut png = Vec::new();
        wide.write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
            .expect("encode fixture");

        let small = shrink_cover(&png).expect("a valid png must shrink");
        let decoded = image::ImageReader::new(std::io::Cursor::new(&small))
            .with_guessed_format()
            .unwrap()
            .decode()
            .unwrap();
        assert!(decoded.width().max(decoded.height()) <= COVER_MAX_EDGE);
        assert!(small.len() < png.len());

        // undecodable bytes are uploaded as-is rather than dropped
        assert!(shrink_cover(b"definitely not an image").is_none());
    }

    /// Live round trip against the image host, excluded from CI because it needs
    /// the network. Run it to re-validate the host (or the baked-in key) after a
    /// broken-cover report:
    ///   cargo test --manifest-path src-tauri/Cargo.toml -- --ignored --nocapture
    #[tokio::test]
    #[ignore = "hits the network"]
    async fn live_upload_round_trip() {
        let cover = image::DynamicImage::new_rgb8(900, 900);
        let mut png = Vec::new();
        cover
            .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
            .expect("encode fixture");
        let jpeg = shrink_cover(&png).expect("shrink");

        let part = reqwest::multipart::Part::bytes(jpeg)
            .file_name("cover.jpg")
            .mime_str("image/jpeg")
            .unwrap();
        let form = reqwest::multipart::Form::new()
            .text("key", IMAGE_HOST_KEY)
            .text("action", "upload")
            .text("format", "json")
            .part("source", part);
        let resp = reqwest::Client::builder()
            .user_agent(USER_AGENT)
            .build()
            .unwrap()
            .post(IMAGE_HOST_API)
            .multipart(form)
            .send()
            .await
            .expect("upload");
        let status = resp.status();
        let body = resp.text().await.unwrap();
        assert!(status.is_success(), "HTTP {status}: {body}");
        let url = parse_upload_reply(&body).expect("reply carries an image url");
        println!("uploaded to {url}");

        // the url must be fetchable, otherwise discord's proxy cannot ingest it
        let check = reqwest::get(&url).await.expect("fetch back");
        assert!(check.status().is_success(), "origin served {}", check.status());
    }
}
