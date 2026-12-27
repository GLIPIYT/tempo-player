use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::Path;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{Manager, WebviewWindow};

const MAX_COUNTERS: usize = COUNTER_KEYS.len();
const MAX_KEY_LENGTH: usize = 48;
const MAX_SESSION_LENGTH: usize = 64;
const MAX_LOG_BYTES: u64 = 1024 * 1024;
const COUNTER_KEYS: &[&str] = &[
    "mbRequests",
    "mbChecks",
    "mbMatches",
    "mbMisses",
    "mbErrors",
    "mbDetailErrors",
    "mbThrottled",
    "mbNetworkErrors",
    "mbHttpErrors",
    "mbOtherErrors",
    "mbCancelled",
    "mbCheckedTracks",
    "mbFoundTracks",
    "mbTaggedTracks",
    "mbRecoveredArtists",
    "mbRankedTracks",
    "mbRankedQueued",
    "mbRankedPlayed",
    "scSearches",
    "scSearchErrors",
    "originalsFound",
    "originalsReplaced",
    "originalsPlayed",
    "originalsLinkOnly",
    "mbAssistedFound",
    "mbAssistedReplaced",
    "scQueued",
    "scPlayed",
    "sessionPositivePlayed",
    "sessionNegativePlayed",
    "connectionsPlayed",
    "soundScored",
    "soundPlayed",
    "soundSeedPlayed",
    "discoveryQueued",
    "discoveryPlayed",
    "discoveryInterval",
    "discoverySkips",
    "discoveryPositive",
    "discoveryDislikes",
    "familiarPriorityPlayed",
    "reserveQueued",
    "reservePlayed",
    "pairedLikes",
    "laterSkippedLikes",
    "indexHits",
    "indexAdded",
    "indexMissing",
    "languageFiltered",
    "languageFallbacks",
    "untrackedPicksPlayed",
    "repostDeferred",
    "duplicatesExcluded",
    "listensPositive",
    "skipsLearning",
    "listensNeutral",
    "transitionPlayed",
    "transitionChanged",
    "transitionAudioPlayed",
    "wheelSkims",
    "wheelNeutral",
    "queueSkips",
    "manualSkips",
    "adaptPairs",
    "adaptKept",
    "adaptProposed",
    "adaptApplied",
    "adaptPlayed",
    "adaptPositive",
    "adaptSkipped",
    "memoryBoosted",
    "memoryReduced",
    "memoryChangedQueued",
    "memoryChangedPlayed",
    "memoryPositive",
    "memorySkipped",
    "filteredSpeech",
    "filteredKids",
    "filteredLong",
    "filteredShort",
    "filteredWeak",
    "sourceLimited",
    "memoryLimited",
    "recoveryStarted",
    "recoveryQueued",
    "recoveryPlayed",
    "recoveryPositive",
    "recoverySkipped",
    "recoveryEased",
    "adaptMovedOn",
    "adaptAuto",
    "adaptAutoPositive",
    "adaptAutoSkipped",
    "skipCover",
    "skipHome",
    "skipQueue",
    "skipShortcut",
    "skipPlayer",
    "skipOther",
];
static LOG_WRITE: Mutex<()> = Mutex::new(());

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowMetricsSnapshot {
    session: String,
    seq: u64,
    #[serde(flatten)]
    counters: BTreeMap<String, u64>,
}

fn valid_counter_key(key: &str) -> bool {
    let bytes = key.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= MAX_KEY_LENGTH
        && bytes[0].is_ascii_lowercase()
        && bytes.iter().all(u8::is_ascii_alphanumeric)
        && COUNTER_KEYS.contains(&key)
}

