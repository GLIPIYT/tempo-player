use std::sync::mpsc::{self, Receiver, TryRecvError};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::Value;
use tauri::{async_runtime, AppHandle};

use super::models::NativeSettings;
use super::output::{OutputEngine, OutputSettings};
use super::resolver::{self, PreparedTrack, PreparedTransport};
use crate::soundcloud_browser::{self, BrowserEvent, BrowserPlayback, BrowserSettings};

const MAX_PREPARATIONS: usize = 2;
const FADE_IN: Duration = Duration::from_millis(820);
const FADE_OUT: Duration = Duration::from_millis(440);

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
    level: f64,
    fade: Option<BrowserFade>,
}

struct BrowserFade {
    from: f64,
    to: f64,
    started: Instant,
    duration: Duration,
}

impl BrowserPreview {
    fn fade_out(&mut self) {
        if self.fade.as_ref().is_none_or(|fade| fade.to != 0.0) {
            self.fade = Some(BrowserFade {
                from: self.level,
                to: 0.0,
                started: Instant::now(),
                duration: FADE_OUT,
            });
        }
    }

    fn update(&mut self, settings: &NativeSettings) -> bool {
        for _ in 0..64 {
            match self.events.try_recv() {
                Ok(BrowserEvent::Finished | BrowserEvent::Failed(_))
                | Err(TryRecvError::Disconnected) => return false,
                Err(TryRecvError::Empty) => break,
                Ok(_) => {}
            }
        }
        if let Some(fade) = &self.fade {
            let progress = (fade.started.elapsed().as_secs_f64() / fade.duration.as_secs_f64()).min(1.0);
            self.level = fade.from + (fade.to - fade.from) * progress;
            if self.configure(settings).is_err() {
                return false;
            }
            if progress == 1.0 {
                self.fade = None;
                return self.level > 0.0;
            }
        }
        true
    }

    fn configure(&self, settings: &NativeSettings) -> Result<(), String> {
        self.handle.configure(browser_settings(settings, self.level))
    }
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
    ready: Option<(PreparedTrack, f64)>,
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
        self.fade_out(app, engine);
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
        self.cancel_preparation(app);
        self.browser = None;
        engine.stop();
    }

    pub fn fade_out(&mut self, app: &AppHandle, engine: &mut OutputEngine) {
        self.cancel_preparation(app);
        if let Some(browser) = self.browser.as_mut() {
            browser.fade_out();
        }
        engine.fade_out(FADE_OUT);
    }

    fn cancel_preparation(&mut self, app: &AppHandle) {
        self.generation = self.generation.wrapping_add(1);
        self.waiting = None;
        self.ready = None;
        if let Some(startup) = self.browser_start.take() {
            startup.task.abort();
            soundcloud_browser::close_all(app);
        }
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
                Ok(prepared) => self.ready = Some((prepared, position)),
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
        if self.browser.is_none() && engine.outgoing_clock().is_none() {
            if let Some((prepared, position)) = self.ready.take() {
                self.install(app, engine, prepared, position, settings);
            }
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
                    engine.install(audio, true, FADE_IN.as_secs_f64(), false, output_settings(settings))
                {
                    eprintln!("[tempo recap] could not play preview: {error}");
                }
            }
            PreparedTransport::Browser(descriptor) => {
                let app = app.clone();
                let settings = browser_settings(settings, 0.0);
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
                        level: 0.0,
                        fade: None,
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
                    match result.and_then(|mut preview| {
                        preview.configure(settings)?;
                        preview.handle.play()?;
                        preview.fade = Some(BrowserFade {
                            from: 0.0,
                            to: 1.0,
                            started: Instant::now(),
                            duration: FADE_IN,
                        });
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
        if self.browser.as_mut().is_some_and(|preview| !preview.update(settings)) {
            self.browser = None;
        }
    }

    pub fn configure(&self, engine: &mut OutputEngine, settings: &NativeSettings) {
        if self.locked() {
            engine.configure(output_settings(settings));
            if let Some(preview) = self.browser.as_ref() {
                let _ = preview.configure(settings);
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

fn browser_settings(settings: &NativeSettings, level: f64) -> BrowserSettings {
    BrowserSettings {
        volume: f64::from(settings.volume) * level,
        playback_rate: 1.0,
        preserve_pitch: settings.preserve_pitch,
        normalize: settings.normalize,
        equalizer_enabled: settings.equalizer_enabled,
        equalizer_gains: settings.equalizer_gains,
        spectrum_enabled: false,
    }
}
