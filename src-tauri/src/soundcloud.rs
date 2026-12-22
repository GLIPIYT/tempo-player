use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use regex::Regex;
use reqwest::Client;
use serde_json::Value;
use tokio::sync::{Mutex, RwLock, Semaphore};

const SITE: &str = "https://soundcloud.com";
const API: &str = "https://api-v2.soundcloud.com";
const DESKTOP_UA: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36";
const STREAM_TTL: Duration = Duration::from_secs(20 * 60);
const WAVEFORM_TTL: Duration = Duration::from_secs(12 * 60 * 60);
const WAVEFORM_CACHE_MAX: usize = 128;
const MAX_WAVEFORM_BYTES: usize = 2 * 1024 * 1024;
const MAX_WAVEFORM_SAMPLES: usize = 512;
const MAX_WAVEFORM_IMAGE_WIDTH: u32 = 4096;
const MAX_WAVEFORM_IMAGE_HEIGHT: u32 = 512;

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScTrack {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub duration_ms: i64,
    pub artwork_url: Option<String>,
    /// The SoundCloud uploader's profile artwork. This is only copied into the
    /// local artist catalog when the track is explicitly saved or cached.
    #[serde(default)]
    pub artist_avatar_url: Option<String>,
    #[serde(default)]
    pub permalink_url: Option<String>,
    // sent by the SoundCloud API; the player's lightweight upsert omits them
    #[serde(default)]
    pub streamable: bool,
    #[serde(default)]
    pub has_progressive: bool,
    #[serde(default)]
    pub has_hls: bool,
    /// An explicit full-length encrypted variant can be attempted in the official browser player.
    /// This describes a transport, not a guarantee of account access.
    #[serde(default)]
    pub has_protected: bool,
    #[serde(default)]
    pub uploader_id: Option<String>,
    #[serde(default)]
    pub uploader_name: Option<String>,
    #[serde(default)]
    pub uploader_verified: bool,
    #[serde(default)]
    pub metadata_artist: Option<String>,
    #[serde(default)]
    pub genre: Option<String>,
    #[serde(default)]
    pub tags: Option<Vec<String>>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub bpm: Option<f64>,
    #[serde(default)]
    pub isrc: Option<String>,
}

// Keep the uploader picture separate from the artwork in provider metadata.
// Only a real uploaded avatar may substitute for an absent track cover.
pub(crate) fn uploaded_avatar(url: &str) -> bool {
    let Some((host, path)) = url.strip_prefix("https://").and_then(|s| s.split_once('/')) else {
        return false;
    };
    host.strip_prefix('i')
        .and_then(|s| s.strip_suffix(".sndcdn.com"))
        .is_some_and(|n| !n.is_empty() && n.bytes().all(|c| c.is_ascii_digit()))
        && path.starts_with("avatars-")
        && !path.contains('/')
}

impl ScTrack {
    pub(crate) fn cover_url(&self) -> Option<&str> {
        self.artwork_url.as_deref().map(str::trim).filter(|s| !s.is_empty())
            .or_else(|| self.artist_avatar_url.as_deref().filter(|url| uploaded_avatar(url)))
    }
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamInfo {
    pub url: String,
    pub format: String,
}

/// A browser-only track is deliberately not represented as a fake media URL.
#[derive(Debug, Clone)]
pub enum TrackStream {
    Clear(StreamInfo),
    Protected { duration: f64 },
}

fn client() -> &'static Client {
    static CLIENT: OnceLock<Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        Client::builder()
            .user_agent(DESKTOP_UA)
            .connect_timeout(Duration::from_secs(7))
            .timeout(Duration::from_secs(15))
            .build()
            .expect("reqwest client")
    })
}

fn waveform_client() -> &'static Client {
    static CLIENT: OnceLock<Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        Client::builder()
            .user_agent(DESKTOP_UA)
            .connect_timeout(Duration::from_secs(3))
            .timeout(Duration::from_secs(8))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("waveform HTTP client")
    })
}

fn request_failure(context: &str, error: reqwest::Error) -> String {
    if error.is_timeout() {
        let stage = if error.is_connect() { "connection" } else { "request" };
        format!("{context}: {stage} timed out")
    } else {
        // API and media query strings can contain client IDs and signed tokens.
        format!("{context}: {}", error.without_url())
    }
}

fn client_id_slot() -> &'static RwLock<Option<String>> {
    static SLOT: OnceLock<RwLock<Option<String>>> = OnceLock::new();
    SLOT.get_or_init(|| RwLock::new(None))
}

async fn fetch_client_id() -> Result<String, String> {
    let html = client()
        .get(SITE)
        .send()
        .await
        .map_err(|e| request_failure("SoundCloud unavailable", e))?
        .error_for_status()
        .map_err(|e| request_failure("SoundCloud page", e))?
        .text()
        .await
        .map_err(|e| request_failure("SoundCloud page", e))?;
    let re = Regex::new(r#""hydratable":"apiClient","data":\{"id":"([^"]+)""#).map_err(|e| e.to_string())?;
    let id = re
        .captures(&html)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string())
        .ok_or_else(|| "client_id not found in soundcloud html".to_string())?;
    *client_id_slot().write().await = Some(id.clone());
    Ok(id)
}

pub(crate) async fn get_client_id() -> Result<String, String> {
    if let Some(id) = client_id_slot().read().await.clone() {
        return Ok(id);
    }
    fetch_client_id().await
}

async fn get_json(url: &str) -> Result<Value, String> {
    let resp = client()
        .get(url)
        .send()
        .await
        .map_err(|e| request_failure("SoundCloud request failed", e))?;
    let status = resp.status();
    if status.is_client_error() {
        // The path is named so a failure says *which* endpoint refused, and the
        // query is dropped because it carries the client id.
        let path = url.split('?').next().unwrap_or(url);
        return Err(format!("SC_CLIENT_ERROR {} {path}", status.as_u16()));
    }
    resp.error_for_status()
        .map_err(|e| request_failure("SoundCloud API", e))?
        .json::<Value>()
        .await
        .map_err(|e| request_failure("SoundCloud invalid response", e))
}

