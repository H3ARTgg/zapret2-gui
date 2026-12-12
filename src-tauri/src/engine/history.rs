//! Strategy history: a short, persistent timeline of which strategy the
//! user (or the watchdog) switched to, when, and how it measured.
//!
//! Only deliberate switches land here. Auto-tune, ping tune and the
//! watchdog restart the engine dozens of times while probing, and end by
//! restoring the original strategy; those starts carry the `probe` /
//! `restore` source and are never recorded. As a second guard, starting
//! the strategy that is already the newest entry adds nothing: a restart
//! of the same strategy is not a switch.
//!
//! Stored as `strategy_history.json` next to `app_settings.json`,
//! newest first, capped at [`HISTORY_LIMIT`] entries.

use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};

pub const HISTORY_LIMIT: usize = 100;

/// Serializes read-modify-write cycles within this process.
static HISTORY_LOCK: Mutex<()> = Mutex::new(());

/// Where a switch came from. Unknown strings from the frontend fall back
/// to `Manual` rather than failing the start.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HistorySource {
    Manual,
    AutoTune,
    PingTune,
    Watchdog,
    History,
    /// Engine restart during a probe cycle: never recorded.
    Probe,
    /// Putting the original strategy back after a probe cycle: never
    /// recorded.
    Restore,
}

impl HistorySource {
    pub fn parse(raw: Option<&str>) -> Self {
        match raw.unwrap_or("manual") {
            "auto_tune" => Self::AutoTune,
            "ping_tune" => Self::PingTune,
            "watchdog" => Self::Watchdog,
            "history" => Self::History,
            "probe" => Self::Probe,
            "restore" => Self::Restore,
            _ => Self::Manual,
        }
    }

    pub fn is_recorded(self) -> bool {
        !matches!(self, Self::Probe | Self::Restore)
    }
}

/// Optional metadata the frontend attaches to a start
/// (`start_supervisor`'s `history` argument).
#[derive(Debug, Clone, Default, Deserialize)]
pub struct HistoryMeta {
    pub source: Option<String>,
    /// Latency measured by the tune that picked this strategy.
    pub ping_ms: Option<u64>,
    /// Tune result: reachable domains (ping tune) or score (auto-tune).
    pub ok: Option<u32>,
    pub total: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HistoryEntry {
    pub strategy_id: String,
    /// Name at the time of the switch: still readable if the strategy
    /// is later removed or renamed.
    pub strategy_name: String,
    pub source: HistorySource,
    /// Unix time, milliseconds.
    pub at_ms: u64,
    #[serde(default)]
    pub ping_ms: Option<u64>,
    #[serde(default)]
    pub ok: Option<u32>,
    #[serde(default)]
    pub total: Option<u32>,
}

impl HistoryEntry {
    pub fn new(strategy_id: &str, strategy_name: &str, meta: &HistoryMeta) -> Self {
        let at_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        Self {
            strategy_id: strategy_id.to_string(),
            strategy_name: strategy_name.to_string(),
            source: HistorySource::parse(meta.source.as_deref()),
            at_ms,
            ping_ms: meta.ping_ms,
            ok: meta.ok,
            total: meta.total.filter(|t| *t > 0),
        }
    }
}

/// Pure insertion rule (unit-tested): returns whether the list changed.
/// Skips non-recorded sources and a repeat of the newest strategy;
/// otherwise inserts at the front and trims to `limit`.
pub fn push_entry(list: &mut Vec<HistoryEntry>, entry: HistoryEntry, limit: usize) -> bool {
    if !entry.source.is_recorded() {
        return false;
    }
    if list.first().map(|e| e.strategy_id == entry.strategy_id) == Some(true) {
        return false;
    }
    list.insert(0, entry);
    list.truncate(limit);
    true
}

fn read_from(path: &Path) -> Vec<HistoryEntry> {
    // A missing or corrupt file is an empty history, never an error:
    // history is a convenience and must not break starting the engine.
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<Vec<HistoryEntry>>(&s).ok())
        .unwrap_or_default()
}

fn write_to(path: &Path, list: &[HistoryEntry]) -> Result<(), String> {
    let json = serde_json::to_string_pretty(list).map_err(|e| e.to_string())?;
    crate::platform::settings::atomic_write(path, json.as_bytes())
        .map_err(|e| format!("Не удалось сохранить историю стратегий: {}", e))
}

