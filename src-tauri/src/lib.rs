mod child;
mod flow_catalog;
mod flow_metrics;
#[cfg(debug_assertions)]
mod dev_perf;
mod commands;
mod artwork_thumbnail;
mod cached_lyrics_search;
mod custom_mixes;
mod library_identity;
mod database;
mod background_search;
mod pinterest_backgrounds;
mod discord;
mod hardware;
mod lyrics;
mod lyric_analysis;
mod vocal_analysis;
mod lrclib_publish;
mod metadata;
mod models;
mod scanner;
mod soundcloud;
mod waveform_cache;
mod audio_waveform;
mod soundcloud_web;
mod soundcloud_session;
mod soundcloud_capture_policy;
mod soundcloud_browser;
mod soundcloud_recording;
mod soundcloud_store;
mod recommendation_store;
mod recommendation_audio;
mod recommendation_preview;
mod artist_artwork;
mod tray;
mod updater;
mod service_status;
mod ytdlp;
mod youtube_music;
mod native_audio;
mod native_media;

use std::sync::Arc;

use tauri::{Emitter, Manager};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(updater::InstallerState::default())
        .register_uri_scheme_protocol("tempo-sc-playback", |_, request| soundcloud_browser::host_response(&request))
        .register_uri_scheme_protocol("tempo-sc-recording", |_, request| soundcloud_recording::host_response(&request))
        .plugin(
            // the saved window state must not resurrect native decorations
            // over the frameless windows configured in tauri.conf.json
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::all()
                        & !tauri_plugin_window_state::StateFlags::DECORATIONS,
                )
                // the mini player sizes and positions itself on every launch
                // (pill at the top edge); restoring a remembered geometry would
                // bring it back expanded or off-screen
                .with_denylist(&["mini-player", "mini-lyrics"])
                // These temporary WebViews must stay hidden. The plugin's
                // default state for an unseen label is visible=true, and its
                // restore path calls show() and set_focus() when VISIBLE is on.
                .with_filter(|label| {
                    !label.starts_with("tempo-soundcloud-playback-")
                        && !label.starts_with("sc-recording-")
                        && !label.starts_with("sc-web-fallback-")
                        && label != "sc-session-refresh"
                })
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        // autostart is opt-in from Settings; registering the plugin only makes
        // the capability available
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            let covers_dir = app.path().app_cache_dir()?.join("covers");
            let fonts_dir = data_dir.join("fonts");
            let backgrounds_dir = data_dir.join("backgrounds");
            let avatars_dir = data_dir.join("avatars");
            let sc_cache_dir = data_dir.join("sc_cache");
            let yt_cache_dir = data_dir.join("yt_cache");
            // Where the app keeps the tools it fetches for itself. Data, not
            // cache: losing it would mean a re-download for no reason.
            let bin_dir = data_dir.join("bin");
            std::fs::create_dir_all(&covers_dir)?;
            std::fs::create_dir_all(&fonts_dir)?;
            std::fs::create_dir_all(&backgrounds_dir)?;
            std::fs::create_dir_all(&avatars_dir)?;
            std::fs::create_dir_all(&sc_cache_dir)?;
            std::fs::create_dir_all(&yt_cache_dir)?;
            std::fs::create_dir_all(&bin_dir)?;
            let (db, recovery) = updater::rollback::open_profile(
                &data_dir, &app.package_info().version.to_string(),
            )?;
            app.manage(recovery);
            custom_mixes::init_schema(&db)?;
            app.manage(commands::AppState {
                db: Arc::new(db),
                covers_dir,
                fonts_dir,
                backgrounds_dir,
                avatars_dir,
                sc_cache_dir,
                yt_cache_dir,
                bin_dir,
            });
            {
                let state = app.state::<commands::AppState>();
                let change_app = app.handle().clone();
                library_identity::set_change_notifier(Arc::new(move || {
                    let _ = change_app.emit(soundcloud_store::LIBRARY_CHANGED_EVENT, String::new());
                }));
                let audio_analysis = Arc::new(lyric_analysis::AudioAnalysisStore::new(
                    state.db.clone(), state.sc_cache_dir.clone(), state.yt_cache_dir.clone(),
                ));
                app.manage(audio_analysis.clone());
                app.manage(Arc::new(vocal_analysis::VocalAnalysisStore::new(
                    state.db.clone(), audio_analysis,
                )));
                app.manage(Arc::new(recommendation_audio::RecommendationAudioStore::new(
                    state.db.clone(), state.sc_cache_dir.clone(), state.yt_cache_dir.clone(), state.bin_dir.clone(),
                )));
            }
            // The frontend resolves the persisted hardware/manual choice. No
            // model is fetched until an enabled analysis explicitly asks for it.
            app.manage(Arc::new(lyric_analysis::ModelManager::new(
                app.path().app_cache_dir()?, false, Some(app.handle().clone()),
            )?));
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                let state = handle.state::<commands::AppState>();
                soundcloud_store::startup_maintenance(&state.db, &state.sc_cache_dir, &state.covers_dir);
                commands::startup_rescan(handle.clone());
                commands::start_periodic_rescan(handle.clone());
                // Scan and fingerprint in sequence so startup does not compete with two library walks.
                if let Err(error) = library_identity::start_background_indexer(
                    state.db.clone(),
                    vec![state.sc_cache_dir.clone(), state.yt_cache_dir.clone()],
                ) {
                    eprintln!("Tempo could not start library fingerprinting: {error}");
                }
            });
            artist_artwork::start_automatic_lookup(app.handle().clone());
            native_audio::init(app.handle()).map_err(std::io::Error::other)?;
            native_media::start(app.handle());
            soundcloud_session::start_automatic_refresh(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            #[cfg(debug_assertions)]
            dev_perf::dev_perf_append,
            #[cfg(all(debug_assertions, windows))]
            dev_perf::dev_perf_start_trace,
            #[cfg(all(debug_assertions, windows))]
            dev_perf::dev_perf_stop_trace,
            cached_lyrics_search::search_cached_lyrics,
            commands::list_custom_mix_rules,
            commands::save_custom_mix_rule,
            commands::delete_custom_mix_rule,
            commands::get_custom_mix_candidates,
            commands::get_custom_mix_snapshot,
            commands::save_custom_mix_snapshot,
            commands::resolve_library_audio_path,
            native_audio::native_audio_command,
            native_audio::native_audio_snapshot,
            native_audio::get_track_playback_preferences,
            native_audio::set_track_playback_preferences,
            recommendation_store::record_listening_session,
            recommendation_store::get_recommendation_context,
            recommendation_store::record_recommendation_impressions,
            recommendation_store::save_recommendation_features,
            recommendation_store::merge_recommendation_feature_sections,
            recommendation_store::record_recommendation_action,
            recommendation_store::get_recommendation_generation,
            recommendation_store::save_recommendation_state,
            recommendation_store::get_recommendation_page,
            recommendation_store::save_recommendation_page,
            recommendation_store::merge_recommendation_groups,
            recommendation_store::resolve_recommendation_groups,
            recommendation_audio::recommendation_audio_feature,
            recommendation_audio::cancel_recommendation_audio_feature,
            tray::complete_listening_exit,
            hardware::get_lyrics_analysis_hardware,
            lyric_analysis::lyrics_analysis_status,
            lyric_analysis::lyrics_analysis_set_enabled,
            lyric_analysis::lyrics_analysis_ensure_model,
            lyric_analysis::lyrics_analysis_audio_identity,
            lyric_analysis::lyrics_analysis_get,
            lyric_analysis::lyrics_analysis_merge,
            vocal_analysis::lyrics_vocal_get,
            vocal_analysis::lyrics_vocal_merge,
            commands::get_library_folders,
            commands::get_track_metadata_original,
            commands::get_track_metadata_editor_state,
            commands::replace_local_track_audio,
            commands::get_library_cover,
            artwork_thumbnail::get_artwork_thumbnail,
            artwork_thumbnail::youtube_artwork,
            commands::update_local_track_metadata,
            commands::restore_track_metadata,
            commands::add_library_folder,
            commands::remove_library_folder,
            commands::rescan_folder,
            commands::rescan_library,
            commands::list_tracks,
            commands::library_tracks,
            commands::library_overview,
            commands::library_artist_plays,
            commands::count_tracks,
            commands::get_home_page_data,
            commands::get_flow_matches,
            commands::search_all,
            commands::list_albums,
            commands::get_album,
            commands::list_artists,
            commands::get_artist,
            commands::create_playlist,
            commands::rename_playlist,
            commands::delete_playlist,
            commands::list_playlists,
            commands::list_playlist_cover_previews,
            commands::list_playlist_play_stats,
            commands::record_playlist_start,
            commands::get_playlist,
            commands::playlist_add_track,
            commands::playlist_remove_track,
            commands::playlist_move_track,
            commands::bump_play_count,
            commands::record_history,
            commands::import_font,
            commands::import_background,
            background_search::search_backgrounds,
            background_search::get_background_provider_status,
            background_search::get_background_preview,
            background_search::save_selected_background,
            background_search::list_saved_backgrounds,
            commands::import_avatar,
            commands::set_playlist_pinned,
            commands::move_pinned_playlist,
            commands::list_favorites_order,
            commands::set_favorites_order,
            commands::get_app_setting,
            commands::set_app_setting,
            commands::get_track_lyrics,
            commands::get_analytics,
            commands::get_history,
            commands::get_listening_period,
            commands::get_year_recap,
            commands::clear_history,
            commands::get_covers_cache_info,
            commands::clear_covers_cache,
            commands::set_taskbar_progress,
            commands::sc_popular_tracks,
            commands::sc_search_tracks,
            flow_catalog::flow_catalog,
            flow_metrics::flow_metrics_log,
            commands::sc_search_playlists,
            commands::sc_search_artists,
            commands::sc_related_tracks,
            soundcloud::sc_recommendation_page,
            soundcloud::sc_recommendation_search,
            soundcloud::sc_recommendation_genre_search,
            commands::sc_get_playlist,
            commands::sc_get_artist,
            commands::sc_artist_tracks,
            commands::sc_artist_playlists,
            commands::sc_import_playlist,
            commands::sc_import_track,
            commands::sc_cache_tracks,
            commands::sc_cache_cancel,
            commands::ytdlp_status,
            commands::ytdlp_ensure,
            commands::ytdlp_search,
            commands::ytdlp_enrich,
            commands::ytdlp_search_collections,
            commands::ytdlp_browse,
            commands::ytdlp_open_collection,
            commands::find_yt_collection_row,
            commands::ytdlp_enrich_cancel,
            commands::ytdlp_cache,
            commands::upsert_yt_track,
            commands::ytdlp_resolve_one,
            commands::sc_artist_releases,
            commands::sc_import_artist,
            commands::sc_stream_url,
            commands::sc_waveform,
            audio_waveform::audio_waveform,
            commands::fetch_online_lyrics,
            commands::fetch_online_lyrics_all,
            commands::sc_get_playback,
            commands::sc_session_status,
            commands::sc_session_login,
            commands::sc_session_logout,
            commands::sc_capture_settings,
            commands::sc_set_capture_settings,
            commands::sc_get_cached_track_ids,
            commands::sc_precache,
            commands::sc_sweep_flow_cache,
            commands::sc_upsert_track,
            commands::add_sc_track_to_playlist,
            commands::sc_cache_info,
            commands::set_sc_cache_dir,
            commands::clear_sc_cache,
            commands::sc_set_cache_limit,
            commands::like_track,
            commands::unlike_track,
            commands::list_liked_track_ids,
            commands::flow_like_details,
            commands::get_top_tracks,
            commands::get_dormant_tracks,
            commands::get_hour_picks,
            commands::get_artist_tracks,
            commands::get_daily_minutes,
            commands::discord_set_presence,
            commands::discord_clear_presence,
            commands::upload_cover,
            commands::set_track_lyrics,
            commands::get_lyrics_override,
            commands::set_lyrics_override,
            commands::save_lyrics_editor_document,
            commands::publish_lyrics_to_lrclib,
            commands::set_lyrics_override_offset,
            commands::clear_lyrics_override,
            commands::toggle_favorite_artist,
            commands::list_favorite_artists,
            commands::is_favorite_artist,
            commands::toggle_favorite_album,
            commands::list_favorite_albums,
            commands::is_favorite_album,
            commands::import_artist_image,
            artist_artwork::search_artist_images,
            artist_artwork::save_artist_image_from_url,
            commands::export_playlist_m3u8,
            commands::export_tracks_m3u8,
            commands::import_playlist_m3u8,
            commands::hide_track,
            commands::unhide_track,
            commands::list_hidden_tracks,
            commands::reveal_in_file_manager,
            commands::set_close_to_tray,
            commands::set_tray_labels,
            commands::list_tracks_needing_loudness,
            commands::count_tracks_needing_loudness,
            commands::set_track_loudness,
            updater::updater_releases,
            updater::updater_latest,
            service_status::check_services,
            updater::updater_download,
            updater::updater_install,
            updater::updater_restore_settings,
            updater::updater_finish_restore,
            updater::updater_discard
        ])
        .on_window_event(|window, event| {
            // Parking the UI leaves the native audio actor and mini player alive.
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" && tray::close_to_tray() {
                    api.prevent_close();
                    let _ = window.hide();
                } else if window.label() == "main" {
                    api.prevent_close();
                    tray::request_exit(window.app_handle());
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            if matches!(&event, tauri::RunEvent::Exit) {
                library_identity::cancel_background_indexer();
            }
            if let tauri::RunEvent::ExitRequested { api, .. } = event {
                if !tray::exit_ready() {
                    api.prevent_exit();
                    tray::request_exit(app);
                }
            }
        });
}