async fn get_json_with_fresh_client(url: &str) -> Result<Value, String> {
    let cid = get_client_id().await?;
    match get_json(&format!("{url}{cid}")).await {
        Err(e) if e.starts_with("SC_CLIENT_ERROR 401 ") || e.starts_with("SC_CLIENT_ERROR 403 ") => {
            fetch_client_id().await?;
            get_json(&format!("{url}{}", get_client_id().await?)).await
        }
        other => other,
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum TranscodingProtocol {
    Progressive,
    Hls,
}

fn is_encrypted(t: &Value) -> bool {
    let protocol = t.pointer("/format/protocol").and_then(Value::as_str).unwrap_or_default();
    let url = t.get("url").and_then(Value::as_str).unwrap_or_default();
    let is_hls = protocol == "hls" || protocol.contains("hls") || url.to_ascii_lowercase().contains("/hls");
    if !is_hls {
        return false;
    }
    if protocol.contains("encrypted") || protocol.starts_with("ctr-") || protocol.starts_with("cbc-")
        || url.to_ascii_lowercase().contains("/encrypted-hls") {
        return true;
    }
    let preset = t.get("preset").and_then(|v| v.as_str()).unwrap_or_default();
    if preset.contains("encrypted") {
        return true;
    }
    if t.get("snipped").and_then(|v| v.as_bool()).unwrap_or(false) {
        return true;
    }
    let mime = t.pointer("/format/mime_type").and_then(|v| v.as_str()).unwrap_or_default();
    mime.contains("encrypted")
}

/// SoundCloud clients sometimes label the HLS URL as `http`; yt-dlp handles
/// the same API inconsistency by identifying the protocol from the stream URL.
fn transcoding_protocol(t: &Value) -> Option<TranscodingProtocol> {
    if t.get("snipped").and_then(Value::as_bool).unwrap_or(false) {
        return None;
    }
    let protocol = t.pointer("/format/protocol").and_then(Value::as_str).unwrap_or_default();
    if protocol == "progressive" {
        return Some(TranscodingProtocol::Progressive);
    }
    if is_encrypted(t) {
        return None;
    }
    let url = t.get("url").and_then(Value::as_str).unwrap_or_default();
    if protocol == "hls" || url.to_ascii_lowercase().contains("/hls") {
        Some(TranscodingProtocol::Hls)
    } else {
        None
    }
}

fn protected_track_duration(item: &Value) -> Option<f64> {
    let variants = item.pointer("/media/transcodings")?.as_array()?;
    if !variants.iter().any(|variant| {
        is_encrypted(variant) && !variant.get("snipped").and_then(Value::as_bool).unwrap_or(false)
    }) {
        return None;
    }
    item.get("full_duration").or_else(|| item.get("duration"))
        .and_then(Value::as_f64)
        .filter(|duration| duration.is_finite() && *duration > 0.0)
        .map(|duration| duration / 1000.0)
}

fn map_track(item: &Value) -> Option<ScTrack> {
    if item.get("kind").and_then(|k| k.as_str()) != Some("track") {
        return None;
    }
    let id = item.get("id").and_then(|v| v.as_i64())?.to_string();
    let title = item.get("title").and_then(|v| v.as_str())?.to_string();
    let artist = item
        .pointer("/user/username")
        .and_then(|v| v.as_str())
        .unwrap_or("Unknown")
        .to_string();
    let protected_duration = protected_track_duration(item);
    let duration_ms = protected_duration.map(|duration| (duration * 1000.0).round() as i64)
        .unwrap_or_else(|| item.get("duration").and_then(Value::as_i64).unwrap_or(0));
    let artwork_url = item.get("artwork_url").and_then(|v| v.as_str()).map(upscale_artwork);
    let artist_avatar_url = item
        .pointer("/user/avatar_url")
        .and_then(|v| v.as_str())
        .map(upscale_artwork);
    let permalink_url = item
        .get("permalink_url")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let streamable = item.get("streamable").and_then(|v| v.as_bool()).unwrap_or(false);
    let full_access = item.get("policy").and_then(Value::as_str) != Some("SNIP");
    let has_progressive = item
        .pointer("/media/transcodings")
        .and_then(|v| v.as_array())
        .map(|list| {
            list.iter().any(|t| transcoding_protocol(t) == Some(TranscodingProtocol::Progressive)
                && !t.get("snipped").and_then(Value::as_bool).unwrap_or(false))
        })
        .unwrap_or(false) && full_access;
    let has_hls = item
        .pointer("/media/transcodings")
        .and_then(|v| v.as_array())
        .map(|list| {
            list.iter()
                .any(|t| transcoding_protocol(t) == Some(TranscodingProtocol::Hls))
        })
        .unwrap_or(false) && full_access;
    if !streamable {
        return None;
    }
    Some(ScTrack {
        id,
        title,
        artist,
        duration_ms,
        artwork_url,
        artist_avatar_url,
        permalink_url,
        streamable,
        has_progressive,
        has_hls,
        has_protected: protected_duration.is_some(),
        uploader_id: item.pointer("/user/id").and_then(Value::as_i64).map(|id| id.to_string()),
        uploader_name: item.pointer("/user/username").and_then(Value::as_str).map(str::to_string),
        uploader_verified: item.pointer("/user/verified").and_then(Value::as_bool).unwrap_or(false),
        metadata_artist: item.get("metadata_artist").and_then(Value::as_str)
            .or_else(|| item.pointer("/publisher_metadata/artist").and_then(Value::as_str))
            .filter(|s| !s.trim().is_empty()).map(str::to_string),
        genre: item.get("genre").and_then(Value::as_str).map(str::to_string),
        tags: item.get("tag_list").and_then(Value::as_str).map(|tags| {
            Regex::new(r#""([^"]+)"|(\S+)"#).expect("tag regex").captures_iter(tags)
                .filter_map(|c| c.get(1).or_else(|| c.get(2)).map(|m| m.as_str().to_string()))
                .take(64).collect()
        }),
        description: item.get("description").and_then(Value::as_str).map(|s| s.chars().take(4096).collect()),
        bpm: item.get("bpm").and_then(Value::as_f64).filter(|bpm| *bpm > 0.0 && bpm.is_finite()),
        isrc: item.get("isrc").and_then(Value::as_str)
            .or_else(|| item.pointer("/publisher_metadata/isrc").and_then(Value::as_str)).map(str::to_string),
    })
}

/// SoundCloud hands back a 100px thumbnail by default; the 500px one is the
/// same URL with a different suffix.
fn upscale_artwork(url: &str) -> String {
    url.replace("-large.jpg", "-t500x500.jpg")
        .replace("-large.png", "-t500x500.png")
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScPlaylist {
    pub id: String,
    pub title: String,
    pub user: String,
    pub track_count: u32,
    pub duration_ms: i64,
    /// SoundCloud marks a release as `playlist_type: "album"`, which is the only
    /// way to tell an album from a playlist someone assembled by hand.
    pub is_album: bool,
    pub artwork_url: Option<String>,
    pub permalink_url: Option<String>,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScArtist {
    pub id: String,
    pub username: String,
    pub track_count: u32,
    pub avatar_url: Option<String>,
    pub permalink_url: Option<String>,
    pub verified: bool,
}

fn map_playlist(item: &Value) -> Option<ScPlaylist> {
    if item.get("kind").and_then(|k| k.as_str()) != Some("playlist") {
        return None;
    }
    let id = item.get("id").and_then(|v| v.as_i64())?.to_string();
    let title = item.get("title").and_then(|v| v.as_str())?.to_string();
    let user = item
        .pointer("/user/username")
        .and_then(|v| v.as_str())
        .unwrap_or("Unknown")
        .to_string();
    // More often than not a playlist has no artwork of its own; SoundCloud's
    // own UI falls back to the first track's, so this does too.
    let artwork_url = item
        .get("artwork_url")
        .and_then(|v| v.as_str())
        .or_else(|| item.pointer("/tracks/0/artwork_url").and_then(|v| v.as_str()))
        .map(upscale_artwork);
    Some(ScPlaylist {
        id,
        title,
        user,
        track_count: item.get("track_count").and_then(|v| v.as_u64()).unwrap_or(0) as u32,
        duration_ms: item.get("duration").and_then(|v| v.as_i64()).unwrap_or(0),
        is_album: item.get("playlist_type").and_then(|v| v.as_str()) == Some("album"),
        artwork_url,
        permalink_url: item
            .get("permalink_url")
            .and_then(|v| v.as_str())
            .map(str::to_string),
    })
}

fn map_artist(item: &Value) -> Option<ScArtist> {
    if item.get("kind").and_then(|k| k.as_str()) != Some("user") {
        return None;
    }
    let id = item.get("id").and_then(|v| v.as_i64())?.to_string();
    let username = item.get("username").and_then(|v| v.as_str())?.to_string();
    Some(ScArtist {
        id,
        username,
        track_count: item.get("track_count").and_then(|v| v.as_u64()).unwrap_or(0) as u32,
        avatar_url: item.get("avatar_url").and_then(|v| v.as_str()).map(upscale_artwork),
        permalink_url: item
            .get("permalink_url")
            .and_then(|v| v.as_str())
            .map(str::to_string),
        verified: item.get("verified").and_then(|v| v.as_bool()).unwrap_or(false),
    })
}

/// Every listing endpoint here answers with the same envelope: a `collection`
/// array of items of one kind. Mapping is passed in so the response is never
/// cloned just to outlive the borrow.
async fn collection_map<T>(
    path: &str,
    query: Option<&str>,
    limit: u32,
    offset: u32,
    map: fn(&Value) -> Option<T>,
) -> Result<Vec<T>, String> {
    let mut params = format!("limit={}&offset={}", limit.clamp(1, 200), offset);
    if let Some(q) = query {
        params = format!("q={}&{params}", queryencode(q));
    }
    let url = format!("{API}{path}?{params}&client_id=");
    let json = get_json_with_fresh_client(&url).await?;
    let collection = json
        .get("collection")
        .and_then(|v| v.as_array())
        .ok_or_else(|| "unexpected listing response".to_string())?;
    Ok(collection.iter().filter_map(map).collect())
}

/// The per-kind endpoints rather than the mixed `/search`, so `limit` is a
/// count of the thing that was asked for rather than a share of a mixture.
pub async fn search_tracks(query: &str, limit: u32, offset: u32) -> Result<Vec<ScTrack>, String> {
    collection_map("/search/tracks", Some(query), limit, offset, map_track).await
}

/// Cold start only. Rank public results by their actual play counts. This
/// isn't a global chart, and a client can omit counts for individual tracks.
pub async fn popular_tracks(query: &str) -> Result<Vec<ScTrack>, String> {
    let mut tracks = collection_map("/search/tracks", Some(query), 60, 0, |item| {
        let track = map_track(item)?;
        if !(track.has_progressive || track.has_hls)
            || !(45_000..=540_000).contains(&track.duration_ms) {
            return None;
        }
        let plays = item.get("playback_count").and_then(Value::as_u64).unwrap_or(0);
        let likes = item.get("likes_count").and_then(Value::as_u64).unwrap_or(0);
        Some(((plays, likes), track))
    }).await?;
    tracks.sort_by_key(|row| std::cmp::Reverse(row.0));
    Ok(tracks.into_iter().take(32).map(|(_, track)| track).collect())
}

pub async fn search_playlists(query: &str, limit: u32, offset: u32) -> Result<Vec<ScPlaylist>, String> {
    collection_map("/search/playlists", Some(query), limit, offset, map_playlist).await
}

pub async fn search_artists(query: &str, limit: u32, offset: u32) -> Result<Vec<ScArtist>, String> {
    collection_map("/search/users", Some(query), limit, offset, map_artist).await
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScRelatedPage {
    pub tracks: Vec<ScTrack>,
    pub next_cursor: Option<String>,
    pub source: String,
    pub retry_at: Option<i64>,
    pub error: Option<String>,
    #[serde(default)]
    pub status: Option<u16>,
    #[serde(default)]
    pub failed_endpoint: Option<String>,
}

#[derive(Default)]
struct RecommendationBudget {
    last_start: Option<Instant>,
    retry_at: i64,
    failures: usize,
}
fn recommendation_budget() -> &'static Mutex<RecommendationBudget> {
    static BUDGET: OnceLock<Mutex<RecommendationBudget>> = OnceLock::new();
    BUDGET.get_or_init(|| Mutex::new(RecommendationBudget::default()))
}
fn recommendation_slots() -> &'static Semaphore {
    static SLOTS: OnceLock<Semaphore> = OnceLock::new();
    SLOTS.get_or_init(|| Semaphore::new(2))
}
fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64).unwrap_or(0)
}
struct RecommendationFailure {
    error: String,
    retry_at: Option<i64>,
    status: Option<u16>,
    endpoint: Option<String>,
}
impl RecommendationFailure {
    fn new(error: impl Into<String>) -> Self {
        Self { error: error.into(), retry_at: None, status: None, endpoint: None }
    }
}
fn recommendation_endpoint(url: &reqwest::Url) -> String {
    let path = url.path();
    if url.host_str() == Some("soundcloud.com") {
        "client-id".into()
    } else if url.host_str() == Some("api-v2.soundcloud.com") && path == "/search/tracks"
        && url.query_pairs().any(|(key, _)| key == "filter.genre_or_tag") {
        "genre-search".into()
    } else if path == "/search/tracks" {
        "search".into()
    } else if path == "/tracks" {
        "track-hydration".into()
    } else if path.starts_with("/tracks/") && path.ends_with("/related") {
        "related".into()
    } else if path.starts_with("/system-playlists/track-stations:") {
        "station".into()
    } else {
        "other".into()
    }
}

fn normalize_genre_tag(value: &str) -> String {
    let value = value.trim().to_lowercase();
    let value = value.trim_start_matches('#').trim();
    let value = value.strip_prefix("genre:").unwrap_or(value).trim();
    value.trim_start_matches('#').trim().to_string()
}

fn matches_genre(track: &ScTrack, genre: &str) -> bool {
    let expected = normalize_genre_tag(genre);
    if expected.is_empty() { return false; }
    track.genre.as_deref().is_some_and(|value| normalize_genre_tag(value) == expected)
        || track.tags.as_ref().is_some_and(|tags| tags.iter().any(|value| normalize_genre_tag(value) == expected))
}

fn genre_search_url(genre: &str, limit: u32) -> reqwest::Url {
    let mut url = reqwest::Url::parse(&format!("{API}/search/tracks")).expect("genre search URL");
    url.query_pairs_mut().append_pair("q", genre)
        .append_pair("access", "playable")
        .append_pair("limit", &limit.clamp(1, 50).to_string())
        .append_pair("linked_partitioning", "true");
    url
}

fn cached_genre_page(data: serde_json::Value) -> Option<ScRelatedPage> {
    let page = serde_json::from_value::<ScRelatedPage>(data).ok()?;
    (page.source == "genre" && page.error.is_none() && page.retry_at.is_none()
        && (!page.tracks.is_empty() || page.next_cursor.is_some()))
        .then_some(page)
}

fn genre_recommendation_cursor(raw: &str, genre: &str) -> Result<reqwest::Url, String> {
    if raw.len() > 2048 { return Err("Oversized SoundCloud cursor".into()); }
    let mut url = reqwest::Url::parse(raw).map_err(|_| "Invalid SoundCloud cursor")?;
    if url.scheme() != "https" || url.host_str() != Some("api-v2.soundcloud.com")
        || url.port().is_some() || !url.username().is_empty() || url.password().is_some()
        || url.fragment().is_some() || url.path() != "/search/tracks" {
        return Err("Unexpected SoundCloud genre cursor endpoint".into());
    }
    let mut pairs = Vec::new();
    let mut keys = HashSet::new();
    let mut saw_query = false;
    for (key, value) in url.query_pairs() {
        if key == "client_id" { continue; }
        if !matches!(key.as_ref(), "q" | "filter.genre_or_tag" | "access" | "limit" | "linked_partitioning" | "offset" | "cursor" | "query_urn")
            || !keys.insert(key.to_string()) {
            return Err("Unexpected SoundCloud genre cursor parameter".into());
        }
        match key.as_ref() {
            "q" if value.eq_ignore_ascii_case(genre) => saw_query = true,
            "q" => return Err("SoundCloud genre cursor query changed".into()),
            "filter.genre_or_tag" if value.eq_ignore_ascii_case(genre) => {},
            "filter.genre_or_tag" => return Err("SoundCloud genre cursor filter changed".into()),
            "access" if value == "playable" => {},
            "access" => return Err("SoundCloud genre cursor access changed".into()),
            "limit" if value.parse::<u32>().is_ok_and(|limit| (1..=50).contains(&limit)) => {},
            "limit" => return Err("Invalid SoundCloud genre cursor limit".into()),
            "linked_partitioning" if value == "true" || value == "1" => {},
            "linked_partitioning" => return Err("Invalid SoundCloud genre cursor pagination".into()),
            "offset" | "cursor" if !value.is_empty() && value.len() <= 1024 => {},
            "offset" | "cursor" => return Err("Invalid SoundCloud genre cursor position".into()),
            "query_urn" if !value.is_empty() && value.len() <= 512 => {},
            "query_urn" => return Err("Invalid SoundCloud genre query identity".into()),
            _ => unreachable!(),
        }
        pairs.push((key.into_owned(), value.into_owned()));
    }
    if !saw_query { return Err("SoundCloud genre cursor query is missing".into()); }
    pairs.sort();
    url.set_query(None);
    url.query_pairs_mut().extend_pairs(pairs);
    Ok(url)
}

fn genre_page_next_cursor(value: &Value, current_url: &reqwest::Url, genre: &str) -> Result<Option<String>, String> {
    let Some(raw) = value.get("next_href").and_then(Value::as_str).filter(|value| !value.trim().is_empty()) else {
        return Ok(None);
    };
    let next = genre_recommendation_cursor(raw, genre)?;
    let current = genre_recommendation_cursor(current_url.as_str(), genre)?;
    if next == current { return Err("SoundCloud genre cursor loop".into()); }
    Ok(Some(next.to_string()))
}

async fn genre_search_tracks(
    genre: &str, cursor: Option<&str>, limit: u32,
) -> Result<(Vec<ScTrack>, Option<String>), RecommendationFailure> {
    let requested_url = cursor
        .map(|cursor| genre_recommendation_cursor(cursor, genre).map_err(RecommendationFailure::new))
        .transpose()?
        .unwrap_or_else(|| genre_search_url(genre, limit));
    let value = recommendation_json(requested_url.clone()).await?;
    // Search by text to discover candidates, then enforce exact genre metadata
    // locally. SoundCloud's provider-side genre filter hides many tagged tracks.
    let tracks: Vec<_> = tracks_from_response(&value).into_iter()
        .filter(|track| matches_genre(track, genre)).take(limit as usize).collect();
    let next = genre_page_next_cursor(&value, &requested_url, genre)
        .map_err(RecommendationFailure::new)?;
    Ok((tracks, next))
}
fn server_retry_at(headers: &reqwest::header::HeaderMap, now: i64) -> Option<i64> {
    let retry = headers.get(reqwest::header::RETRY_AFTER).and_then(|v| v.to_str().ok())
        .and_then(|v| {
            v.trim().parse::<f64>().ok().filter(|s| s.is_finite() && *s >= 0.0)
                .map(|s| now.saturating_add((s * 1000.0) as i64))
                .or_else(|| chrono::DateTime::parse_from_rfc2822(v).ok().map(|d| d.timestamp_millis()))
        });
    let reset = ["x-ratelimit-reset", "ratelimit-reset", "x-rate-limit-reset"]
        .iter().filter_map(|name| headers.get(*name)?.to_str().ok()?.parse::<f64>().ok())
        .filter(|s| s.is_finite() && *s >= 0.0)
        .map(|s| {
            if s >= 1_000_000_000_000.0 { s as i64 }
            else if s >= 1_000_000_000.0 { (s * 1000.0) as i64 }
            else { now.saturating_add((s * 1000.0) as i64) }
        }).max();
    retry.into_iter().chain(reset).filter(|at| *at > now).max()
}

/// Recommendation traffic alone shares both limits, including auth and stub hydration.
async fn recommendation_body(url: &reqwest::Url) -> Result<String, RecommendationFailure> {
    let _permit = recommendation_slots().acquire().await
        .map_err(|_| RecommendationFailure::new("Recommendation request gate closed"))?;
    loop {
        let wait = {
            let mut budget = recommendation_budget().lock().await;
            if budget.retry_at > now_ms() {
                return Err(RecommendationFailure { error: "SoundCloud cooldown".into(), retry_at: Some(budget.retry_at), status: Some(429), endpoint: Some(recommendation_endpoint(url)) });
            }
            let wait = budget.last_start.map(|last| Duration::from_millis(800).saturating_sub(last.elapsed()))
                .unwrap_or_default();
            if wait.is_zero() {
                budget.last_start = Some(Instant::now());
                break;
            }
            wait
        };
        // A 429 response can publish cooldown while this request waits for spacing.
        // Reacquire and recheck both cooldown and the latest reservation on wake.
        tokio::time::sleep(wait).await;
    }
    // Never follow provider redirects to a different endpoint/host with credentials.
    static CLIENT: OnceLock<Client> = OnceLock::new();
    let response = CLIENT.get_or_init(|| Client::builder().user_agent(DESKTOP_UA)
        .connect_timeout(Duration::from_secs(7))
        .timeout(Duration::from_secs(15)).redirect(reqwest::redirect::Policy::none())
        .build().expect("recommendation HTTP client"))
        .get(url.clone()).send().await
        .map_err(|error| RecommendationFailure::new(request_failure("SoundCloud recommendation request failed", error)))?;
    let status = response.status();
    if status.as_u16() == 429 {
        let now = now_ms();
        let mut budget = recommendation_budget().lock().await;
        let base = [30_000_i64, 60_000, 120_000, 300_000][budget.failures.min(3)];
        budget.failures = budget.failures.saturating_add(1);
        let jittered = base + (now % 401 - 200) * base / 1000;
        budget.retry_at = budget.retry_at.max(server_retry_at(response.headers(), now).unwrap_or(now + jittered));
        return Err(RecommendationFailure { error: "SoundCloud rate limit".into(), retry_at: Some(budget.retry_at), status: Some(429), endpoint: Some(recommendation_endpoint(url)) });
    }
    if !status.is_success() {
        let endpoint = recommendation_endpoint(url);
        return Err(RecommendationFailure {
            error: format!("SoundCloud recommendation HTTP {} at {} endpoint", status.as_u16(), endpoint),
            retry_at: None, status: Some(status.as_u16()), endpoint: Some(endpoint),
        });
    }
    let mut bytes = Vec::new();
    let mut stream = response.bytes_stream();
    while let Some(part) = stream.next().await {
        let part = part.map_err(|_| RecommendationFailure::new("SoundCloud response interrupted"))?;
        if bytes.len() + part.len() > 2 * 1024 * 1024 {
            return Err(RecommendationFailure::new("SoundCloud response exceeds 2 MiB"));
        }
        bytes.extend_from_slice(&part);
    }
    recommendation_budget().lock().await.failures = 0;
    String::from_utf8(bytes).map_err(|_| RecommendationFailure::new("Invalid SoundCloud response encoding"))
}

async fn recommendation_client_id(refresh: bool) -> Result<String, RecommendationFailure> {
    static AUTH: OnceLock<Mutex<()>> = OnceLock::new();
    let _guard = AUTH.get_or_init(|| Mutex::new(())).lock().await;
    if !refresh {
        if let Some(id) = client_id_slot().read().await.clone() { return Ok(id); }
    }
    let html = recommendation_body(&reqwest::Url::parse(SITE).expect("site URL")).await?;
    let re = Regex::new(r#""hydratable":"apiClient","data":\{"id":"([^"]+)""#).expect("client regex");
    let id = re.captures(&html).and_then(|c| c.get(1)).map(|m| m.as_str().to_string())
        .ok_or_else(|| RecommendationFailure::new("SoundCloud web client ID unavailable"))?;
    *client_id_slot().write().await = Some(id.clone());
    Ok(id)
}
async fn recommendation_json(mut url: reqwest::Url) -> Result<Value, RecommendationFailure> {
    let cid = recommendation_client_id(false).await?;
    url.query_pairs_mut().append_pair("client_id", &cid);
    let body = match recommendation_body(&url).await {
        Err(failure) if matches!(failure.status, Some(401 | 403)) => {
            let fresh = recommendation_client_id(true).await?;
            let pairs: Vec<_> = url.query_pairs().filter(|(k, _)| k != "client_id")
                .map(|(k, v)| (k.into_owned(), v.into_owned())).collect();
            url.set_query(None);
            url.query_pairs_mut().extend_pairs(pairs).append_pair("client_id", &fresh);
            recommendation_body(&url).await?
        }
        other => other?,
    };
    serde_json::from_str(&body).map_err(|_| RecommendationFailure::new("Invalid SoundCloud recommendation JSON"))
}

fn recommendation_cursor(raw: &str, expected_path: &str) -> Result<reqwest::Url, String> {
    if raw.len() > 2048 { return Err("Oversized SoundCloud cursor".into()); }
    let mut url = reqwest::Url::parse(raw).map_err(|_| "Invalid SoundCloud cursor")?;
    if url.scheme() != "https" || url.host_str() != Some("api-v2.soundcloud.com")
        || url.port().is_some() || !url.username().is_empty() || url.password().is_some()
        || url.fragment().is_some() || url.path() != expected_path {
        return Err("Unexpected SoundCloud cursor endpoint".into());
    }
    let mut pairs = Vec::new();
    let mut keys = HashSet::new();
    for (key, value) in url.query_pairs() {
        if key == "client_id" { continue; }
        if !matches!(key.as_ref(), "cursor" | "offset" | "limit" | "linked_partitioning" | "tempo_station_offset")
            || !keys.insert(key.to_string()) {
            return Err("Unexpected SoundCloud cursor parameter".into());
        }
        pairs.push((key.into_owned(), value.into_owned()));
    }
    pairs.sort();
    url.set_query(None);
    if !pairs.is_empty() { url.query_pairs_mut().extend_pairs(pairs); }
    Ok(url)
}

#[tauri::command]
pub async fn sc_recommendation_search(
    state: tauri::State<'_, crate::commands::AppState>, query: String, limit: u32,
) -> Result<ScRelatedPage, String> {
    if query.trim().is_empty() || query.len() > 1024 {return Err("Invalid recommendation search query".into());}
    let saved=state.db.get_app_setting("recommendation_provider_retry_at")?
        .and_then(|value|value.parse::<i64>().ok()).unwrap_or(0);
    if saved>now_ms() {
        return Ok(ScRelatedPage{tracks:Vec::new(),next_cursor:None,source:"related".into(),retry_at:Some(saved),error:Some("SoundCloud cooldown".into()),status:Some(429),failed_endpoint:None});
    }
    let mut url=reqwest::Url::parse(&format!("{API}/search/tracks")).expect("search URL");
    url.query_pairs_mut().append_pair("q",query.trim()).append_pair("limit",&limit.clamp(1,20).to_string());
    let mut result=ScRelatedPage{tracks:Vec::new(),next_cursor:None,source:"related".into(),retry_at:None,error:None,status:None,failed_endpoint:None};
    match recommendation_json(url).await {
        Ok(value)=>match value.get("collection").and_then(Value::as_array) {
            Some(items)=>result.tracks=items.iter().take(limit.clamp(1,20) as usize).filter_map(map_track).collect(),
            None=>result.error=Some("Unexpected recommendation search response".into()),
        },
        Err(failure)=>{result.retry_at=failure.retry_at;result.status=failure.status;result.failed_endpoint=failure.endpoint;result.error=Some(failure.error);}
    }
    if let Some(retry_at)=result.retry_at {state.db.set_app_setting("recommendation_provider_retry_at",&retry_at.to_string())?;}
    Ok(result)
}

/// Fetches genre-search pages independently from personalized recommendation
/// state. Exact track genre metadata is checked before results reach the shelf.
#[tauri::command]
pub async fn sc_recommendation_genre_search(
    state: tauri::State<'_, crate::commands::AppState>, genre: String, cursor: Option<String>, limit: u32,
) -> Result<ScRelatedPage, String> {
    let genre = genre.trim();
    if genre.is_empty() || genre.len() > 96 || genre.chars().any(char::is_control) {
        return Err("Invalid SoundCloud genre".into());
    }
    let limit = limit.clamp(1, 50);
    let cache_key = format!("sc-genre:v6:{}:{limit}:{}", genre.to_lowercase(), cursor.as_deref().unwrap_or("first"));
    if let Some(cached) = crate::recommendation_store::page(&state.db, &cache_key)? {
        if let Some(page) = cached_genre_page(cached.data) {
            if page.next_cursor.as_deref().is_none_or(|next| genre_recommendation_cursor(next, genre).is_ok()) {
                return Ok(page);
            }
        }
    }
    let saved = state.db.get_app_setting("recommendation_provider_retry_at")?
        .and_then(|value| value.parse::<i64>().ok()).unwrap_or(0);
    if saved > now_ms() {
        return Ok(ScRelatedPage { tracks: Vec::new(), next_cursor: None, source: "genre".into(),
            retry_at: Some(saved), error: Some("SoundCloud cooldown".into()), status: Some(429), failed_endpoint: None });
    }
    let mut result = ScRelatedPage { tracks: Vec::new(), next_cursor: None, source: "genre".into(),
        retry_at: None, error: None, status: None, failed_endpoint: None };
    match genre_search_tracks(genre, cursor.as_deref(), limit).await {
        Ok((tracks, next_cursor)) => {
            result.tracks = tracks;
            result.next_cursor = next_cursor;
        }
        Err(failure) => {
            result.retry_at = failure.retry_at;
            result.status = failure.status;
            result.failed_endpoint = failure.endpoint;
            result.error = Some(failure.error);
        }
    }
    if let Some(retry_at) = result.retry_at {
        state.db.set_app_setting("recommendation_provider_retry_at", &retry_at.to_string())?;
    }
    if result.error.is_none() && (!result.tracks.is_empty() || result.next_cursor.is_some()) {
        crate::recommendation_store::save_page(&state.db, crate::recommendation_store::ProviderPage {
            key: cache_key, fetched_at: now_ms(), data: serde_json::to_value(&result).map_err(|e| e.to_string())?,
        })?;
    }
    Ok(result)
}

#[tauri::command]
pub async fn sc_recommendation_page(
    state: tauri::State<'_, crate::commands::AppState>, seed_id: String,
    cursor: Option<String>, limit: u32, source: String,
) -> Result<ScRelatedPage, String> {
    let saved=state.db.get_app_setting("recommendation_provider_retry_at")?
        .and_then(|value|value.parse::<i64>().ok()).unwrap_or(0);
    if saved>now_ms() {
        return Ok(ScRelatedPage{tracks:Vec::new(),next_cursor:None,source:source.clone(),retry_at:Some(saved),error:Some("SoundCloud cooldown".into()),status:Some(429),failed_endpoint:None});
    }
    if seed_id.is_empty() || seed_id.len() > 32 || !seed_id.bytes().all(|b| b.is_ascii_digit()) {
        return Err("Invalid SoundCloud recommendation seed".into());
    }
    let path = match source.as_str() {
        "related" => format!("/tracks/{seed_id}/related"),
        "station" => format!("/system-playlists/track-stations:{seed_id}"),
        _ => return Err("Invalid recommendation source".into()),
    };
    let limit = limit.clamp(1, 50);
    // Match the previously working api-v2 request shape; the endpoint returns
    // next_href when pagination is available, while stations use our own offset.
    let initial = format!("{API}{path}?limit={limit}");
    let url = recommendation_cursor(cursor.as_deref().unwrap_or(&initial), &path)?;
    let station_offset = url.query_pairs().find(|(k, _)| k == "tempo_station_offset")
        .map(|(_, v)| v.parse::<usize>().map_err(|_| "Invalid station slice cursor"))
        .transpose()?.unwrap_or(0);
    if station_offset > 5000 || (source == "related" && station_offset != 0) {
        return Err("Invalid station slice cursor".into());
    }
    let cache_key = format!("sc-page:v2:{source}:{seed_id}:{limit}:{url}");
    if let Some(cached) = crate::recommendation_store::page(&state.db, &cache_key)? {
        if let Ok(page) = serde_json::from_value::<ScRelatedPage>(cached.data) {
            if page.error.is_none() && page.retry_at.is_none() && page.source == source
                && page.next_cursor.as_ref().is_none_or(|next| recommendation_cursor(next, &path).is_ok()) {
                return Ok(page);
            }
        }
    }
    let mut result = ScRelatedPage { tracks: Vec::new(), next_cursor: None, source: source.clone(), retry_at: None, error: None, status: None, failed_endpoint: None };
    let mut request = url.clone();
    let pairs: Vec<_> = request.query_pairs().filter(|(k, _)| k != "tempo_station_offset")
        .map(|(k, v)| (k.into_owned(), v.into_owned())).collect();
    request.set_query(None);
    request.query_pairs_mut().extend_pairs(pairs);
    let value = match recommendation_json(request).await {
        Ok(value) => value,
        Err(failure) => {
            result.retry_at = failure.retry_at; result.status = failure.status;
            result.failed_endpoint = failure.endpoint; result.error = Some(failure.error);
            if let Some(retry_at)=result.retry_at {state.db.set_app_setting("recommendation_provider_retry_at",&retry_at.to_string())?;}
            return Ok(result);
        }
    };
    let Some(entries) = value.get("collection").or_else(|| value.get("tracks")).and_then(Value::as_array) else {
        result.error = Some("Unexpected SoundCloud recommendation response".into());
        return Ok(result);
    };
    // Station offset is our slicing cursor, not a claimed provider paging parameter.
    let items: Vec<_> = if source == "station" {
        entries.iter().take(5000).skip(station_offset).take(limit as usize).collect()
    } else { entries.iter().take(limit as usize).collect() };
    let mut ordered = Vec::new();
    let mut tracks = HashMap::new();
    let mut stubs = Vec::new();
    for item in items {
        let Some(id) = item.get("id").and_then(Value::as_i64).filter(|id| *id > 0).map(|id| id.to_string()) else { continue; };
        if ordered.contains(&id) { continue; }
        ordered.push(id.clone());
        if let Some(track) = map_track(item) { tracks.insert(id, track); }
        else if item.get("title").is_none() { stubs.push(id); }
    }
    // One batch of at most fifty; no unbounded single-track retry waterfall.
    if !stubs.is_empty() {
        let mut batch = reqwest::Url::parse(&format!("{API}/tracks")).expect("batch URL");
        batch.query_pairs_mut().append_pair("ids", &stubs.join(","));
        match recommendation_json(batch).await {
            Ok(value) => {
                if let Some(items) = value.as_array() {
                    for track in items.iter().filter_map(map_track) {
                        if stubs.contains(&track.id) { tracks.insert(track.id.clone(), track); }
                    }
                } else { result.error = Some("Unexpected SoundCloud stub response".into()); }
            }
            Err(failure) => {
                result.retry_at = failure.retry_at; result.status = failure.status;
                result.failed_endpoint = failure.endpoint; result.error = Some(failure.error);
                if let Some(retry_at)=result.retry_at {state.db.set_app_setting("recommendation_provider_retry_at",&retry_at.to_string())?;}
            }
        }
    }
    result.tracks = ordered.into_iter().filter_map(|id| tracks.remove(&id))
        .filter(|track| track.id != seed_id && (track.has_progressive || track.has_hls || track.has_protected)).collect();
    if source == "station" && station_offset + (limit as usize) < entries.len().min(5000) {
        let mut next = url.clone();
        let pairs: Vec<_> = next.query_pairs().filter(|(k, _)| k != "tempo_station_offset")
            .map(|(k, v)| (k.into_owned(), v.into_owned())).collect();
        next.set_query(None);
        next.query_pairs_mut().extend_pairs(pairs).append_pair("tempo_station_offset", &(station_offset + limit as usize).to_string());
        result.next_cursor = Some(recommendation_cursor(next.as_str(), &path)?.to_string());
    } else if let Some(next) = value.get("next_href").and_then(Value::as_str) {
        match recommendation_cursor(next, &path) {
            Ok(next) if next != url => result.next_cursor = Some(next.to_string()),
            Ok(_) => result.error = Some("SoundCloud cursor loop".into()),
            Err(error) => result.error = Some(error),
        }
    }
    // Cached continuation edges detect A -> B -> A without requesting A again.
    let mut visited = HashSet::from([url.to_string()]);
    let mut next = result.next_cursor.clone();
    for _ in 0..200 {
        let Some(cursor) = next else { break; };
        if !visited.insert(cursor.clone()) {
            result.error = Some("SoundCloud cursor loop".into());
            break;
        }
        let key = format!("sc-page:v2:{source}:{seed_id}:{limit}:{cursor}");
        next = crate::recommendation_store::page(&state.db, &key)?
            .and_then(|page| serde_json::from_value::<ScRelatedPage>(page.data).ok())
            .and_then(|page| page.next_cursor);
    }
    if result.error.is_none() {
        crate::recommendation_store::save_page(&state.db, crate::recommendation_store::ProviderPage {
            key: cache_key, fetched_at: now_ms(), data: serde_json::to_value(&result).map_err(|e| e.to_string())?,
        })?;
    } else {
        // A hydration failure must retry the same page, never skip unresolved uploads.
        result.next_cursor = None;
    }
    Ok(result)
}

fn tracks_from_response(value: &Value) -> Vec<ScTrack> {
    value
        .get("collection")
        .or_else(|| value.get("tracks"))
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(map_track)
                .filter(|track| track.has_progressive || track.has_hls || track.has_protected)
                .collect()
        })
        .unwrap_or_default()
}

async fn related_for_seed(track_id: &str, limit: u32) -> Result<Vec<ScTrack>, String> {
    if track_id.is_empty() || !track_id.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err("invalid SoundCloud seed track id".to_string());
    }

    let related_url = reqwest::Url::parse(&format!("{API}/tracks/{track_id}/related?limit={limit}"))
        .map_err(|e| e.to_string())?;
    let primary_error = match recommendation_json(related_url).await {
        Ok(json) => {
            let tracks: Vec<_> = tracks_from_response(&json)
                .into_iter()
                .filter(|track| track.id != track_id)
                .collect();
            if !tracks.is_empty() {
                return Ok(tracks);
            }
            "SoundCloud returned no playable related tracks".to_string()
        }
        Err(error) => {
            if error.retry_at.is_some() { return Err(error.error); }
            error.error
        },
    };

    // Track stations provide a second SoundCloud-generated source when the
    // related endpoint is empty or unavailable for a seed.
    let station_url = reqwest::Url::parse(&format!("{API}/system-playlists/track-stations:{track_id}"))
        .map_err(|e| e.to_string())?;
    match recommendation_json(station_url).await {
        Ok(json) => {
            let tracks: Vec<_> = tracks_from_response(&json)
                .into_iter()
                .filter(|track| track.id != track_id)
                .collect();
            if tracks.is_empty() {
                Err(format!("{primary_error}; station returned no playable tracks"))
            } else {
                Ok(tracks)
            }
        }
        Err(error) => Err(format!("{primary_error}; station fallback failed: {}", error.error)),
    }
}