fn history_path() -> PathBuf {
    crate::platform::settings::strategy_history_path()
}

pub fn load() -> Vec<HistoryEntry> {
    let _guard = HISTORY_LOCK.lock();
    read_from(&history_path())
}

/// Records a switch. Errors are returned for logging only: the caller
/// has already started the engine and must not fail because of history.
pub fn record(entry: HistoryEntry) -> Result<bool, String> {
    let _guard = HISTORY_LOCK.lock();
    let path = history_path();
    let mut list = read_from(&path);
    if !push_entry(&mut list, entry, HISTORY_LIMIT) {
        return Ok(false);
    }
    write_to(&path, &list)?;
    Ok(true)
}

pub fn clear() -> Result<(), String> {
    let _guard = HISTORY_LOCK.lock();
    write_to(&history_path(), &[])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(id: &str, source: HistorySource, at_ms: u64) -> HistoryEntry {
        HistoryEntry {
            strategy_id: id.into(),
            strategy_name: id.into(),
            source,
            at_ms,
            ping_ms: None,
            ok: None,
            total: None,
        }
    }

    #[test]
    fn test_source_parse() {
        assert_eq!(HistorySource::parse(None), HistorySource::Manual);
        assert_eq!(
            HistorySource::parse(Some("ping_tune")),
            HistorySource::PingTune
        );
        assert_eq!(
            HistorySource::parse(Some("restore")),
            HistorySource::Restore
        );
        assert_eq!(
            HistorySource::parse(Some("nonsense")),
            HistorySource::Manual
        );
    }

    #[test]
    fn test_push_newest_first() {
        let mut v = Vec::new();
        assert!(push_entry(&mut v, entry("a", HistorySource::Manual, 1), 10));
        assert!(push_entry(
            &mut v,
            entry("b", HistorySource::PingTune, 2),
            10
        ));
        assert_eq!(v[0].strategy_id, "b");
        assert_eq!(v[1].strategy_id, "a");
    }

    #[test]
    fn test_push_skips_probe_and_restore() {
        let mut v = vec![entry("a", HistorySource::Manual, 1)];
        assert!(!push_entry(&mut v, entry("x", HistorySource::Probe, 2), 10));
        assert!(!push_entry(
            &mut v,
            entry("y", HistorySource::Restore, 3),
            10
        ));
        assert_eq!(v.len(), 1);
    }

    #[test]
    fn test_push_skips_repeat_of_newest() {
        let mut v = vec![entry("a", HistorySource::Manual, 1)];
        assert!(!push_entry(
            &mut v,
            entry("a", HistorySource::Watchdog, 2),
            10
        ));
        assert_eq!(v.len(), 1);
        // Going back to an older strategy IS a switch.
        assert!(push_entry(&mut v, entry("b", HistorySource::Manual, 3), 10));
        assert!(push_entry(
            &mut v,
            entry("a", HistorySource::History, 4),
            10
        ));
        assert_eq!(v.len(), 3);
        assert_eq!(v[0].source, HistorySource::History);
    }

    #[test]
    fn test_push_trims_to_limit() {
        let mut v = Vec::new();
        for i in 0..5 {
            push_entry(&mut v, entry(&format!("s{i}"), HistorySource::Manual, i), 3);
        }
        assert_eq!(v.len(), 3);
        assert_eq!(v[0].strategy_id, "s4");
        assert_eq!(v[2].strategy_id, "s2");
    }

    #[test]
    fn test_entry_drops_zero_total() {
        let meta = HistoryMeta {
            source: Some("auto_tune".into()),
            ping_ms: Some(120),
            ok: Some(0),
            total: Some(0),
        };
        let e = HistoryEntry::new("a", "A", &meta);
        assert_eq!(e.source, HistorySource::AutoTune);
        assert_eq!(e.total, None);
        assert_eq!(e.ping_ms, Some(120));
    }

    #[test]
    fn test_corrupt_file_reads_empty() {
        let dir = std::env::temp_dir().join(format!("z2-hist-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("strategy_history.json");
        std::fs::write(&p, b"{not json").unwrap();
        assert!(read_from(&p).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
