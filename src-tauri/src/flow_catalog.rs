//! Optional recording metadata for public SoundCloud results. This client
//! has no SoundCloud credentials, cookies, file access or configurable URLs.
use reqwest::{Client, StatusCode};
use serde_json::Value;
use std::sync::OnceLock;
use std::time::Duration;
use tokio::sync::Mutex;
use tokio::time::Instant;

const ENDPOINT: &str = "https://musicbrainz.org/ws/2/recording/";
static NEXT: Mutex<Option<Instant>> = Mutex::const_new(None);
static CLIENT: OnceLock<Client> = OnceLock::new();

fn phrase(value: &str) -> Result<String, String> {
    let value = value.trim();
    if value.is_empty() || value.len() > 512 || value.chars().any(char::is_control) {
        return Err("Invalid recording credit".into());
    }
    Ok(format!(
        "\"{}\"",
        value.replace('\\', "\\\\").replace('"', "\\\"")
    ))
}

fn valid_mbid(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
}

fn compact(row: &Value) -> Option<Value> {
    let id = row.get("id")?.as_str().filter(|id| valid_mbid(id))?;
    let mut credits = String::new();
    for credit in row.get("artist-credit")?.as_array()?.iter().take(10) {
        credits.push_str(credit.get("name")?.as_str()?);
        credits.push_str(credit["joinphrase"].as_str().unwrap_or_default());
    }
    let mut tags = Vec::new();
    for kind in ["genres", "tags"] {
        for item in row[kind].as_array().into_iter().flatten() {
            if item["count"].as_i64().unwrap_or(1) < 1 {
                continue;
            }
            if let Some(name) = item["name"]
                .as_str()
                .filter(|s| !s.is_empty() && s.len() <= 80)
            {
                if tags.len() < 8 && !tags.contains(&name) {
                    tags.push(name);
                }
            }
        }
    }
    let isrcs: Vec<_> = row["isrcs"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .filter(|s| s.len() == 12)
        .take(16)
        .collect();
    Some(serde_json::json!({
        "id": id, "title": row["title"].as_str()?, "artist": credits,
        "durationMs": row["length"].as_u64(), "detail": row["disambiguation"].as_str().unwrap_or_default(),
        "isrcs": isrcs, "tags": tags
    }))
}

#[tauri::command]
pub async fn flow_catalog(
    artist: String,
    title: String,
    isrc: Option<String>,
    mbid: Option<String>,
) -> Result<Vec<Value>, String> {
    let client = if let Some(client) = CLIENT.get() {
        client
    } else {
        let client = Client::builder()
            .user_agent(concat!(
                "Tempo/",
                env!("CARGO_PKG_VERSION"),
                " ( https://github.com/GLIPIYT/tempo-player )"
            ))
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(6))
            .build()
            .map_err(|_| "MusicBrainz unavailable")?;
        CLIENT.get_or_init(|| client)
    };
    let lookup = mbid.is_some();
    let request = if let Some(id) = mbid {
        if !valid_mbid(&id) {
            return Err("Invalid recording ID".into());
        }
        client
            .get(format!("{ENDPOINT}{id}"))
            .query(&[("inc", "artist-credits isrcs tags genres"), ("fmt", "json")])
    } else {
        let query = if let Some(code) = isrc {
            if code.len() != 12 || !code.bytes().all(|b| b.is_ascii_alphanumeric()) {
                return Err("Invalid ISRC".into());
            }
            format!("isrc:{code}")
        } else {
            format!(
                "recording:{} AND artist:{}",
                phrase(&title)?,
                phrase(&artist)?
            )
        };
        client
            .get(ENDPOINT)
            .query(&[("query", query.as_str()), ("limit", "8"), ("fmt", "json")])
    };
    // One global budget across windows. Never queue requests behind a slow provider.
    let mut next = NEXT.try_lock().map_err(|_| "MusicBrainz busy")?;
    if next.is_some_and(|at| at > Instant::now()) {
        return Err("MusicBrainz busy".into());
    }
    *next = Some(Instant::now() + Duration::from_millis(1250));
    let mut response = request
        .send()
        .await
        .map_err(|_| "MusicBrainz unavailable")?;
    if matches!(
        response.status(),
        StatusCode::TOO_MANY_REQUESTS | StatusCode::SERVICE_UNAVAILABLE
    ) {
        let wait = response
            .headers()
            .get("retry-after")
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(120)
            .clamp(120, 86400);
        *next = Some(Instant::now() + Duration::from_secs(wait));
        return Err("MusicBrainz throttled".into());
    }
    if !response.status().is_success() {
        return Err(format!("MusicBrainz HTTP {}", response.status().as_u16()));
    }
    let mut data = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "MusicBrainz unavailable")?
    {
        if data.len() + chunk.len() > 512 * 1024 {
            return Err("Recording response too large".into());
        }
        data.extend_from_slice(&chunk);
    }
    let result: Value = serde_json::from_slice(&data).map_err(|_| "Invalid recording response")?;
    Ok(if lookup {
        compact(&result).into_iter().collect()
    } else {
        result["recordings"]
            .as_array()
            .into_iter()
            .flatten()
            .take(8)
            .filter_map(compact)
            .collect()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limits_catalog_queries_and_reads_only_recording_metadata() {
        assert!(phrase("a\nb").is_err());
        assert_eq!(phrase("a\" OR *").unwrap(), "\"a\\\" OR *\"");
        assert!(!valid_mbid("../artist"));
        let row = serde_json::json!({
            "id": "12345678-0000-0000-0000-000000000001", "title": "Track", "length": 180000,
            "artist-credit": [{"name": "A", "joinphrase": " & "}, {"name": "B"}],
            "tags": [{"name": "jazz"}, {"name": "noise", "count": -2}], "genres": [{"name": "jazz"}],
            "isrcs": ["GBABC0100001"], "releases": [{"title":"Collection"}]
        });
        let item = compact(&row).unwrap();
        assert_eq!(item["artist"], "A & B");
        assert_eq!(item["tags"], serde_json::json!(["jazz"]));
        assert!(item.get("releases").is_none());
    }
}
