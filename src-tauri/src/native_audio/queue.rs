use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::atomic::{AtomicU64, Ordering};

use super::models::{RepeatMode, TrackPayload, MAX_QUEUE_ITEMS};

static QUEUE_REVISION: AtomicU64 = AtomicU64::new(1);
static ENTRY_SEQUENCE: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueEntry {
    pub id: String,
    pub track: Value,
}

impl QueueEntry {
    fn new(track: Value) -> Self {
        let sequence = ENTRY_SEQUENCE.fetch_add(1, Ordering::Relaxed);
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or_default();
        Self {
            id: format!("{nanos:x}-{sequence:x}"),
            track,
        }
    }

    pub fn identity_key(&self) -> String {
        TrackPayload(self.track.clone()).identity_key()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct NativeQueue {
    #[serde(skip)]
    revision: u64,
    base: Vec<QueueEntry>,
    items: Vec<QueueEntry>,
    index: Option<usize>,
    shuffled: bool,
}

impl NativeQueue {
    // Advancing the cursor changes playback, but not the track list. Only
    // mutations of that list require a fresh WebView payload.
    fn touch(&mut self) {
        self.revision = QUEUE_REVISION.fetch_add(1, Ordering::Relaxed);
    }

    pub fn revision(&self) -> u64 { self.revision }

    pub fn sanitize(&mut self) {
        self.touch();
        if self.base.len() > MAX_QUEUE_ITEMS {
            self.base.truncate(MAX_QUEUE_ITEMS);
        }
        if self.items.len() > MAX_QUEUE_ITEMS {
            self.items.truncate(MAX_QUEUE_ITEMS);
        }
        let mut base_ids = std::collections::HashSet::new();
        self.base.retain(|entry| {
            !entry.id.is_empty()
                && base_ids.insert(entry.id.clone())
                && TrackPayload::parse(entry.track.clone()).is_ok()
        });
        let mut item_ids = std::collections::HashSet::new();
        let valid_items = self.items.len() == self.base.len()
            && self.items.iter().all(|entry| {
                base_ids.contains(&entry.id)
                    && item_ids.insert(entry.id.clone())
                    && TrackPayload::parse(entry.track.clone()).is_ok()
            });
        if !valid_items {
            self.items = self.base.clone();
            self.shuffled = false;
        }
        // A queue saved by an older version may have the uploader picture
        // but no cover, including on the active item before playback resumes.
        for entry in self.base.iter_mut().chain(&mut self.items) {
            let track = &mut entry.track;
            if track["source"] == "soundcloud"
                && track["coverPath"].as_str().is_none_or(|value| value.trim().is_empty())
                && track["artistAvatarUrl"].as_str().is_some_and(crate::soundcloud::uploaded_avatar)
            {
                track["coverPath"] = track["artistAvatarUrl"].clone();
            }
        }
        self.index = self.index.filter(|index| *index < self.items.len());
        if self.items.is_empty() {
            self.index = None;
        }
        if !self.items.is_empty() && self.index.is_none() {
            self.index = Some(0);
        }
    }

    pub fn items(&self) -> &[QueueEntry] {
        &self.items
    }
    pub fn tracks(&self) -> Vec<Value> {
        self.items.iter().map(|entry| entry.track.clone()).collect()
    }
    pub fn len(&self) -> usize {
        self.items.len()
    }
    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }
    pub fn index(&self) -> i64 {
        self.index.map(|value| value as i64).unwrap_or(-1)
    }
    pub fn current(&self) -> Option<&QueueEntry> {
        self.index.and_then(|index| self.items.get(index))
    }
    pub fn replace(&mut self, tracks: Vec<Value>, start_index: usize) -> Result<(), String> {
        if tracks.len() > MAX_QUEUE_ITEMS {
            return Err(format!("queue exceeds {MAX_QUEUE_ITEMS} tracks"));
        }
        self.touch();
        let entries: Vec<_> = tracks.into_iter().map(QueueEntry::new).collect();
        if entries.is_empty() {
            self.base.clear();
            self.items.clear();
            self.index = None;
            return Ok(());
        }
        let start = start_index.min(entries.len() - 1);
        self.base = entries;
        // The Home wheel may already show a shuffled order. Use it once,
        // but retain the canonical base for switching shuffle off.
        if self.shuffled && self.base.iter().all(|e| e.track["homeMixRank"].is_u64()) {
            let selected = self.base[start].id.clone();
            self.items = self.base.clone();
            self.items.sort_by_key(|e| e.track["homeMixRank"].as_u64());
            self.index = self.items.iter().position(|e| e.id == selected);
        } else if self.shuffled {
            let head_id = self.base[start].id.clone();
            let rest: Vec<_> = self
                .base
                .iter()
                .filter(|entry| entry.id != head_id)
                .cloned()
                .collect();
            self.items = shuffled_queue(Some(self.base[start].clone()), rest);
            self.index = Some(0);
        } else {
            self.items = self.base.clone();
            self.index = Some(start);
        }
        Ok(())
    }

    /// Select within the existing order. A delayed click must not start a
    /// different song after an edit, queue switch or shuffle.
    pub fn select(&mut self, index: usize, track_key: &str) -> Option<QueueEntry> {
        let entry = self.items.get(index)?;
        if entry.identity_key() != track_key {
            return None;
        }
        self.index = Some(index);
        Some(entry.clone())
    }

    pub fn next(&mut self, repeat: RepeatMode) -> Option<QueueEntry> {
        let index = self.index?;
        if index + 1 < self.items.len() {
            self.index = Some(index + 1);
            return self.current().cloned();
        }
        if repeat == RepeatMode::All && !self.items.is_empty() {
            self.index = Some(0);
            return self.current().cloned();
        }
        None
    }

    pub fn previous(&mut self, repeat: RepeatMode) -> Option<QueueEntry> {
        let index = self.index?;
        if index > 0 {
            self.index = Some(index - 1);
            return self.current().cloned();
        }
        if repeat == RepeatMode::All && !self.items.is_empty() {
            self.index = Some(self.items.len() - 1);
            return self.current().cloned();
        }
        None
    }

    pub fn peek_next(&self, repeat: RepeatMode) -> Option<QueueEntry> {
        let index = self.index?;
        if index + 1 < self.items.len() {
            return self.items.get(index + 1).cloned();
        }
        if repeat == RepeatMode::All {
            return self.items.first().cloned();
        }
        None
    }

    pub fn append(&mut self, track: Value, next: bool) -> Result<QueueEntry, String> {
        if self.items.len() >= MAX_QUEUE_ITEMS {
            return Err(format!("queue exceeds {MAX_QUEUE_ITEMS} tracks"));
        }
        self.touch();
        let entry = QueueEntry::new(track);
        if self.items.is_empty() {
            self.base.push(entry.clone());
            self.items.push(entry.clone());
            self.index = Some(0);
            return Ok(entry);
        }
        if next {
            let insert_at = self
                .index
                .map(|index| index + 1)
                .unwrap_or(self.items.len());
            self.items.insert(insert_at, entry.clone());
            let current_id = insert_at
                .checked_sub(1)
                .and_then(|index| self.items.get(index))
                .map(|item| item.id.as_str());
            if let Some(base_at) =
                current_id.and_then(|id| self.base.iter().position(|item| item.id == id))
            {
                self.base.insert(base_at + 1, entry.clone());
            } else {
                self.base.push(entry.clone());
            }
        } else {
            self.base.push(entry.clone());
            self.items.push(entry.clone());
        }
        Ok(entry)
    }

    // Queue entry IDs survive reordering and distinguish two tabs playing the
    // same recording. No serialized copy of the queue is needed for the guard.
    pub fn flow_cursor(&self) -> Option<String> {
        let current = self.current()?;
        let last = self.items.last()?;
        if current.track["homeMixKey"] != "mix" && last.track["homeMixKey"] != "mix"
            && !self.items.iter().any(|entry| entry.track["homeMixKey"] == "mix")
        {
            return None;
        }
        Some(format!("{}:{}:{}:{}", current.id, last.id, self.index?, self.len()))
    }

    pub fn extend_flow(&mut self, tracks: Vec<Value>, refresh: bool) -> Result<(), String> {
        let Some(index) = self.index else { return Ok(()) };
        if tracks.len() > 64 || tracks.iter().any(|track| track["homeMixKey"] != "mix") {
            return Err("invalid flow batch".into());
        }
        let drop_ids: std::collections::HashSet<String> = self.items.iter().enumerate()
            .filter(|(i, entry)| entry.track["homeMixKey"] == "mix"
                && (*i < index.saturating_sub(24) || (refresh && *i > index)))
            .map(|(_, entry)| entry.id.clone())
            .collect();
        if self.items.len() - drop_ids.len() + tracks.len() > MAX_QUEUE_ITEMS {
            return Err(format!("queue exceeds {MAX_QUEUE_ITEMS} tracks"));
        }
        self.touch();
        let removed = self.items[..index].iter().filter(|e| drop_ids.contains(&e.id)).count();
        self.items.retain(|entry| !drop_ids.contains(&entry.id));
        self.base.retain(|entry| !drop_ids.contains(&entry.id));
        self.index = Some(index - removed);
        for track in tracks {
            self.append(track, false)?;
        }
        Ok(())
    }

    /// Swap two generated Flow entries beyond the five generated entries the
    /// listener can see next. Manual queue additions do not consume that
    /// visible window. Entry IDs are kept intact so the shuffle base and the
    /// active ordering continue to refer to the same queue records.
    pub fn swap_flow_tail(&mut self, first: &str, second: &str) -> bool {
        if first.trim().is_empty() || second.trim().is_empty() || first == second {
            return false;
        }
        let Some(current_index) = self.index else { return false };
        if self.items.get(current_index).is_none_or(|entry| entry.track["homeMixKey"] != "mix") {
            return false;
        }

        fn generated_key(entry: &QueueEntry) -> Option<&str> {
            if entry.track["homeMixKey"] != "mix" { return None; }
            entry.track["flowEntry"].as_str().filter(|key| !key.trim().is_empty())
        }
        fn unique_index(entries: &[QueueEntry], matches: impl Fn(&QueueEntry) -> bool) -> Option<usize> {
            let mut found = entries.iter().enumerate()
                .filter_map(|(index, entry)| matches(entry).then_some(index));
            let index = found.next()?;
            found.next().is_none().then_some(index)
        }
        let find = |key: &str| unique_index(&self.items, |entry| generated_key(entry) == Some(key));
        let (Some(first_index), Some(second_index)) = (find(first), find(second)) else {
            return false;
        };
        let visible_end = self.items.iter().enumerate().skip(current_index + 1)
            .filter(|(_, entry)| generated_key(entry).is_some())
            .take(5)
            .last()
            .map(|(index, _)| index)
            .unwrap_or(current_index);
        if first_index <= visible_end || second_index <= visible_end {
            return false;
        }

        let first_entry = &self.items[first_index];
        let second_entry = &self.items[second_index];
        if first_entry.track["flowPick"] != second_entry.track["flowPick"]
            || first_entry.track["flowSpacing"] != second_entry.track["flowSpacing"]
        {
            return false;
        }
        let base_index = |id: &str| unique_index(&self.base, |entry| entry.id == id);
        let (Some(base_first), Some(base_second)) = (base_index(&first_entry.id), base_index(&second_entry.id)) else {
            return false;
        };

        self.items.swap(first_index, second_index);
        self.base.swap(base_first, base_second);
        self.touch();
        true
    }

    pub fn move_item(&mut self, from: usize, to: usize) {
        let len = self.items.len();
        if from >= len || to >= len || from == to {
            return;
        }
        self.touch();
        let moved = self.items.remove(from);
        self.items.insert(to, moved.clone());
        if let Some(base_at) = self.base.iter().position(|entry| entry.id == moved.id) {
            self.base.remove(base_at);
            if to > 0 {
                let predecessor = self.items.get(to - 1).map(|entry| entry.id.as_str());
                if let Some(predecessor_at) =
                    predecessor.and_then(|id| self.base.iter().position(|entry| entry.id == id))
                {
                    self.base.insert(predecessor_at + 1, moved);
                } else {
                    self.base.push(moved);
                }
            } else {
                let successor = self.items.get(to + 1).map(|entry| entry.id.as_str());
                if let Some(successor_at) =
                    successor.and_then(|id| self.base.iter().position(|entry| entry.id == id))
                {
                    self.base.insert(successor_at, moved);
                } else {
                    self.base.push(moved);
                }
            }
        }
        if let Some(index) = self.index.as_mut() {
            if from == *index {
                *index = to;
            } else if from < *index && to >= *index {
                *index -= 1;
            } else if from > *index && to <= *index {
                *index += 1;
            }
        }
    }

    pub fn remove(&mut self, index: usize) -> Option<bool> {
        if index >= self.items.len() {
            return None;
        }
        self.touch();
        let was_current = self.index == Some(index);
        let removed = self.items.remove(index);
        if let Some(base_at) = self.base.iter().position(|entry| entry.id == removed.id) {
            self.base.remove(base_at);
        }
        if let Some(current) = self.index.as_mut() {
            if index < *current {
                *current -= 1;
            } else if index == *current && *current >= self.items.len() {
                *current = self.items.len().checked_sub(1).unwrap_or(0);
            }
        }
        if self.items.is_empty() {
            self.index = None;
        }
        Some(was_current)
    }

    pub fn clear(&mut self) {
        self.touch();
        self.base.clear();
        self.items.clear();
        self.index = None;
    }

    pub fn set_shuffled(&mut self, on: bool) {
        if on == self.shuffled {
            return;
        }
        self.touch();
        self.shuffled = on;
        if self.items.len() <= 1 {
            return;
        }
        if on {
            let current = self.current().cloned();
            let current_id = current.as_ref().map(|entry| entry.id.clone());
            let rest: Vec<_> = self
                .items
                .iter()
                .filter(|entry| Some(&entry.id) != current_id.as_ref())
                .cloned()
                .collect();
            self.items = shuffled_queue(current, rest);
            self.index = Some(0);
        } else {
            let current_id = self.current().map(|entry| entry.id.clone());
            self.items = self.base.clone();
            self.index = current_id
                .as_ref()
                .and_then(|id| self.items.iter().position(|entry| &entry.id == id))
                .or_else(|| (!self.items.is_empty()).then_some(0));
        }
    }

    pub fn update_track(&mut self, payload: Value) -> Result<bool, String> {
        let incoming = TrackPayload::parse(payload)?;
        let key = incoming.identity_key();
        let mut changed = false;
        let merge = |old: &Value| {
            let mut object = old.as_object().cloned().unwrap_or_default();
            if let Some(update) = incoming.0.as_object() {
                for (key, value) in update {
                    object.insert(key.clone(), value.clone());
                }
            }
            Value::Object(object)
        };
        for entry in &mut self.base {
            if entry.identity_key() == key {
                entry.track = merge(&entry.track);
                changed = true;
            }
        }
        for entry in &mut self.items {
            if entry.identity_key() == key {
                entry.track = merge(&entry.track);
                changed = true;
            }
        }
        if changed { self.touch(); }
        Ok(changed)
    }

    pub fn update_entry(&mut self, id: &str, track: Value) {
        let mut changed = false;
        for entry in self.base.iter_mut().chain(self.items.iter_mut()) {
            if entry.id == id && entry.track != track {
                entry.track = track.clone();
                changed = true;
            }
        }
        if changed { self.touch(); }
    }
}

fn is_flow_pick(entry: &QueueEntry) -> bool {
    entry.track["homeMixKey"] == "mix"
        && entry.track["source"] == "soundcloud"
        && entry.track["flowPick"].as_bool().unwrap_or_else(|| entry.track["dbId"].is_null())
}

fn flow_artist(entry: &QueueEntry) -> &str {
    entry.track["flowArtist"].as_str()
        .or_else(|| entry.track["artists"][0].as_str())
        .unwrap_or_default()
}

// Match ArtistWindow in the UI when shuffle is toggled during playback.
// The first entry stays selected. Swap only equivalent generated slots.
fn spread_flow_artists(items: &mut [QueueEntry]) {
    for i in 1..items.len() {
        if items[i].track["homeMixKey"] != "mix" {
            continue;
        }
        let priority = |entry: &QueueEntry| {
            let artist = flow_artist(entry);
            if artist.is_empty() {
                return 9;
            }
            let mut seen = false;
            for (offset, past) in items[..i].iter().rev().take(23).enumerate() {
                if artist != flow_artist(past) {
                    continue;
                }
                if offset < 7 {
                    return offset + 1;
                }
                if seen {
                    return 8;
                }
                seen = true;
            }
            9
        };
        let mut best = i;
        let mut score = priority(&items[i]);
        let pick = is_flow_pick(&items[i]);
        for j in i + 1..items.len().min(i + 36) {
            if score == 9 {
                break;
            }
            if items[j].track["homeMixKey"] == "mix" && is_flow_pick(&items[j]) == pick {
                let next = priority(&items[j]);
                if next > score {
                    best = j;
                    score = next;
                }
            }
        }
        items.swap(i, best);
    }
}

fn shuffled_queue(head: Option<QueueEntry>, mut rest: Vec<QueueEntry>) -> Vec<QueueEntry> {
    shuffle(&mut rest);
    let mut result = Vec::with_capacity(rest.len() + 1);
    let flow = head
        .as_ref()
        .is_some_and(|entry| entry.track["homeMixKey"] == "mix");
    let spacing = head.as_ref().and_then(|entry| entry.track["flowSpacing"].as_u64())
        .filter(|gap| (1..=10).contains(gap));
    let mut gap = spacing.unwrap_or(2) - u64::from(!head.as_ref().is_some_and(is_flow_pick));
    result.extend(head);
    if !flow {
        result.extend(rest);
        return result;
    }

    // Same spacing as the browser player. Keep the current song first.
    let (picks, own): (Vec<_>, Vec<_>) = rest.into_iter().partition(is_flow_pick);
    let mut picks = picks.into_iter();
    if gap == 0 {
        result.extend(picks.next());
        gap = spacing.unwrap_or(2);
    }
    let mut next_gap = 3;
    for entry in own {
        result.push(entry);
        gap -= 1;
        if gap == 0 {
            result.extend(picks.next());
            gap = spacing.unwrap_or(next_gap);
            next_gap = 5 - next_gap;
        }
    }
    result.extend(picks);
    spread_flow_artists(&mut result);
    result
}

fn shuffle<T>(items: &mut [T]) {
    if items.len() < 2 {
        return;
    }
    let mut state = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_nanos() as u64)
        .unwrap_or(0)
        ^ ENTRY_SEQUENCE
            .fetch_add(1, Ordering::Relaxed)
            .rotate_left(23);
    for index in (1..items.len()).rev() {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        let other = (state as usize) % (index + 1);
        items.swap(index, other);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn flow_track(entry: &str, pick: bool, spacing: u64) -> Value {
        json!({
            "homeMixKey": "mix", "flowEntry": entry, "flowPick": pick,
            "flowSpacing": spacing, "source": "soundcloud", "sourceId": entry
        })
    }

    #[test]
    fn artist_spacing_preserves_the_head_manual_tracks_and_source_slots() {
        let mut entries: Vec<_> = ["a", "a", "b", "c", "d", "a"]
            .into_iter().enumerate()
            .map(|(i, artist)| QueueEntry::new(json!({
                "flowArtist": artist, "homeMixKey": if i == 3 { "manual" } else { "mix" },
                "source": "soundcloud", "flowPick": i != 2, "sourceId": i.to_string()
            }))).collect();
        spread_flow_artists(&mut entries);
        assert_eq!(entries[0].track["sourceId"], "0");
        assert_eq!(entries[1].track["sourceId"], "4");
        assert_eq!(entries[2].track["sourceId"], "2");
        assert_eq!(entries[3].track["sourceId"], "3");
    }

    #[test]
    fn shuffled_flow_keeps_spacing_and_selected_head() {
        let mut queue = NativeQueue::default();
        let tracks: Vec<_> = (0..14)
            .map(|n| {
                json!({
                    "source": if n < 10 { "local" } else { "soundcloud" },
                    "sourceId": n.to_string(), "homeMixKey":"mix"
                })
            })
            .collect();
        queue.set_shuffled(true);
        queue.replace(tracks, 1).unwrap();
        let slots = |q: &NativeQueue| {
            q.items()
                .iter()
                .enumerate()
                .filter_map(|(i, e)| (e.track["source"] == "soundcloud").then_some(i))
                .collect::<Vec<_>>()
        };
        assert_eq!(slots(&queue), vec![2, 6, 9, 13]);
        assert_eq!(queue.current().unwrap().identity_key(), "local:1");
        queue.set_shuffled(false);
        queue.select(10, "soundcloud:10").unwrap();
        queue.set_shuffled(true);
        assert_eq!(slots(&queue), vec![0, 3, 7, 10]);
        assert_eq!(queue.len(), 14);
    }

    #[test]
    fn selecting_preserves_shuffled_and_original_order_and_rejects_stale_clicks() {
        let mut queue = NativeQueue::default();
        let tracks = (0..5)
            .map(|n| json!({"source":"local", "sourceId":n.to_string(), "homeMixKey":"mix"}))
            .collect();
        queue.set_shuffled(true);
        queue.replace(tracks, 2).unwrap();
        queue
            .append(json!({"source":"soundcloud", "sourceId":"2"}), true)
            .unwrap();
        let order =
            |entries: &[QueueEntry]| entries.iter().map(|e| e.id.clone()).collect::<Vec<_>>();
        let base = order(&queue.base);
        let shuffled = order(queue.items());
        let target = queue.items()[3].clone();

        assert!(queue.select(1, "local:2").is_none());
        assert!(queue.select(8, "local:2").is_none());
        assert_eq!(queue.index(), 0);
        let selected = queue.select(3, &target.identity_key()).unwrap();
        assert_eq!(selected.id, target.id);
        assert_eq!(selected.track["homeMixKey"], "mix");
        assert_eq!(queue.index(), 3);
        assert_eq!(order(queue.items()), shuffled);
        queue.set_shuffled(false);
        assert_eq!(order(queue.items()), base);
        assert_eq!(queue.current().unwrap().id, target.id);
    }

    #[test]
    fn swap_flow_tail_skips_manual_insertions_and_keeps_the_visible_prefix() {
        let mut queue = NativeQueue::default();
        let mut tracks = vec![flow_track("current", true, 2)];
        for index in 0..5 {
            tracks.push(flow_track(&format!("visible-{index}"), true, 2));
            if index == 1 {
                tracks.push(json!({"homeMixKey":"mix", "source":"local", "sourceId":"manual"}));
            }
        }
        tracks.push(flow_track("tail-a", true, 2));
        tracks.push(flow_track("tail-b", true, 2));
        queue.replace(tracks, 0).unwrap();
        let visible_ids = queue.items()[..7].iter().map(|entry| entry.id.clone()).collect::<Vec<_>>();
        let tail_a_id = queue.items()[7].id.clone();
        let tail_b_id = queue.items()[8].id.clone();
        let revision = queue.revision();

        assert!(queue.swap_flow_tail("tail-a", "tail-b"));
        assert_eq!(queue.items()[..7].iter().map(|entry| entry.id.clone()).collect::<Vec<_>>(), visible_ids);
        assert_eq!(queue.items()[7].id, tail_b_id);
        assert_eq!(queue.items()[8].id, tail_a_id);
        assert!(queue.revision() > revision);
        let base_a = queue.base.iter().position(|entry| entry.track["flowEntry"] == "tail-a").unwrap();
        let base_b = queue.base.iter().position(|entry| entry.track["flowEntry"] == "tail-b").unwrap();
        assert!(base_b < base_a);
    }

    #[test]
    fn swap_flow_tail_preserves_unshuffled_order_when_shuffle_is_enabled() {
        let mut queue = NativeQueue::default();
        let tracks = (0..12).map(|index| flow_track(&format!("e{index}"), true, 2)).collect();
        queue.set_shuffled(true);
        queue.replace(tracks, 0).unwrap();
        // The two entries can be in either order before shuffling.
        let current_key = queue.current().unwrap().track["flowEntry"].as_str().unwrap().to_owned();
        let eligible = queue.items().iter().skip(6).take(2)
            .map(|entry| entry.track["flowEntry"].as_str().unwrap().to_owned()).collect::<Vec<_>>();
        let mut expected = queue.base.iter().map(|entry| entry.id.clone()).collect::<Vec<_>>();
        let first = expected.iter().position(|id| id == &queue.items()[6].id).unwrap();
        let second = expected.iter().position(|id| id == &queue.items()[7].id).unwrap();
        expected.swap(first, second);
        assert!(queue.swap_flow_tail(&eligible[0], &eligible[1]));
        assert_eq!(queue.current().unwrap().track["flowEntry"], current_key);
        queue.set_shuffled(false);
        assert_eq!(queue.items().iter().map(|entry| entry.id.clone()).collect::<Vec<_>>(), expected);
    }

    #[test]
    fn swap_flow_tail_rejects_invalid_or_ineligible_entries() {
        let mut queue = NativeQueue::default();
        let tracks = (0..9).map(|index| flow_track(&format!("e{index}"), true, 2)).collect();
        queue.replace(tracks, 0).unwrap();
        assert!(!queue.swap_flow_tail("", "e7"));
        assert!(!queue.swap_flow_tail("e7", "e7"));
        assert!(!queue.swap_flow_tail("e1", "e7")); // inside five upcoming generated tracks
        assert!(!queue.swap_flow_tail("e7", "missing"));

        queue.items[8].track["flowEntry"] = json!("e7");
        assert!(!queue.swap_flow_tail("e7", "e6")); // ambiguous entry key
        queue.items[8].track["flowEntry"] = json!("e8");
        queue.items[8].track["flowPick"] = json!(false);
        assert!(!queue.swap_flow_tail("e7", "e8"));
        queue.items[8].track["flowPick"] = json!(true);
        queue.items[8].track["flowSpacing"] = json!(3);
        assert!(!queue.swap_flow_tail("e7", "e8"));

        queue.items[0].track["homeMixKey"] = json!("hour");
        assert!(!queue.swap_flow_tail("e7", "e8"));
    }
}