impl FlowMetricsSnapshot {
    fn validate(&self) -> Result<(), String> {
        if self.session.is_empty()
            || self.session.len() > MAX_SESSION_LENGTH
            || !self
                .session
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
            || self.seq == 0
        {
            return Err("Invalid flow metrics session or sequence".into());
        }
        if self.counters.len() > MAX_COUNTERS
            || self.counters.keys().any(|key| !valid_counter_key(key))
        {
            return Err("Invalid flow metrics counters".into());
        }
        Ok(())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LogLine<'a> {
    written_at_unix_ms: u64,
    #[serde(flatten)]
    snapshot: &'a FlowMetricsSnapshot,
}

fn append_snapshot(
    directory: &Path,
    snapshot: &FlowMetricsSnapshot,
    max_bytes: u64,
) -> Result<(), String> {
    let written_at_unix_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .try_into()
        .unwrap_or(u64::MAX);
    let mut line = serde_json::to_vec(&LogLine {
        written_at_unix_ms,
        snapshot,
    })
    .map_err(|error| error.to_string())?;
    line.push(b'\n');

    // Rotation and append must be serialized across concurrent invocations.
    let _guard = LOG_WRITE
        .lock()
        .map_err(|_| "Flow metrics log is unavailable")?;
    fs::create_dir_all(directory).map_err(|error| error.to_string())?;
    let path = directory.join("flow-metrics.jsonl");
    let previous = directory.join("flow-metrics.previous.jsonl");
    let size = match fs::metadata(&path) {
        Ok(metadata) => metadata.len(),
        Err(error) if error.kind() == io::ErrorKind::NotFound => 0,
        Err(error) => return Err(error.to_string()),
    };
    if size > 0 && size.saturating_add(line.len() as u64) > max_bytes {
        match fs::remove_file(&previous) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.to_string()),
        }
        fs::rename(&path, &previous).map_err(|error| error.to_string())?;
    }
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .map_err(|error| error.to_string())?;
    file.write_all(&line).map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn flow_metrics_log(
    window: WebviewWindow,
    snapshot: FlowMetricsSnapshot,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Flow metrics are available only in the main window".into());
    }
    snapshot.validate()?;
    let directory = window
        .path()
        .app_log_dir()
        .map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        append_snapshot(&directory, &snapshot, MAX_LOG_BYTES)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    fn snapshot(value: Value) -> FlowMetricsSnapshot {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn validates_identifiers_and_counters() {
        let valid = snapshot(json!({
            "session": "A1-b2", "seq": 1, "mbRequests": 4, "originalsReplaced": 0
        }));
        assert!(valid.validate().is_ok());
        for value in [
            json!({"session": "", "seq": 1}),
            json!({"session": "private name", "seq": 1}),
            json!({"session": "a".repeat(65), "seq": 1}),
            json!({"session": "сессия", "seq": 1}),
            json!({"session": "abc", "seq": 0}),
            json!({"session": "abc", "seq": 1, "BadKey": 0}),
            json!({"session": "abc", "seq": 1, "bad_key": 0}),
            json!({"session": "abc", "seq": 1, "writtenAtUnixMs": 0}),
            json!({"session": "abc", "seq": 1, ("a".repeat(49)): 0}),
            json!({"session": "abc", "seq": 1, "unknownCounter": 0}),
        ] {
            assert!(snapshot(value).validate().is_err());
        }
        for value in [
            json!({"session": "abc", "seq": -1}),
            json!({"session": "abc", "seq": 1, "count": -1}),
            json!({"session": "abc", "seq": 1, "count": 1.5}),
            json!({"session": "abc", "seq": 1, "count": "private"}),
            json!({"session": "abc", "seq": 1, "count": {"nested": 1}}),
            json!({"session": "abc", "seq": 1, "count": true}),
        ] {
            assert!(serde_json::from_value::<FlowMetricsSnapshot>(value).is_err());
        }
        let mut many = snapshot(json!({"session": "abc", "seq": 1}));
        for key in COUNTER_KEYS {
            many.counters.insert((*key).into(), 0);
        }
        assert!(many.validate().is_ok());
        for index in 0..=MAX_COUNTERS {
            many.counters.insert(format!("count{index}"), 0);
        }
        assert!(many.validate().is_err());
    }

    #[test]
    fn writes_json_lines_and_rotates_one_previous_log() {
        let directory = tempfile::tempdir().unwrap();
        let first = snapshot(json!({"session": "abc", "seq": 1, "mbRequests": 2}));
        let second = snapshot(json!({"session": "abc", "seq": 2, "mbRequests": 3}));
        let third = snapshot(json!({"session": "abc", "seq": 3, "mbRequests": 4}));
        let path = directory.path().join("flow-metrics.jsonl");
        let previous = directory.path().join("flow-metrics.previous.jsonl");
        append_snapshot(directory.path(), &first, 1024).unwrap();
        append_snapshot(directory.path(), &second, 1024).unwrap();
        let first_log = fs::read_to_string(&path).unwrap();
        let rows: Vec<Value> = first_log
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["session"], "abc");
        assert_eq!(rows[0]["seq"], 1);
        assert_eq!(rows[0]["mbRequests"], 2);
        assert!(rows[0]["writtenAtUnixMs"].as_u64().unwrap() > 0);
        append_snapshot(directory.path(), &third, 1).unwrap();
        assert_eq!(fs::read_to_string(&previous).unwrap(), first_log);
        let third_log = fs::read_to_string(&path).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&third_log).unwrap()["seq"], 3);
        append_snapshot(directory.path(), &first, 1).unwrap();
        assert_eq!(fs::read_to_string(&previous).unwrap(), third_log);
    }
}
