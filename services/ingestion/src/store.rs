//! Storage abstractions. Real implementations live in `postgres.rs` and
//! `clickhouse.rs`; tests use in-memory fakes.

use async_trait::async_trait;
use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::model::EventRow;

#[derive(Debug, thiserror::Error)]
#[error("store unavailable: {0}")]
pub struct StoreError(pub String);

impl StoreError {
    pub fn new(e: impl std::fmt::Display) -> Self {
        Self(e.to_string())
    }
}

pub type StoreResult<T> = Result<T, StoreError>;

/// What ingestion needs to know about a project key.
#[derive(Debug, Clone, PartialEq)]
pub struct ProjectKeyInfo {
    pub project_id: Uuid,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct Project {
    pub id: Uuid,
    pub name: String,
    pub public_key: String,
    pub created_at: DateTime<Utc>,
}

#[async_trait]
pub trait ProjectStore: Send + Sync {
    async fn lookup_key(&self, public_key: &str) -> StoreResult<Option<ProjectKeyInfo>>;
    async fn list_projects(&self) -> StoreResult<Vec<Project>>;
    async fn get_project(&self, id: Uuid) -> StoreResult<Option<Project>>;
    async fn create_project(&self, name: &str, public_key: &str) -> StoreResult<Project>;
}

#[async_trait]
pub trait EventSink: Send + Sync {
    /// Insert all rows of one batch. Must be all-or-nothing from the caller's
    /// point of view: on error the client retries the whole batch.
    async fn insert_events(&self, rows: &[EventRow]) -> StoreResult<()>;
}

// ---------------------------------------------------------------- analytics

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct DayStats {
    pub day: String,
    pub sessions: u64,
    pub users: u64,
    #[serde(alias = "n_events")]
    pub events: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Totals {
    pub sessions: u64,
    pub users: u64,
    #[serde(alias = "n_events")]
    pub events: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SessionSummary {
    pub session_id: String,
    pub anon_id: String,
    /// Skew-corrected server time of the first event, epoch ms.
    pub start_ts: i64,
    /// `start_ts + duration_ms`.
    pub end_ts: i64,
    /// Measured on the device clock (last - first event `ts`).
    pub duration_ms: i64,
    pub event_count: u64,
    pub screen_count: u64,
    pub platform: String,
    pub ui_toolkit: String,
    pub app_version: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SessionEvent {
    pub id: String,
    pub seq: u64,
    #[serde(rename = "type")]
    pub event_type: String,
    pub purpose: String,
    pub client_ts: i64,
    pub server_ts: i64,
    pub screen_id: Option<String>,
    pub prev_screen_id: Option<String>,
    pub layout_id: Option<String>,
    pub sensitive: Option<bool>,
    pub target_id: Option<String>,
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub max_offset_y: Option<f64>,
    pub duration_ms: Option<u64>,
    pub foreground_ms: Option<u64>,
    pub name: Option<String>,
    pub props: Option<serde_json::Value>,
    pub error_type: Option<String>,
    pub handled: Option<bool>,
    /// `layout_keyframe` only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub viewport: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nodes: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ScreenStats {
    pub screen_id: String,
    pub views: u64,
    pub unique_sessions: u64,
    /// Mean time until the next `screen_view` / `app_background` in the same
    /// session (device clock). `null` when never computable.
    pub avg_time_on_screen_ms: Option<f64>,
}

/// One funnel step. `screen_id`, `name` and `target_id` are optional extra
/// equality filters on top of `type`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct FunnelStep {
    #[serde(rename = "type")]
    pub event_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub screen_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_id: Option<String>,
}

/// One heatmap cell on the fixed 12 x 24 grid (`c` 0..=11, `r` 0..=23).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct HeatmapCell {
    pub c: u32,
    pub r: u32,
    pub n: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct TargetTaps {
    pub target_id: String,
    pub taps: u64,
    pub sessions: u64,
}

/// Raw heatmap data for one screen. The privacy threshold is applied by the
/// handler (`cells`/`targets` are emptied when `sessions < min_sessions`).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct HeatmapData {
    /// Taps on the screen that carry both `x` and `y`.
    pub total_taps: u64,
    /// Distinct sessions with at least one coordinate tap on the screen.
    pub sessions: u64,
    pub cells: Vec<HeatmapCell>,
    /// Top 50 targets over all taps on the screen (with or without coordinates).
    pub targets: Vec<TargetTaps>,
    /// Latest `layout_keyframe` of the screen: `{"viewport":..,"nodes":[..]}`.
    pub keyframe: Option<serde_json::Value>,
}

/// Suspected rage taps on one `(screen_id, target_id)`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct RageTap {
    pub screen_id: Option<String>,
    pub target_id: String,
    /// Sessions with at least one burst (one occurrence per session).
    pub occurrences: u64,
    pub sessions: u64,
    /// Up to 3 session ids, newest first.
    pub example_sessions: Vec<String>,
}

/// Suspected dead taps on one `(screen_id, target_id)`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct DeadTap {
    pub screen_id: Option<String>,
    pub target_id: String,
    pub taps: u64,
    pub dead: u64,
    /// `dead / taps`, rounded to 3 decimals.
    pub dead_ratio: f64,
    /// Sessions with at least one dead tap.
    pub sessions: u64,
    /// Up to 3 session ids, newest first.
    pub example_sessions: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct UxIssues {
    pub rage_taps: Vec<RageTap>,
    pub dead_taps: Vec<DeadTap>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct RequestStats {
    pub method: String,
    pub host: String,
    pub route: String,
    pub count: u64,
    pub error_rate: f64,
    pub p50_ms: f64,
    pub p95_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct StartupStats {
    pub count: u64,
    pub p50_ms: Option<f64>,
    pub p95_ms: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct FrameStats {
    pub screen_id: String,
    pub visits: u64,
    pub frames: u64,
    pub slow_ratio: f64,
    pub frozen_frames: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct ErrorStats {
    pub error_type: String,
    pub count: u64,
    pub sessions: u64,
    pub handled_ratio: f64,
}

/// Diagnostics overview (protocol section 4d + error_summary).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct PerformanceReport {
    pub requests: Vec<RequestStats>,
    pub startup: StartupStats,
    pub frames: Vec<FrameStats>,
    pub errors: Vec<ErrorStats>,
}

#[async_trait]
pub trait AnalyticsStore: Send + Sync {
    /// Per-day stats for days `>= from` (UTC) plus totals over the whole range.
    async fn overview(
        &self,
        project: Uuid,
        from: NaiveDate,
    ) -> StoreResult<(Vec<DayStats>, Totals)>;
    async fn sessions(
        &self,
        project: Uuid,
        limit: u32,
        before_ms: i64,
    ) -> StoreResult<Vec<SessionSummary>>;
    async fn session_events(&self, project: Uuid, session: Uuid) -> StoreResult<Vec<SessionEvent>>;
    async fn screens(&self, project: Uuid, from: NaiveDate) -> StoreResult<Vec<ScreenStats>>;
    /// Returns `(level, sessions)` pairs as produced by `windowFunnel`.
    async fn funnel(
        &self,
        project: Uuid,
        steps: &[FunnelStep],
        window_ms: u64,
        from: NaiveDate,
    ) -> StoreResult<Vec<(u32, u64)>>;
    /// Tap heatmap for one screen since `from`. Implementations may skip the
    /// `cells` / `targets` queries when `sessions < min_sessions`.
    async fn heatmap(
        &self,
        project: Uuid,
        screen_id: &str,
        from: NaiveDate,
        min_sessions: u64,
    ) -> StoreResult<HeatmapData>;
    /// Suspected rage / dead taps since `from` (heuristics, see README).
    async fn issues(&self, project: Uuid, from: NaiveDate) -> StoreResult<UxIssues>;
    async fn performance(&self, project: Uuid, from: NaiveDate) -> StoreResult<PerformanceReport>;
}