/// Recommendations stay anchored to the user's own listening history: the
/// caller chooses a small random batch of SoundCloud track ids from its top
/// tracks and this function asks SoundCloud for related/station tracks.
pub async fn related_tracks(track_ids: &[String], limit: u32) -> Result<Vec<ScTrack>, String> {
    let mut seen_seeds = HashSet::new();
    let seeds: Vec<String> = track_ids
        .iter()
        .filter(|id| !id.is_empty() && id.bytes().all(|byte| byte.is_ascii_digit()))
        .filter(|id| seen_seeds.insert((*id).clone()))
        .take(3)
        .cloned()
        .collect();
    if seeds.is_empty() {
        return Err("no valid SoundCloud recommendation seeds".to_string());
    }

    // Resolve once before fanning out so a cold start does not fetch the
    // SoundCloud homepage separately for each seed request.
    recommendation_client_id(false).await.map_err(|e| e.error)?;
    let per_seed = limit.clamp(1, 24);
    let responses = futures_util::stream::iter(seeds.clone())
        .map(|seed| async move {
            let response = related_for_seed(&seed, per_seed).await;
            (seed, response)
        })
        .buffer_unordered(3)
        .collect::<Vec<_>>()
        .await;

    let seed_ids: HashSet<&str> = seeds.iter().map(String::as_str).collect();
    let mut seen_tracks = HashSet::new();
    let mut tracks = Vec::new();
    let mut last_error = None;
    for (_, response) in responses {
        match response {
            Ok(items) => {
                for track in items {
                    if seed_ids.contains(track.id.as_str()) || !seen_tracks.insert(track.id.clone()) {
                        continue;
                    }
                    tracks.push(track);
                    if tracks.len() >= limit.clamp(1, 24) as usize {
                        return Ok(tracks);
                    }
                }
            }
            Err(error) => last_error = Some(error),
        }
    }
    if tracks.is_empty() {
        if let Some(error) = last_error {
            return Err(error);
        }
    }
    Ok(tracks)
}

