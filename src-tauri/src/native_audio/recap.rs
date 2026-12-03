use std::sync::mpsc::{self, Receiver, TryRecvError};
use std::thread;

use serde_json::Value;
use tauri::{async_runtime, AppHandle};

use super::models::NativeSettings;
use super::output::{OutputEngine, OutputSettings};
use super::resolver::{self, PreparedTrack, PreparedTransport};
use crate::soundcloud_browser::{self, BrowserEvent, BrowserPlayback, BrowserSettings};

const MAX_PREPARATIONS: usize = 2;

struct Request {
    track: Value,
    position: f64,
    settings: NativeSettings,
}

struct Preparation {
    generation: u64,
    position: f64,
    result: Receiver<Result<PreparedTrack, String>>,
}

struct BrowserPreview {
    handle: BrowserPlayback,
    events: Receiver<BrowserEvent>,
}

struct BrowserStartup {
    task: async_runtime::JoinHandle<()>,
    result: Receiver<Result<BrowserPreview, String>>,
}

/// Temporarily uses the existing device while the regular queue is paused.
/// The actor never reports the recap's clocks, tracks, or sessions as library playback.
#[derive(Default)]
pub(super) struct RecapTransport {
    session: Option<String>,
    blocking: bool,
    generation: u64,
    waiting: Option<Request>,
    preparations: Vec<Preparation>,
    browser_start: Option<BrowserStartup>,
    browser: Option<BrowserPreview>,
}

impl RecapTransport {
    pub fn locked(&self) -> bool {
        self.session.is_some()
    }

    pub fn owns(&self, session: &str) -> bool {
        self.session.as_deref() == Some(session)
    }

    pub fn blocks_ordinary_playback(&self) -> bool {
        self.locked() && self.blocking
    }

    pub fn lock(&mut self, session: String, blocking: bool) {
        self.session = Some(session);
        self.blocking = blocking;
    }

    pub fn unlock(&mut self, app: &AppHandle, engine: &mut OutputEngine) {
        self.stop(app, engine);
        self.session = None;
    }

    pub fn play(
        &mut self,
        app: &AppHandle,
        engine: &mut OutputEngine,
        track: Value,
        position: f64,
        mut settings: NativeSettings,
    ) {
        self.stop(app, engine);
        settings.cache_before_play = false;
        settings.playback_rate = 1.0;
        self.waiting = Some(Request {
            track,
            position,
            settings,
        });
        self.prepare_next(app);
    }

    pub fn stop(&mut self, app: &AppHandle, engine: &mut OutputEngine) {
        self.generation = self.generation.wrapping_add(1);
        self.waiting = None;
        self.browser = None;
        if let Some(startup) = self.browser_start.take() {
            startup.task.abort();
            soundcloud_browser::close_all(app);
        }
        engine.stop();
    }

    fn prepare_next(&mut self, app: &AppHandle) {
        if self.preparations.len() >= MAX_PREPARATIONS {
            return;
        }
        let Some(Request {
            track,
            position,
            settings,
        }) = self.waiting.take()
        else {
            return;
        };
        let app = app.clone();
        let (sender, result) = mpsc::channel();
        match thread::Builder::new()
            .name("tempo-recap-prepare".into())
            .spawn(move || {
                let prepared = resolver::prepare_track(app, track, settings, position, false);
                let _ = sender.send(prepared);
            }) {
            Ok(_) => self.preparations.push(Preparation {
                generation: self.generation,
                position,
                result,
            }),
            Err(error) => eprintln!("[tempo recap] could not start audio preparation: {error}"),
        }
    }

