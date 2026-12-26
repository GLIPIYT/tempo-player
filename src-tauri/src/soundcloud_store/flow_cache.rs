//! Short-lived ownership of new SoundCloud files written for My Flow.
//! A cache hit never creates a marker. A manual save can revoke one even
//! between the start and the end of the download.
use super::{cache_dir, cache_download_lock, cache_lock_path, existing_cached_file, Db};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const PREFIX: &str = "flow_temp_sc_";
const TTL: u64 = 15 * 60;

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs()
}

#[derive(Serialize, Deserialize)]
struct Entry {
    expires: u64,
    file: PathBuf,
    size: u64,
    modified: u64,
}

impl Entry {
    fn for_file(path: &Path) -> Option<Self> {
        let file = std::fs::canonicalize(path).ok()?;
        let meta = file.metadata().ok()?;
        let modified = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_nanos() as u64;
        Some(Self { expires: now() + TTL, file, size: meta.len(), modified })
    }

    fn matches(&self, path: &Path) -> bool {
        Self::for_file(path).is_some_and(|other| {
            other.file == self.file && other.modified == self.modified && other.size == self.size
        })
    }
}

pub(super) fn begin(db: &Db, id: &str) -> Option<String> {
    let token = format!("pending:{}", now());
    db.set_app_setting(&format!("{PREFIX}{id}"), &token).ok()?;
    Some(token)
}

fn replace(db: &Db, key: &str, old: &str, new: Option<&Entry>) -> Result<(), String> {
    db.with_conn(|conn| {
        if let Some(entry) = new {
            let value = serde_json::to_string(entry).map_err(|e| e.to_string())?;
            conn.execute("UPDATE app_settings SET value=?3 WHERE key=?1 AND value=?2",
                params![key, old, value])
        } else {
            conn.execute("DELETE FROM app_settings WHERE key=?1 AND value=?2", params![key, old])
        }.map(|_| ()).map_err(|e| e.to_string())
    })
}

pub(super) fn complete(db: &Db, id: &str, token: &str, path: Option<&Path>) {
    let entry = path.and_then(Entry::for_file);
    let _ = replace(db, &format!("{PREFIX}{id}"), token, entry.as_ref());
}

pub(crate) fn keep(db: &Db, ids: &[String]) -> Result<(), String> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare("DELETE FROM app_settings WHERE key=?1")
            .map_err(|e| e.to_string())?;
        for id in ids {
            stmt.execute([format!("{PREFIX}{id}")]).map_err(|e| e.to_string())?;
        }
        Ok(())
    })
}

pub(crate) fn clear(db: &Db) -> Result<(), String> {
    db.with_conn(|conn| {
        conn.execute("DELETE FROM app_settings WHERE key GLOB 'flow_temp_sc_*'", [])
            .map(|_| ()).map_err(|e| e.to_string())
    })
}

pub(crate) fn sweep(db: &Db, root: &Path, enabled: bool, current: Option<&str>,
    previous: Option<&str>) -> Result<usize, String> {
    if !enabled {
        clear(db)?;
        return Ok(0);
    }
    sweep_at(db, root, current, previous, now())
}

pub(super) fn sweep_at(db: &Db, root: &Path, current: Option<&str>, previous: Option<&str>,
    time: u64) -> Result<usize, String> {
    let entries = db.with_conn(|conn| {
        let mut stmt = conn.prepare("SELECT key,value FROM app_settings WHERE key GLOB 'flow_temp_sc_*'")
            .map_err(|e| e.to_string())?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    })?;
    let mut removed = 0;
    for (key, value) in entries {
        let Some(id) = key.strip_prefix(PREFIX) else { continue };
        let Ok(mut entry) = serde_json::from_str::<Entry>(&value) else {
            // Abandoned downloads have no verified file to delete.
            if !value.strip_prefix("pending:").and_then(|v| v.parse::<u64>().ok())
                .is_some_and(|t| time.saturating_sub(t) < 86400) {
                replace(db, &key, &value, None)?;
            }
            continue;
        };
        if Some(id) == previous || Some(id) == current {
            entry.expires = time + TTL;
            replace(db, &key, &value, Some(&entry))?;
            continue;
        }
        if entry.expires > time { continue; }
        let dir = cache_dir(db, root);
        let lock = cache_download_lock(&cache_lock_path(&dir, id));
        let Ok(_guard) = lock.try_lock() else { continue };
        let path = existing_cached_file(db, root, id)?;
        let owned = path.filter(|path| entry.matches(path));
        removed += db.with_conn(|conn| {
            // Recheck ownership and playlist membership under the same DB lock.
            let disposable: bool = conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM app_settings WHERE key=?1 AND value=?2)
                    AND NOT EXISTS(SELECT 1 FROM tracks t JOIN playlist_tracks pt ON pt.track_id=t.id
                      WHERE t.source='soundcloud' AND t.external_id=?3)",
                params![key, value, id], |r| r.get(0)).map_err(|e| e.to_string())?;
            let mut count = 0;
            if let Some(file) = owned.filter(|_| disposable) {
                // In-use files (e.g. by the decoder) can be retried on the next tick.
                if std::fs::remove_file(file).is_err() { return Ok(0usize); }
                conn.execute("UPDATE tracks SET cached_at=NULL,file_size=0
                    WHERE source='soundcloud' AND external_id=?1", [id]).map_err(|e| e.to_string())?;
                count = 1;
            }
            conn.execute("DELETE FROM app_settings WHERE key=?1 AND value=?2",
                params![key, value]).map_err(|e| e.to_string())?;
            Ok(count)
        })?;
    }
    Ok(removed)
}