pub async fn get_user(id: &str) -> Result<ScArtist, String> {
    let json = get_json_with_fresh_client(&format!("{API}/users/{id}?client_id=")).await?;
    map_artist(&json).ok_or_else(|| "that is not a SoundCloud user".to_string())
}

pub async fn user_tracks(id: &str, limit: u32, offset: u32) -> Result<Vec<ScTrack>, String> {
    collection_map(&format!("/users/{id}/tracks"), None, limit, offset, map_track).await
}

/// A user's playlists, which is where SoundCloud keeps their releases too -
/// `/users/{id}/playlists` returns both, split by `playlist_type`.
pub async fn user_playlists(id: &str, limit: u32, offset: u32) -> Result<Vec<ScPlaylist>, String> {
    collection_map(&format!("/users/{id}/playlists"), None, limit, offset, map_playlist).await
}

/// Resolves track stubs by id.
///
/// SoundCloud hands back most of a large playlist's tracks as *stubs* - objects
/// carrying nothing but an `id`. They are resolved in batches through
/// `/tracks?ids=`, fifty at a time, which is what SoundCloud's own client does.
/// Without this only the handful of entries that happened to arrive fully
/// formed survive, which is why a forty track playlist loaded as five.
async fn resolve_track_stubs(ids: Vec<String>) -> Vec<ScTrack> {
    const CHUNK: usize = 50;
    let mut out = Vec::new();
    for chunk in ids.chunks(CHUNK) {
        let url = format!("{API}/tracks?ids={}&client_id=", chunk.join(","));
        match get_json_with_fresh_client(&url).await {
            Ok(json) => {
                // the batch endpoint answers with a bare array, not an envelope
                if let Some(list) = json.as_array() {
                    out.extend(list.iter().filter_map(map_track));
                }
            }
            Err(_) => {
                // One at a time as a last resort, and capped: a failing batch
                // should degrade into a short playlist, not hundreds of calls.
                for id in chunk.iter().take(20) {
                    let single = format!("{API}/tracks/{id}?client_id=");
                    if let Ok(one) = get_json_with_fresh_client(&single).await {
                        if let Some(track) = map_track(&one) {
                            out.push(track);
                        }
                    }
                }
            }
        }
    }
    out
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScPlaylistDetail {
    pub playlist: ScPlaylist,
    pub tracks: Vec<ScTrack>,
}

pub async fn get_playlist(id: &str) -> Result<ScPlaylistDetail, String> {
    let json = get_json_with_fresh_client(&format!("{API}/playlists/{id}?client_id=")).await?;
    let playlist = map_playlist(&json).ok_or_else(|| "that is not a SoundCloud playlist".to_string())?;

    // The `tracks` array is in playlist order and mixes fully formed tracks with
    // stubs, so the order is kept as a list of ids and the tracks are filled in
    // from whichever source has them. Concatenating the two lists instead would
    // lose the order, which for an album is the whole point.
    let empty = Vec::new();
    let entries = json.get("tracks").and_then(|v| v.as_array()).unwrap_or(&empty);
    let mut order: Vec<String> = Vec::new();
    let mut known: HashMap<String, ScTrack> = HashMap::new();
    let mut stubs: Vec<String> = Vec::new();
    for item in entries {
        let Some(raw) = item.get("id").and_then(|v| v.as_i64()) else {
            continue;
        };
        let track_id = raw.to_string();
        order.push(track_id.clone());
        if item.get("title").is_none() {
            // a stub: nothing but an id
            stubs.push(track_id);
        } else if let Some(track) = map_track(item) {
            known.insert(track_id, track);
        }
    }
    if !stubs.is_empty() {
        for track in resolve_track_stubs(stubs).await {
            known.insert(track.id.clone(), track);
        }
    }

    let tracks: Vec<ScTrack> = order.into_iter().filter_map(|tid| known.remove(&tid)).collect();
    Ok(ScPlaylistDetail { playlist, tracks })
}

/// An artist's releases, each with its track list.
///
/// N+1 by nature, and capped, because an artist with a hundred releases should
/// not turn one action into a hundred round trips. A release that fails to load
/// is skipped rather than failing the lot.
pub async fn user_releases_with_tracks(id: &str) -> Result<Vec<ScPlaylistDetail>, String> {
    const MAX_RELEASES: usize = 20;
    let releases = user_playlists(id, 50, 0).await?;
    let mut out = Vec::new();
    for release in releases.into_iter().take(MAX_RELEASES) {
        // Reuses the resilient path above rather than paging directly, so a
        // release whose paged endpoint is unavailable still arrives with the
        // tracks its object carries.
        if let Ok(detail) = get_playlist(&release.id).await {
            out.push(detail);
        }
    }
    Ok(out)
}

fn stream_cache() -> &'static tokio::sync::Mutex<HashMap<String, (TrackStream, Instant)>> {
    static CACHE: OnceLock<tokio::sync::Mutex<HashMap<String, (TrackStream, Instant)>>> = OnceLock::new();
    CACHE.get_or_init(|| tokio::sync::Mutex::new(HashMap::new()))
}

