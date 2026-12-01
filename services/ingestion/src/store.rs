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
}
