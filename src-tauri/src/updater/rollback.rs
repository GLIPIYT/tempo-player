//! A rollback receipt is created by the verified installer path. Legacy
//! builds need not know it exists. Only a return to the source version (or
//! a newer one) consumes it, after WebView preferences have been written.
mod database;

use super::compare_releases;
use crate::database::Db;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

const FOLDER: &str = "rollback-backups";
const ASSETS: [&str; 3] = ["avatars", "backgrounds", "fonts"];
const SETTINGS: &str = "tempo.settings.v1";
pub(super) type Preferences = BTreeMap<String, String>;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    from_version: String,
    to_version: String,
    created_at: u64,
    schema_version: i64,
    populated: bool,
    library_id: String,
}

struct Pending {
    dir: PathBuf,
    info: Manifest,
}

fn err(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn write_json(path: &Path, value: &impl Serialize) -> Result<(), String> {
    let mut file = fs::File::create_new(path).map_err(err)?;
    file.write_all(&serde_json::to_vec(value).map_err(err)?)
        .map_err(err)?;
    file.sync_all().map_err(err)
}

fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> Result<T, String> {
    serde_json::from_slice(&fs::read(path).map_err(err)?).map_err(err)
}

fn validate(values: &Preferences) -> Result<(), String> {
    let valid = values
        .get(SETTINGS)
        .and_then(|v| serde_json::from_str::<serde_json::Value>(v).ok())
        .is_some_and(|v| v.is_object());
    if !valid || values.iter().map(|(k, v)| k.len() + v.len()).sum::<usize>() > 16 * 1024 * 1024 {
        return Err("invalid or missing player settings".into());
    }
    Ok(())
}

// The app owns exactly these asset directories. No user music directories,
// WebView profiles, cookies, downloaded tools or streaming caches are copied.
fn copy_assets(from: &Path, to: &Path) -> Result<(), String> {
    if !from.try_exists().map_err(err)? {
        return Ok(());
    }
    if !from.symlink_metadata().map_err(err)?.is_dir() {
        return Ok(());
    }
    fs::create_dir_all(to).map_err(err)?;
    if !to.symlink_metadata().map_err(err)?.is_dir() {
        return Err("invalid profile asset directory".into());
    }
    for entry in fs::read_dir(from).map_err(err)? {
        let entry = entry.map_err(err)?;
        let kind = entry.file_type().map_err(err)?;
        let dest = to.join(entry.file_name());
        if kind.is_dir() {
            copy_assets(&entry.path(), &dest)?;
        } else if kind.is_file() && !dest.try_exists().map_err(err)? {
            let mut file = tempfile::NamedTempFile::new_in(to).map_err(err)?;
            std::io::copy(
                &mut fs::File::open(entry.path()).map_err(err)?,
                file.as_file_mut(),
            )
            .map_err(err)?;
            file.as_file().sync_all().map_err(err)?;
            file.persist_noclobber(dest).map_err(err)?;
        }
    }
    Ok(())
}

// TempDir removes a partial backup or a failed installer launch. A successful
// spawn keeps it, including the versioned manifest, on the user's machine.
pub(super) fn prepare(
    root: &Path,
    from: &str,
    to: &str,
    prefs: &Preferences,
) -> Result<tempfile::TempDir, String> {
    if !compare_releases(from, to)?.is_gt() {
        return Err("invalid rollback".into());
    }
    validate(prefs)?;
    let parent = root.join(FOLDER);
    fs::create_dir_all(&parent).map_err(err)?;
    let created_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(err)?
        .as_millis() as u64;
    let dir = tempfile::Builder::new()
        .prefix(&format!("v{from}-{created_at}-"))
        .tempdir_in(parent)
        .map_err(err)?;
    let path = dir.path();
    write_json(&path.join("settings.json"), prefs)?;
    for folder in ASSETS {
        copy_assets(&root.join(folder), &path.join(folder))?;
    }
    let (schema_version, populated, library_id) = database::snapshot(root, &path.join("tempo.db"))?;
    let manifest = Manifest {
        from_version: from.to_owned(),
        to_version: to.to_owned(),
        created_at,
        schema_version,
        populated,
        library_id,
    };
    write_json(&path.join("manifest.json"), &manifest)?;
    // The marker is last. A partial write is never eligible for recovery.
    fs::File::create_new(path.join("pending"))
        .map_err(err)?
        .sync_all()
        .map_err(err)?;
    Ok(dir)
}

fn eligible(root: &Path, current: &str) -> Result<Vec<Pending>, String> {
    let parent = root.join(FOLDER);
    if !parent.try_exists().map_err(err)? {
        return Ok(Vec::new());
    }
    let mut candidates = Vec::new();
    let mut invalid = None;
    for entry in fs::read_dir(parent).map_err(err)? {
        let entry = entry.map_err(err)?;
        if !entry.file_type().map_err(err)?.is_dir() {
            continue;
        }
        let dir = entry.path();
        if !dir.join("pending").is_file() {
            continue;
        }
        let candidate = || -> Result<Option<Manifest>, String> {
            let info: Manifest = read_json(&dir.join("manifest.json"))?;
            if !compare_releases(&info.from_version, &info.to_version)?.is_gt() {
                return Err("invalid rollback manifest".into());
            }
            Ok((!compare_releases(current, &info.from_version)?.is_lt()).then_some(info))
        };
        match candidate() {
            Ok(Some(info)) => candidates.push(Pending { dir, info }),
            Ok(None) => (),
            Err(e) => invalid = Some(e),
        }
    }
    if candidates.is_empty() {
        if let Some(e) = invalid {
            return Err(e);
        }
    }
    // Returning across several downgrades must not resurrect intermediate preferences.
    candidates.sort_by(|a, b| {
        compare_releases(&a.info.from_version, &b.info.from_version)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(a.info.created_at.cmp(&b.info.created_at))
    });
    Ok(candidates)
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RestoredSettings {
    source_version: String,
    database_recovered: bool,
    preferences: Preferences,
}

#[derive(Default)]
pub(crate) struct Recovery {
    pending: Mutex<Option<(RestoredSettings, Vec<PathBuf>)>>,
    failure: Option<String>,
}

// The DB recovery decision must precede migrations. The native settings
// overlay must follow them but precede the audio engine and library workers.
pub(crate) fn open_profile(root: &Path, current: &str) -> Result<(Db, Recovery), String> {
    let path = root.join("tempo.db");
    let pending = match eligible(root, current) {
        Ok(pending) => pending,
        // A bad receipt must not make a working profile inaccessible.
        Err(error) if path.is_file() => return Ok((Db::open_at(&path)?, Recovery::failed(error))),
        Err(error) => return Err(error),
    };
    let Some(snapshot) = pending.last() else {
        return Ok((Db::open_at(&path)?, Recovery::default()));
    };
    let recovered = database::recover(root, &snapshot.dir, &snapshot.info)?;
    let db = Db::open_at(&path)?;
    // A missing settings file must not block a verified database recovery.
    // Leave the receipt pending on any error, including an incomplete asset copy.
    let restore = || -> Result<RestoredSettings, String> {
        let preferences: Preferences = read_json(&snapshot.dir.join("settings.json"))?;
        validate(&preferences)?;
        for folder in ASSETS {
            copy_assets(&snapshot.dir.join(folder), &root.join(folder))?;
        }
        if !recovered {
            database::restore_settings(&db, &snapshot.dir, &snapshot.info)?;
        }
        Ok(RestoredSettings {
            source_version: snapshot.info.from_version.clone(),
            database_recovered: recovered,
            preferences,
        })
    };
    let reply = match restore() {
        Ok(reply) => reply,
        Err(error) => return Ok((db, Recovery::failed(error))),
    };
    let markers = pending
        .into_iter()
        .map(|snapshot| snapshot.dir.join("pending"))
        .collect();
    Ok((
        db,
        Recovery {
            pending: Mutex::new(Some((reply, markers))),
            failure: None,
        },
    ))
}

impl Recovery {
    fn failed(error: String) -> Self {
        Self {
            failure: Some(error),
            ..Self::default()
        }
    }

    pub(crate) fn settings(&self) -> Result<Option<RestoredSettings>, String> {
        if let Some(error) = &self.failure {
            return Err(error.clone());
        }
        Ok(self
            .pending
            .lock()
            .map_err(err)?
            .as_ref()
            .map(|(prefs, _)| prefs.clone()))
    }
    pub(crate) fn acknowledge(&self) -> Result<(), String> {
        let mut state = self.pending.lock().map_err(err)?;
        if let Some((_, markers)) = state.as_ref() {
            for path in markers {
                if path.try_exists().map_err(err)? {
                    fs::rename(path, path.with_file_name("restored")).map_err(err)?;
                }
            }
        }
        *state = None;
        Ok(())
    }
}

#[cfg(test)]
mod tests;