    pub fn tick(&mut self, app: &AppHandle, engine: &mut OutputEngine, settings: &NativeSettings) {
        let mut ready = None;
        let current = self.session.as_ref().map(|_| self.generation);
        self.preparations
            .retain(|pending| match pending.result.try_recv() {
                Ok(result) => {
                    if current == Some(pending.generation) {
                        ready = Some((result, pending.position));
                    }
                    false
                }
                Err(TryRecvError::Disconnected) => false,
                Err(TryRecvError::Empty) => true,
            });
        if !self.locked() {
            return;
        }
        self.prepare_next(app);
        if let Some((result, position)) = ready {
            match result {
                Ok(prepared) => self.install(app, engine, prepared, position, settings),
                Err(error) => eprintln!("[tempo recap] preview source unavailable: {error}"),
            }
        }
        self.poll_browser(settings);
        if let Err(error) = engine.tick() {
            eprintln!("[tempo recap] preview output failed: {error}");
        }
        if engine.ended() {
            engine.stop();
        }
    }

    fn install(
        &mut self,
        app: &AppHandle,
        engine: &mut OutputEngine,
        prepared: PreparedTrack,
        position: f64,
        settings: &NativeSettings,
    ) {
        match prepared.transport {
            PreparedTransport::Native(audio) => {
                if let Err(error) =
                    engine.install(audio, true, 0.18, false, output_settings(settings))
                {
                    eprintln!("[tempo recap] could not play preview: {error}");
                }
            }
            PreparedTransport::Browser(descriptor) => {
                let app = app.clone();
                let settings = browser_settings(settings);
                let generation = self.generation;
                let (sender, result) = mpsc::channel();
                let task = async_runtime::spawn(async move {
                    let (events, receiver) = mpsc::channel();
                    let started = soundcloud_browser::start(
                        app, descriptor, settings, position, false, generation, events,
                    )
                    .await
                    .map(|handle| BrowserPreview {
                        handle,
                        events: receiver,
                    });
                    let _ = sender.send(started);
                });
                self.browser_start = Some(BrowserStartup { task, result });
            }
        }
    }

    fn poll_browser(&mut self, settings: &NativeSettings) {
        if let Some(start) = self.browser_start.as_ref() {
            match start.result.try_recv() {
                Ok(result) => {
                    self.browser_start = None;
                    match result.and_then(|preview| {
                        preview.handle.configure(browser_settings(settings))?;
                        preview.handle.play()?;
                        Ok(preview)
                    }) {
                        Ok(preview) => self.browser = Some(preview),
                        Err(error) => {
                            eprintln!("[tempo recap] SoundCloud preview unavailable: {error}")
                        }
                    }
                }
                Err(TryRecvError::Disconnected) => self.browser_start = None,
                Err(TryRecvError::Empty) => {}
            }
        }
        if let Some(preview) = self.browser.as_ref() {
            for _ in 0..64 {
                match preview.events.try_recv() {
                    Ok(BrowserEvent::Finished | BrowserEvent::Failed(_))
                    | Err(TryRecvError::Disconnected) => {
                        self.browser = None;
                        break;
                    }
                    Err(TryRecvError::Empty) => break,
                    Ok(_) => {}
                }
            }
        }
    }

    pub fn configure(&self, engine: &mut OutputEngine, settings: &NativeSettings) {
        if self.locked() {
            engine.configure(output_settings(settings));
            if let Some(preview) = self.browser.as_ref() {
                let _ = preview.handle.configure(browser_settings(settings));
            }
        }
    }
}

fn output_settings(settings: &NativeSettings) -> OutputSettings {
    OutputSettings {
        volume: settings.volume,
        playback_rate: 1.0,
        preserve_pitch: settings.preserve_pitch,
        normalize: settings.normalize,
        equalizer_enabled: settings.equalizer_enabled,
        equalizer_gains: settings.equalizer_gains,
    }
}

fn browser_settings(settings: &NativeSettings) -> BrowserSettings {
    BrowserSettings {
        volume: f64::from(settings.volume),
        playback_rate: 1.0,
        preserve_pitch: settings.preserve_pitch,
        normalize: settings.normalize,
        equalizer_enabled: settings.equalizer_enabled,
        equalizer_gains: settings.equalizer_gains,
        spectrum_enabled: false,
    }
}