async fn resolve_track_stream(track_id: &str) -> Result<TrackStream, String> {
    let meta = get_json_with_fresh_client(&format!("{API}/tracks/{track_id}?client_id=")).await?;
    let auth = meta
        .get("track_authorization")
        .and_then(|v| v.as_str())
        .unwrap_or_default();
    let transcodings = meta
        .pointer("/media/transcodings")
        .and_then(|v| v.as_array())
        .ok_or_else(|| "no stream for this track".to_string())?;
    // An encrypted variant is explicit evidence; an HTTP failure or empty
    // variant list alone must never send arbitrary tracks to this transport.
    let protected_duration = protected_track_duration(&meta);
    if meta.get("policy").and_then(Value::as_str) == Some("SNIP") {
        return protected_duration.map(|duration| TrackStream::Protected { duration })
            .ok_or_else(|| "only a SoundCloud preview is available in this session".to_string());
    }
    let mut candidates: Vec<_> = transcodings.iter().filter_map(|transcoding| {
        transcoding_protocol(transcoding).map(|protocol| (transcoding, protocol))
    }).collect();
    candidates.sort_by_key(|(_, protocol)| match protocol {
        TranscodingProtocol::Progressive => 0,
        TranscodingProtocol::Hls => 1,
    });
    if candidates.is_empty() {
        if let Some(duration) = protected_duration {
            return Ok(TrackStream::Protected { duration });
        }
        return Err("no stream for this track".to_string());
    }
    let client_id = get_client_id().await?;
    let mut last_error = None;
    for (transcoding, protocol) in candidates {
        let Some(transcoding_url) = transcoding.get("url").and_then(Value::as_str) else {
            last_error = Some("transcoding url missing".to_string());
            continue;
        };
        let mut url = reqwest::Url::parse(transcoding_url).map_err(|error| error.to_string())?;
        url.query_pairs_mut()
            .append_pair("client_id", &client_id)
            .append_pair("track_authorization", auth);
        match get_json(url.as_str()).await {
            Ok(value) => {
                if let Some(final_url) = value.get("url").and_then(Value::as_str) {
                    return Ok(TrackStream::Clear(StreamInfo {
                        url: final_url.to_string(),
                        format: match protocol {
                            TranscodingProtocol::Hls => "hls",
                            TranscodingProtocol::Progressive => "progressive",
                        }.to_string(),
                    }));
                }
                last_error = Some("media url missing".to_string());
            }
            // A per-format 404 does not necessarily mean the track is unavailable:
            // another transcoding may still be playable, so try it next.
            Err(error) if error.starts_with("SC_CLIENT_ERROR 403 ") || error.starts_with("SC_CLIENT_ERROR 404 ") => {
                last_error = Some(error)
            }
            Err(error) => return Err(error),
        }
    }
    Err(last_error.unwrap_or_else(|| "no stream for this track".to_string()))
}

