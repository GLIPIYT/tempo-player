use super::*;
use crate::native_audio::models::NATIVE_STATE_SETTING;
use serde_json::json;

fn prefs() -> Preferences {
    BTreeMap::from([(SETTINGS.to_owned(), r#"{"lang":"ru"}"#.to_owned())])
}

fn seed(root: &Path) -> Db {
    let db = Db::open_at(&root.join("tempo.db")).unwrap();
    let id = db
        .upsert_sc_track("17", "Saved", "A", 156_000, None)
        .unwrap();
    db.like_track(id).unwrap();
    db.set_app_setting("sc_cache_limit_bytes", "123").unwrap();
    db
}

#[test]
fn restores_preferences_only_on_return_and_preserves_old_build_activity() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let db = seed(root);
    db.set_app_setting(
        NATIVE_STATE_SETTING,
        &json!({"settings":{"volume":0.5},"position":11}).to_string(),
    )
    .unwrap();
    for file in [
        "avatars/me.jpg",
        "avatars/artists/b.jpg",
        "sc_cache/17.mp3",
        "bin/other.exe",
    ] {
        let path = root.join(file);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, b"x").unwrap();
    }
    let dir = prepare(root, "1.7.0-beta2", "1.6.3", &prefs())
        .unwrap()
        .keep();
    assert!(dir.join("avatars/artists/b.jpg").is_file());
    assert!(!dir.join("sc_cache").exists());
    assert!(!dir.join("bin").exists());
    // The writer is still open in WAL mode at snapshot time.
    let saved = Db::open_at(&dir.join("tempo.db")).unwrap();
    assert_eq!(saved.list_liked_track_ids().unwrap().len(), 1);
    drop(saved);
    drop(db);
    let (old, pending) = open_profile(root, "1.6.3").unwrap();
    assert!(pending.settings().unwrap().is_none());
    old.set_app_setting("sc_cache_limit_bytes", "456").unwrap();
    old.set_app_setting(
        NATIVE_STATE_SETTING,
        &json!({"settings":{"volume":0.3},"position":35}).to_string(),
    )
    .unwrap();
    let other = old
        .upsert_sc_track("18", "New", "A", 123_000, None)
        .unwrap();
    old.like_track(other).unwrap();
    let list = old.create_playlist("Older build").unwrap();
    old.playlist_add_track(list.id, other).unwrap();
    fs::remove_file(root.join("avatars/me.jpg")).unwrap();
    drop(old);
    let (db, pending) = open_profile(root, "1.7.0").unwrap();
    assert!(root.join("avatars/me.jpg").is_file());
    assert_eq!(
        db.get_app_setting("sc_cache_limit_bytes").unwrap().unwrap(),
        "123"
    );
    assert_eq!(db.list_liked_track_ids().unwrap().len(), 2);
    assert_eq!(db.get_playlist_tracks(list.id).unwrap().len(), 1);
    let native: serde_json::Value =
        serde_json::from_str(&db.get_app_setting(NATIVE_STATE_SETTING).unwrap().unwrap()).unwrap();
    assert_eq!(native["settings"]["volume"], 0.5);
    assert_eq!(native["position"], 35);
    let restored = pending.settings().unwrap().unwrap();
    assert_eq!(restored.preferences, prefs());
    assert_eq!(restored.source_version, "1.7.0-beta2");
    assert!(!restored.database_recovered);
    pending.acknowledge().unwrap();
    assert!(dir.join("restored").exists());
    db.set_app_setting("sc_cache_limit_bytes", "789").unwrap();
    drop(db);
    let (db, pending) = open_profile(root, "1.7.1").unwrap();
    assert!(pending.settings().unwrap().is_none());
    assert_eq!(
        db.get_app_setting("sc_cache_limit_bytes").unwrap().unwrap(),
        "789"
    );
}

#[test]
fn beta3_receipt_survives_an_intermediate_stable_install() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let db = seed(root);
    let dir = prepare(root, "1.7.0-beta3", "1.6.2", &prefs())
        .unwrap()
        .keep();
    drop(db);

    // Older builds open tempo.db directly and do not read rollback receipts.
    let path = root.join("tempo.db");
    let older = Db::open_at(&path).unwrap();
    let track = older
        .upsert_sc_track("19", "New like", "B", 152_000, None)
        .unwrap();
    older.like_track(track).unwrap();
    drop(older);
    let stable = Db::open_at(&path).unwrap();
    let list = stable.create_playlist("On 1.6.3").unwrap();
    stable.playlist_add_track(list.id, track).unwrap();
    stable.set_app_setting("sc_cache_limit_bytes", "666").unwrap();
    drop(stable);

    for version in ["1.6.2", "1.6.3", "1.7.0-beta2"] {
        assert!(eligible(root, version).unwrap().is_empty());
    }
    let (returned, pending) = open_profile(root, "1.7.0-beta3").unwrap();
    let receipt = pending.settings().unwrap().unwrap();
    assert_eq!(receipt.source_version, "1.7.0-beta3");
    assert!(!receipt.database_recovered);
    assert_eq!(receipt.preferences, prefs());
    assert_eq!(returned.list_liked_track_ids().unwrap().len(), 2);
    assert_eq!(returned.get_playlist_tracks(list.id).unwrap().len(), 1);
    assert_eq!(
        returned
            .get_app_setting("sc_cache_limit_bytes")
            .unwrap()
            .unwrap(),
        "123"
    );
    assert!(dir.join("pending").exists());
    pending.acknowledge().unwrap();
    assert!(eligible(root, "1.7.0-beta3").unwrap().is_empty());
}

