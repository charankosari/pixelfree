//! Storage abstractions. Real implementations live in `postgres.rs` and
//! `clickhouse.rs`; tests use in-memory fakes.

use async_trait::async_trait;
use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::geo::{GeoCount, GeoLevel};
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
    /// How much coarse location to store for new events.
    pub geo_level: GeoLevel,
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
    /// `geo_country` / `geo_region` of the session's first event that has one.
    pub country: Option<String>,
    pub region: Option<String>,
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
    /// request_summary / startup_summary / frame_summary only (protocol section 4d).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub method: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status_class: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frames: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slow_frames: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frozen_frames: Option<u32>,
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

/// Raw `/geo` counts; k-anonymity folding happens in the handler.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct GeoData {
    /// Groups at the requested level (only events with a known country).
    pub rows: Vec<GeoCount>,
    /// Exact users per country (filled for `region` / `city`).
    pub countries: Vec<(String, u64)>,
    /// Exact users per (country, region) (filled for `city`).
    pub regions: Vec<(String, String, u64)>,
    /// All users / sessions in the window (incl. unknown location),
    /// restricted to `country` when given.
    pub total_users: u64,
    pub total_sessions: u64,
}

/// `country`: optional ISO 3166-1 alpha-2 filter on `geo_country`
/// (already validated as `^[A-Z]{2}$`).
#[async_trait]
pub trait AnalyticsStore: Send + Sync {
    /// Per-day stats for days `>= from` (UTC) plus totals over the whole range.
    async fn overview(
        &self,
        project: Uuid,
        from: NaiveDate,
        country: Option<&str>,
    ) -> StoreResult<(Vec<DayStats>, Totals)>;
    async fn sessions(
        &self,
        project: Uuid,
        limit: u32,
        before_ms: i64,
        country: Option<&str>,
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
        country: Option<&str>,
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
    /// Users / sessions per location at `level` (`country|region|city`).
    async fn geo(
        &self,
        project: Uuid,
        from: NaiveDate,
        level: GeoLevel,
        country: Option<&str>,
    ) -> StoreResult<GeoData>;
}

// ---------------------------------------------------------------- accounts

/// Project role of a user.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Owner,
    Viewer,
}

impl Role {
    pub fn as_str(self) -> &'static str {
        match self {
            Role::Owner => "owner",
            Role::Viewer => "viewer",
        }
    }
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "owner" => Some(Role::Owner),
            "viewer" => Some(Role::Viewer),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct User {
    pub id: Uuid,
    pub email: String,
    pub is_admin: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Member {
    pub user_id: Uuid,
    pub email: String,
    pub role: Role,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct AuditEntry {
    pub at: DateTime<Utc>,
    pub actor: String,
    pub action: String,
    pub details: serde_json::Value,
}

/// Result of changing / removing a membership. The store performs the
/// "at least one owner must remain" check atomically.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MemberChange {
    Done,
    NotFound,
    LastOwner,
}

/// Users, sessions, memberships, per-project settings and the audit log (Postgres).
#[async_trait]
pub trait AccountStore: Send + Sync {
    /// `None` when the (lower-cased) email already exists.
    async fn create_user(
        &self,
        email: &str,
        password_hash: &str,
        is_admin: bool,
    ) -> StoreResult<Option<User>>;
    /// User and password hash by (lower-cased) email.
    async fn user_by_email(&self, email: &str) -> StoreResult<Option<(User, String)>>;
    async fn create_session(
        &self,
        token_hash: &[u8],
        user: Uuid,
        expires_at: DateTime<Utc>,
    ) -> StoreResult<()>;
    /// The user of an unexpired session.
    async fn session_user(&self, token_hash: &[u8]) -> StoreResult<Option<User>>;
    async fn delete_session(&self, token_hash: &[u8]) -> StoreResult<()>;
    async fn delete_expired_sessions(&self) -> StoreResult<u64>;

    async fn memberships(&self, user: Uuid) -> StoreResult<Vec<(Uuid, Role)>>;
    async fn membership(&self, user: Uuid, project: Uuid) -> StoreResult<Option<Role>>;
    async fn members(&self, project: Uuid) -> StoreResult<Vec<Member>>;
    /// Insert or update a membership (`LastOwner` if it would demote the last owner).
    async fn set_member(&self, project: Uuid, user: Uuid, role: Role) -> StoreResult<MemberChange>;
    async fn remove_member(&self, project: Uuid, user: Uuid) -> StoreResult<MemberChange>;

    /// `retention_days` of a project (`None` = table default).
    async fn retention_days(&self, project: Uuid) -> StoreResult<Option<u32>>;
    async fn set_retention_days(&self, project: Uuid, days: Option<u32>) -> StoreResult<()>;
    /// Projects with an explicit `retention_days`.
    async fn retention_projects(&self) -> StoreResult<Vec<(Uuid, u32)>>;
    /// `projects.geo_level` (`None` for an unknown project).
    async fn geo_level(&self, project: Uuid) -> StoreResult<Option<GeoLevel>>;
    async fn set_geo_level(&self, project: Uuid, level: GeoLevel) -> StoreResult<()>;

    async fn audit(
        &self,
        project: Option<Uuid>,
        actor: &str,
        action: &str,
        details: serde_json::Value,
    ) -> StoreResult<()>;
    /// Newest first.
    async fn audit_log(&self, project: Uuid, limit: u32) -> StoreResult<Vec<AuditEntry>>;
}

/// Event deletion in ClickHouse (asynchronous `ALTER TABLE … DELETE` mutations).
#[async_trait]
pub trait EventEraser: Send + Sync {
    async fn count_anon_events(&self, project: Uuid, anon_id: Uuid) -> StoreResult<u64>;
    /// Starts the mutation and returns without waiting for it.
    async fn delete_anon_events(&self, project: Uuid, anon_id: Uuid) -> StoreResult<()>;
    /// Events with `server_ts < now() - days`.
    async fn count_older_than(&self, project: Uuid, days: u32) -> StoreResult<u64>;
    async fn delete_older_than(&self, project: Uuid, days: u32) -> StoreResult<()>;
}