pub async fn get_track_stream(track_id: &str) -> Result<TrackStream, String> {
    if track_id.is_empty() || track_id.len() > 32 || !track_id.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err("invalid SoundCloud track ID".into());
    }
    {
        let cache = stream_cache().lock().await;
        if let Some((info, at)) = cache.get(track_id) {
            if at.elapsed() < STREAM_TTL {
                return Ok(info.clone());
            }
        }
    }
    let info = match resolve_track_stream(track_id).await {
        Ok(v) => v,
        Err(e) if e.starts_with("SC_CLIENT_ERROR") => {
            fetch_client_id().await?;
            resolve_track_stream(track_id).await?
        }
        Err(e) if e.contains("no stream") => return Err(e),
        Err(e) => return Err(e),
    };
    stream_cache()
        .lock()
        .await
        .insert(track_id.to_string(), (info.clone(), Instant::now()));
    Ok(info)
}

pub async fn get_stream_info(track_id: &str) -> Result<StreamInfo, String> {
    match get_track_stream(track_id).await? {
        TrackStream::Clear(info) => Ok(info),
        TrackStream::Protected { .. } => Err("SoundCloud track requires signed-in browser playback".into()),
    }
}

/// Resolve only an explicitly clear HLS variant for bounded analysis.
async fn clear_hls_json(url: reqwest::Url) -> Result<Value, String> {
    if url.scheme() != "https" || url.host_str() != Some("api-v2.soundcloud.com") || url.port_or_known_default() != Some(443) {
        return Err("Untrusted SoundCloud API URL".into());
    }
    let client = Client::builder().user_agent(DESKTOP_UA).timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none()).build().map_err(|_| "SoundCloud client unavailable")?;
    let mut response = client.get(url).send().await.map_err(|_| "SoundCloud request failed")?;
    if !response.status().is_success() || response.content_length().is_some_and(|n| n > 2 * 1024 * 1024) {
        return Err("SoundCloud request failed".into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "SoundCloud response interrupted")? {
        if bytes.len().saturating_add(chunk.len()) > 2 * 1024 * 1024 { return Err("SoundCloud response too large".into()); }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| "Invalid SoundCloud response".into())
}