#[test]
fn only_missing_reset_or_corrupt_libraries_are_replaced() {
    for case in ["deleted", "reset", "damaged", "emptied"] {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let db = seed(root);
        let dir = prepare(root, "1.7.0", "1.6.3", &prefs()).unwrap().keep();
        drop(db);
        let path = root.join("tempo.db");
        match case {
            "damaged" => fs::write(&path, b"broken file").unwrap(),
            "emptied" => {
                let db = Db::open_at(&path).unwrap();
                db.with_conn(|conn| {
                    conn.execute_batch("DELETE FROM playlist_tracks; DELETE FROM tracks;")
                        .map_err(err)
                })
                .unwrap();
            }
            _ => {
                fs::remove_file(&path).unwrap();
                if case == "reset" {
                    drop(Db::open_at(&path).unwrap());
                }
            }
        }
        let (db, pending) = open_profile(root, "1.7.0").unwrap();
        let recovered = case != "emptied";
        assert_eq!(
            pending.settings().unwrap().unwrap().database_recovered,
            recovered
        );
        assert_eq!(
            db.list_liked_track_ids().unwrap().len(),
            if recovered { 1 } else { 0 }
        );
        if case == "damaged" {
            assert!(fs::read_dir(dir).unwrap().flatten().any(|entry| {
                fs::read(entry.path().join("tempo.db")).is_ok_and(|bytes| bytes == b"broken file")
            }));
        }
    }
}

#[test]
fn failed_launch_or_incomplete_capture_does_not_arm_a_restore() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let db = seed(root);
    assert!(prepare(root, "1.6.3", "1.7.0", &prefs()).is_err());
    assert!(prepare(root, "1.7.0", "1.6.3", &Preferences::new()).is_err());
    drop(prepare(root, "1.7.0", "1.6.3", &prefs()).unwrap());
    assert!(eligible(root, "1.7.0").unwrap().is_empty());
    drop(db);
}

#[test]
fn a_broken_backup_does_not_replace_or_block_a_working_library() {
    for name in ["manifest.json", "settings.json", "tempo.db"] {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let db = seed(root);
        let dir = prepare(root, "1.7.0", "1.6.3", &prefs()).unwrap().keep();
        db.set_app_setting("sc_cache_limit_bytes", "999").unwrap();
        drop(db);
        fs::write(dir.join(name), b"broken file").unwrap();
        let (db, pending) = open_profile(root, "1.7.1").unwrap();
        assert!(pending.settings().is_err());
        assert_eq!(
            db.get_app_setting("sc_cache_limit_bytes").unwrap().unwrap(),
            "999"
        );
        assert_eq!(db.list_liked_track_ids().unwrap().len(), 1);
        assert!(dir.join("pending").exists());
    }
}

#[test]
fn a_return_across_multiple_versions_consumes_the_newest_profile_once() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let db = seed(root);
    let first = prepare(root, "1.8.0", "1.7.0", &prefs()).unwrap().keep();
    let mut changed = prefs();
    changed.insert(SETTINGS.into(), r#"{"lang":"en"}"#.into());
    let second = prepare(root, "1.7.0", "1.6.3", &changed).unwrap().keep();
    drop(db);
    let (_db, pending) = open_profile(root, "1.8.1").unwrap();
    assert_eq!(pending.settings().unwrap().unwrap().preferences, prefs());
    pending.acknowledge().unwrap();
    assert!(first.join("restored").exists());
    assert!(second.join("restored").exists());
}