pub async fn get_clear_hls_stream(track_id: &str) -> Result<StreamInfo, String> {
    if track_id.is_empty() || track_id.len() > 32 || !track_id.bytes().all(|b| b.is_ascii_digit()) {
        return Err("invalid SoundCloud track ID".into());
    }
    let client_id = get_client_id().await?;
    let mut metadata_url = reqwest::Url::parse(&format!("{API}/tracks/{track_id}")).map_err(|_| "Invalid SoundCloud URL")?;
    metadata_url.query_pairs_mut().append_pair("client_id", &client_id);
    let meta = clear_hls_json(metadata_url).await?;
    if meta.get("policy").and_then(Value::as_str) == Some("SNIP") {
        return Err("SoundCloud track is not fully available".into());
    }
    let transcoding = meta.pointer("/media/transcodings").and_then(Value::as_array)
        .and_then(|list| list.iter().find(|item| transcoding_protocol(item) == Some(TranscodingProtocol::Hls)))
        .ok_or("No clear HLS stream")?;
    let raw = transcoding.get("url").and_then(Value::as_str).ok_or("Missing HLS URL")?;
    let mut url = reqwest::Url::parse(raw).map_err(|_| "Invalid HLS URL")?;
    if url.scheme() != "https" || url.host_str() != Some("api-v2.soundcloud.com") || url.port_or_known_default() != Some(443) {
        return Err("Untrusted HLS API URL".into());
    }
    let auth = meta.get("track_authorization").and_then(Value::as_str).unwrap_or_default();
    url.query_pairs_mut().append_pair("client_id", &client_id).append_pair("track_authorization", auth);
    let json = clear_hls_json(url).await?;
    let final_url = json.get("url").and_then(Value::as_str).ok_or("Missing HLS media URL")?;
    Ok(StreamInfo { url: final_url.to_string(), format: "hls".into() })
}

pub async fn get_stream_url(track_id: &str) -> Result<String, String> {
    Ok(get_stream_info(track_id).await?.url)
}

fn waveform_cache() -> &'static Mutex<HashMap<String, (Vec<f32>, Instant)>> {
    static CACHE: OnceLock<Mutex<HashMap<String, (Vec<f32>, Instant)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn waveform_slots() -> &'static Semaphore {
    static SLOTS: OnceLock<Semaphore> = OnceLock::new();
    SLOTS.get_or_init(|| Semaphore::new(2))
}

fn validate_waveform_url(raw: &str) -> Result<reqwest::Url, String> {
    let url = reqwest::Url::parse(raw).map_err(|_| "invalid SoundCloud waveform URL".to_string())?;
    if url.scheme() != "https"
        || url.host_str() != Some("wave.sndcdn.com")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some_and(|port| port != 443)
    {
        return Err("untrusted SoundCloud waveform URL".into());
    }
    Ok(url)
}

fn normalized_waveform_samples(samples: Vec<f32>) -> Result<Vec<f32>, String> {
    let clean: Vec<f32> = samples
        .into_iter()
        .map(|sample| if sample.is_finite() { sample.abs() } else { 0.0 })
        .collect();
    let peak = clean.iter().copied().fold(0.0_f32, f32::max);
    if clean.is_empty() || peak <= f32::EPSILON {
        return Err("SoundCloud waveform has no usable peaks".into());
    }

    let normalized: Vec<f32> = clean.into_iter().map(|sample| (sample / peak).clamp(0.0, 1.0)).collect();
    if normalized.len() <= MAX_WAVEFORM_SAMPLES {
        return Ok(normalized);
    }

    Ok((0..MAX_WAVEFORM_SAMPLES)
        .map(|index| {
            let start = index * normalized.len() / MAX_WAVEFORM_SAMPLES;
            let end = ((index + 1) * normalized.len() + MAX_WAVEFORM_SAMPLES - 1)
                / MAX_WAVEFORM_SAMPLES;
            normalized[start..end.max(start + 1)]
                .iter()
                .copied()
                .fold(0.0_f32, f32::max)
        })
        .collect())
}

fn parse_waveform_payload(bytes: &[u8]) -> Result<Vec<f32>, String> {
    if let Some(first) = bytes.iter().copied().find(|byte| !byte.is_ascii_whitespace()) {
        if first == b'{' {
            let value: Value = serde_json::from_slice(bytes)
                .map_err(|_| "invalid SoundCloud waveform JSON".to_string())?;
            let samples = value
                .get("samples")
                .and_then(Value::as_array)
                .ok_or_else(|| "SoundCloud waveform samples are missing".to_string())?
                .iter()
                .map(|sample| sample.as_f64().unwrap_or_default() as f32)
                .collect();
            return normalized_waveform_samples(samples);
        }
    }

    const PNG_SIGNATURE: &[u8; 8] = b"\x89PNG\r\n\x1a\n";
    if bytes.len() < 24 || !bytes.starts_with(PNG_SIGNATURE) {
        return Err("unsupported SoundCloud waveform format".into());
    }
    let width = u32::from_be_bytes(bytes[16..20].try_into().unwrap_or_default());
    let height = u32::from_be_bytes(bytes[20..24].try_into().unwrap_or_default());
    if width == 0
        || height < 2
        || width > MAX_WAVEFORM_IMAGE_WIDTH
        || height > MAX_WAVEFORM_IMAGE_HEIGHT
        || width.saturating_mul(height) > MAX_WAVEFORM_IMAGE_WIDTH * MAX_WAVEFORM_IMAGE_HEIGHT
    {
        return Err("SoundCloud waveform image dimensions are invalid".into());
    }

    let image = image::load_from_memory_with_format(bytes, image::ImageFormat::Png)
        .map_err(|_| "could not decode SoundCloud waveform image".to_string())?
        .to_rgba8();
    let has_transparency = image.pixels().any(|pixel| pixel[3] < 250);
    let background = image.get_pixel(width / 2, 0).0;
    let center = (height - 1) as f32 / 2.0;
    let half_height = center.max(f32::EPSILON);
    let samples = (0..width)
        .map(|x| {
            let mut radius = 0.0_f32;
            for y in 0..height {
                let pixel = image.get_pixel(x, y).0;
                let is_waveform = if has_transparency {
                    pixel[3] > 16
                } else {
                    (0..3).map(|channel| pixel[channel].abs_diff(background[channel]) as u16).sum::<u16>() > 36
                };
                if is_waveform {
                    radius = radius.max((y as f32 - center).abs());
                }
            }
            (radius / half_height).clamp(0.0, 1.0)
        })
        .collect();
    normalized_waveform_samples(samples)
}

async fn resolve_waveform(track_id: &str) -> Result<Vec<f32>, String> {
    let metadata = get_json_with_fresh_client(&format!("{API}/tracks/{track_id}?client_id=")).await?;
    let raw_url = metadata
        .get("waveform_url")
        .and_then(Value::as_str)
        .ok_or_else(|| "SoundCloud waveform is unavailable".to_string())?;
    let url = validate_waveform_url(raw_url)?;
    let response = waveform_client()
        .get(url)
        .send()
        .await
        .map_err(|error| request_failure("SoundCloud waveform request failed", error))?;
    if !response.status().is_success() {
        return Err(format!("SoundCloud waveform unavailable ({})", response.status().as_u16()));
    }
    if response.content_length().is_some_and(|length| length > MAX_WAVEFORM_BYTES as u64) {
        return Err("SoundCloud waveform response is too large".into());
    }

    let mut body = response.bytes_stream();
    let mut bytes = Vec::new();
    while let Some(chunk) = body.next().await {
        let chunk = chunk.map_err(|error| request_failure("SoundCloud waveform request failed", error))?;
        if bytes.len().saturating_add(chunk.len()) > MAX_WAVEFORM_BYTES {
            return Err("SoundCloud waveform response is too large".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    parse_waveform_payload(&bytes)
}

/// Loads the public SoundCloud waveform only when the player asks for it.
/// The response is bounded and cached in memory; opt-in disk caching survives restarts.
pub async fn get_waveform(
    track_id: &str,
    cache_disk: bool,
    cache_dir: Option<&Path>,
) -> Result<Vec<f32>, String> {
    if track_id.is_empty() || track_id.len() > 32 || !track_id.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err("invalid SoundCloud track ID".into());
    }
    let memory_hit = {
        let mut cache = waveform_cache().lock().await;
        cache.retain(|_, (_, at)| at.elapsed() < WAVEFORM_TTL);
        cache.get(track_id).map(|(samples, _)| samples.clone())
    };
    if let Some(samples) = memory_hit {
        if cache_disk {
            if let Some(cache_dir) = cache_dir {
                crate::waveform_cache::store(cache_dir, track_id, &samples).await;
            }
        }
        return Ok(samples);
    }

    if cache_disk {
        if let Some(cache_dir) = cache_dir {
            if let Some(samples) = crate::waveform_cache::load(cache_dir, track_id).await {
                remember_waveform(track_id, &samples).await;
                return Ok(samples);
            }
        }
    }

    let _permit = waveform_slots()
        .acquire()
        .await
        .map_err(|_| "SoundCloud waveform request gate closed".to_string())?;
    let memory_hit_after_slot = {
        let cache = waveform_cache().lock().await;
        cache.get(track_id).map(|(samples, _)| samples.clone())
    };
    if let Some(samples) = memory_hit_after_slot {
        if cache_disk {
            if let Some(cache_dir) = cache_dir {
                crate::waveform_cache::store(cache_dir, track_id, &samples).await;
            }
        }
        return Ok(samples);
    }

    let samples = resolve_waveform(track_id).await?;

    // Fetch success must not depend on the optional on-disk cache being writable.
    if cache_disk {
        if let Some(cache_dir) = cache_dir {
            crate::waveform_cache::store(cache_dir, track_id, &samples).await;
        }
    }
    remember_waveform(track_id, &samples).await;
    Ok(samples)
}

async fn remember_waveform(track_id: &str, samples: &[f32]) {
    let mut cache = waveform_cache().lock().await;
    if cache.len() >= WAVEFORM_CACHE_MAX {
        if let Some(oldest) = cache.iter().min_by_key(|(_, (_, at))| *at).map(|(id, _)| id.clone()) {
            cache.remove(&oldest);
        }
    }
    cache.insert(track_id.to_string(), (samples.to_vec(), Instant::now()));
}

fn queryencode(s: &str) -> String {
    let mut out = String::new();
    for b in s.as_bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*b as char)
            }
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn client_id_regex_extracts_from_hydration_html() {
        let html = r#"x"hydratable":"apiClient","data":{"id":"AbCd1234Xy"}y"#;
        let re = Regex::new(r#""hydratable":"apiClient","data":\{"id":"([^"]+)""#).unwrap();
        assert_eq!(re.captures(html).unwrap().get(1).unwrap().as_str(), "AbCd1234Xy");
    }

    #[test]
    fn queryencode_encodes_spaces_and_cyrillic() {
        assert_eq!(queryencode("a b"), "a%20b");
        assert_eq!(queryencode("эпп"), "%D1%8D%D0%BF%D0%BF");
    }

    fn genre_test_track(genre: Option<&str>, tags: &[&str]) -> ScTrack {
        ScTrack {
            id: "42".into(), title: "genre match".into(), artist: "artist".into(), duration_ms: 180_000,
            artwork_url: None, artist_avatar_url: None, permalink_url: None, streamable: true,
            has_progressive: true, has_hls: false, has_protected: false, uploader_id: None,
            uploader_name: None, uploader_verified: false, metadata_artist: None, genre: genre.map(str::to_string),
            tags: Some(tags.iter().map(|tag| (*tag).to_string()).collect()), description: None, bpm: None, isrc: None,
        }
    }

    #[test]
    fn genre_matching_requires_exact_genre_or_tag_metadata() {
        assert!(matches_genre(&genre_test_track(Some("Deep House"), &[]), "deep house"));
        assert!(matches_genre(&genre_test_track(None, &["#Deep House"]), "deep house"));
        assert!(matches_genre(&genre_test_track(None, &["genre: Deep House"]), "deep house"));
        assert!(!matches_genre(&genre_test_track(None, &["Deep House Mix"]), "deep house"));
        assert!(!matches_genre(&genre_test_track(None, &[]), "deep house"));
    }

    #[test]
    fn genre_search_url_keeps_the_query_bounded_and_encoded() {
        let search = genre_search_url("deep house & garage", 500);
        let params: HashMap<_, _> = search.query_pairs().map(|(key, value)| (key.into_owned(), value.into_owned())).collect();
        assert_eq!(params.get("q").map(String::as_str), Some("deep house & garage"));
        assert_eq!(params.get("limit").map(String::as_str), Some("50"));
        assert_eq!(params.get("access").map(String::as_str), Some("playable"));
        assert!(!params.contains_key("filter.genre_or_tag"));

        let bounded = genre_search_url("deep house", 0);
        assert_eq!(bounded.query_pairs().find(|(key, _)| key == "limit").map(|(_, value)| value.into_owned()).as_deref(), Some("1"));
    }

    #[test]
    fn genre_cache_rejects_empty_and_failed_pages() {
        let mut page = ScRelatedPage { tracks: vec![genre_test_track(Some("house"), &[])], next_cursor: None,
            source: "genre".into(), retry_at: None, error: None, status: None, failed_endpoint: None };
        assert!(cached_genre_page(serde_json::to_value(&page).unwrap()).is_some());
        page.tracks.clear();
        assert!(cached_genre_page(serde_json::to_value(&page).unwrap()).is_none());
        page.tracks.push(genre_test_track(Some("house"), &[]));
        page.error = Some("provider failed".into());
        assert!(cached_genre_page(serde_json::to_value(&page).unwrap()).is_none());
    }

    #[test]
    fn genre_cursor_keeps_search_endpoint_and_rejects_changed_queries() {
        let raw = "https://api-v2.soundcloud.com/search/tracks?q=deep%20house&access=playable&limit=50&linked_partitioning=true&filter.genre_or_tag=deep%20house&offset=50&client_id=discard-me";
        let cursor = genre_recommendation_cursor(raw, "deep house").unwrap();
        let params: HashMap<_, _> = cursor.query_pairs().map(|(key, value)| (key.into_owned(), value.into_owned())).collect();
        assert_eq!(cursor.path(), "/search/tracks");
        assert_eq!(params.get("q").map(String::as_str), Some("deep house"));
        assert_eq!(params.get("filter.genre_or_tag").map(String::as_str), Some("deep house"));
        assert!(!params.contains_key("client_id"));
        assert!(genre_recommendation_cursor(raw, "ambient").is_err());
        assert!(genre_recommendation_cursor("https://example.com/search/tracks?q=deep%20house", "deep house").is_err());

        let linked_cursor = "https://api-v2.soundcloud.com/search/tracks?q=deep%20house&access=playable&limit=50&linked_partitioning=1&offset=50";
        assert!(genre_recommendation_cursor(linked_cursor, "deep house").is_ok());
        let current = genre_search_url("deep house", 50);
        assert_eq!(genre_page_next_cursor(&serde_json::json!({"next_href": linked_cursor}), &current, "deep house").unwrap(),
            Some(genre_recommendation_cursor(linked_cursor, "deep house").unwrap().to_string()));
    }

    #[test]
    fn genre_cursor_accepts_search_query_identity_from_live_next_href() {
        let next = "https://api-v2.soundcloud.com/search/tracks?query_urn=urn%3Asoundcloud%3Asearch%3Aexample&limit=50&offset=50&q=Indie";
        let current = genre_search_url("Indie", 50);
        let cursor = genre_page_next_cursor(&serde_json::json!({"next_href": next}), &current, "Indie")
            .expect("SoundCloud query_urn is part of search continuation")
            .expect("continuation exists");
        let parsed = reqwest::Url::parse(&cursor).unwrap();
        assert!(parsed.query_pairs().any(|(key, value)| key == "query_urn" && value == "urn:soundcloud:search:example"));
        assert!(genre_recommendation_cursor(&cursor, "Ambient").is_err());
        assert!(genre_recommendation_cursor(&next.replace("example", &"x".repeat(513)), "Indie").is_err());
    }

    #[test]
    fn genre_pages_allow_empty_continuations_but_stop_at_cursor_loops() {
        let mut page = ScRelatedPage { tracks: Vec::new(), next_cursor: Some(
            "https://api-v2.soundcloud.com/search/tracks?q=house&access=playable&offset=50".into()),
            source: "genre".into(), retry_at: None, error: None, status: None, failed_endpoint: None };
        assert!(cached_genre_page(serde_json::to_value(&page).unwrap()).is_some());

        let url = genre_search_url("house", 50);
        let same = serde_json::json!({ "next_href": url.as_str() });
        assert!(genre_page_next_cursor(&same, &url, "house").is_err());

        page.next_cursor = None;
        assert!(cached_genre_page(serde_json::to_value(&page).unwrap()).is_none());
    }

    #[test]
    fn parses_and_bounds_public_json_waveform_samples() {
        let samples = (0..1024)
            .map(|index| (index % 256).to_string())
            .collect::<Vec<_>>()
            .join(",");
        let payload = format!(r#"{{"samples":[{samples}]}}"#);

        let parsed = parse_waveform_payload(payload.as_bytes()).unwrap();

        assert_eq!(parsed.len(), MAX_WAVEFORM_SAMPLES);
        assert!(parsed.iter().all(|sample| (0.0..=1.0).contains(sample)));
        assert_eq!(parsed.iter().copied().fold(0.0_f32, f32::max), 1.0);
    }

    #[test]
    fn reads_amplitudes_from_soundcloud_png_waveform() {
        use image::{DynamicImage, ImageBuffer, ImageFormat, Rgba};
        use std::io::Cursor;

        let radii = [0_i32, 1, 2];
        let image = ImageBuffer::from_fn(3, 5, |x, y| {
            let distance = (y as i32 - 2).abs();
            if distance <= radii[x as usize] {
                Rgba([255, 255, 255, 255])
            } else {
                Rgba([0, 0, 0, 0])
            }
        });
        let mut bytes = Cursor::new(Vec::new());
        DynamicImage::ImageRgba8(image)
            .write_to(&mut bytes, ImageFormat::Png)
            .unwrap();

        let parsed = parse_waveform_payload(bytes.get_ref()).unwrap();

        assert_eq!(parsed.len(), 3);
        assert_eq!(parsed[0], 0.0);
        assert!((parsed[1] - 0.5).abs() < 0.01);
        assert_eq!(parsed[2], 1.0);
    }

    #[test]
    fn rejects_waveform_urls_outside_soundcloud_wave_cdn() {
        assert!(validate_waveform_url("https://wave.sndcdn.com/peaks.png").is_ok());
        assert!(validate_waveform_url("http://wave.sndcdn.com/peaks.png").is_err());
        assert!(validate_waveform_url("https://example.com/peaks.png").is_err());
    }

    #[test]
    fn recognizes_hls_transcoding_when_protocol_is_missing_but_url_is_hls() {
        let value = serde_json::json!({
            "kind": "track", "id": 42, "title": "AAC HLS", "duration": 180_000,
            "streamable": true,
            "user": { "username": "artist" },
            "media": { "transcodings": [{
                "url": "https://api-v2.soundcloud.com/media/track/stream/hls",
                "format": { "protocol": "http", "mime_type": "audio/mp4; codecs=\"mp4a.40.2\"" },
                "preset": "hls_aac_160"
            }] }
        });

        assert!(map_track(&value).unwrap().has_hls);
    }

    #[test]
    fn rejects_encrypted_hls_even_when_its_url_is_the_only_protocol_hint() {
        let value = serde_json::json!({
            "kind": "track", "id": 42, "title": "Restricted HLS", "duration": 180_000,
            "streamable": true,
            "user": { "username": "artist" },
            "media": { "transcodings": [{
                "url": "https://api-v2.soundcloud.com/media/track/stream/encrypted-hls",
                "format": { "protocol": "http", "mime_type": "audio/mp4" },
                "preset": "encrypted_hls_aac_160"
            }] }
        });

        assert!(!map_track(&value).unwrap().has_hls);
    }
}
