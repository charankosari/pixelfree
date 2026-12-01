//! Admin / query API under `/v1/admin`. Every project-scoped query is filtered
//! by the project id from the path (tenant isolation), after checking the
//! project exists.

use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, Query, Request, State};
use axum::http::{StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use chrono::{Days, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

use crate::AppState;
use crate::error::ApiError;
use crate::store::{DayStats, FunnelStep};

const MAX_DAYS: u32 = 90;
const MAX_FUNNEL_STEPS: usize = 10;
const MAX_WINDOW_MS: u64 = 90 * 24 * 3600 * 1000;
const EVENT_TYPES: [&str; 8] = [
    "session_start",
    "app_foreground",
    "app_background",
    "screen_view",
    "tap",
    "scroll_summary",
    "custom",
    "error_summary",
];

// ------------------------------------------------------------------ auth

pub async fn require_admin(State(st): State<Arc<AppState>>, req: Request, next: Next) -> Response {
    // CORS preflights carry no credentials; the CORS layer answers them.
    if req.method() == axum::http::Method::OPTIONS {
        return next.run(req).await;
    }
    let ok = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .is_some_and(|t| constant_time_eq(t.trim().as_bytes(), st.admin_token.as_bytes()));
    if !ok {
        return ApiError::unauthorized("invalid or missing admin token").into_response();
    }
    next.run(req).await
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

// ------------------------------------------------------------------ projects

pub async fn list_projects(State(st): State<Arc<AppState>>) -> Result<Response, ApiError> {
    let projects = st.projects.list_projects().await?;
    Ok(Json(json!({ "projects": projects })).into_response())
}

#[derive(Deserialize)]
pub struct CreateProject {
    name: String,
}

pub async fn create_project(
    State(st): State<Arc<AppState>>,
    body: Result<Json<CreateProject>, axum::extract::rejection::JsonRejection>,
) -> Result<Response, ApiError> {
    let Json(body) = body.map_err(|e| ApiError::bad_request(e.body_text()))?;
    let name = body.name.trim();
    if name.is_empty() || name.chars().count() > 200 {
        return Err(ApiError::bad_request("name must be 1..200 characters"));
    }
    let key = format!("pk_{}", Uuid::new_v4().simple());
    let project = st.projects.create_project(name, &key).await?;
    tracing::info!(project_id = %project.id, "project created");
    Ok((StatusCode::CREATED, Json(project)).into_response())
}

async fn project_id(st: &AppState, raw: &str) -> Result<Uuid, ApiError> {
    let id =
        Uuid::parse_str(raw).map_err(|_| ApiError::bad_request("project id must be a UUID"))?;
    match st.projects.get_project(id).await? {
        Some(_) => Ok(id),
        None => Err(ApiError::not_found("project not found")),
    }
}

// ------------------------------------------------------------------ queries

#[derive(Deserialize)]
pub struct DaysQuery {
    days: Option<u32>,
}

fn days_param(days: Option<u32>) -> Result<u32, ApiError> {
    let d = days.unwrap_or(7);
    if d == 0 || d > MAX_DAYS {
        return Err(ApiError::bad_request(format!(
            "days must be 1..={MAX_DAYS}"
        )));
    }
    Ok(d)
}

/// First UTC day included in a `days`-long range ending today.
fn from_date(days: u32) -> NaiveDate {
    Utc::now()
        .date_naive()
        .checked_sub_days(Days::new(u64::from(days - 1)))
        .unwrap_or_default()
}

pub async fn overview(
    State(st): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(q): Query<DaysQuery>,
) -> Result<Response, ApiError> {
    let id = project_id(&st, &id).await?;
    let days = days_param(q.days)?;
    let from = from_date(days);
    let (rows, totals) = st.analytics.overview(id, from).await?;
    // Fill missing days with zeros so the dashboard gets a dense series.
    let mut series = Vec::with_capacity(days as usize);
    let mut day = from;
    let today = Utc::now().date_naive();
    while day <= today {
        let key = day.format("%Y-%m-%d").to_string();
        let found = rows.iter().find(|r| r.day == key).cloned();
        series.push(found.unwrap_or(DayStats {
            day: key,
            ..Default::default()
        }));
        day = day.succ_opt().unwrap_or(today.succ_opt().unwrap_or(today));
    }
    Ok(
        Json(json!({ "project_id": id, "days": days, "series": series, "totals": totals }))
            .into_response(),
    )
}

#[derive(Deserialize)]
pub struct SessionsQuery {
    limit: Option<u32>,
    /// Epoch ms; only sessions that started strictly before this are returned.
    before: Option<i64>,
}

pub async fn sessions(
    State(st): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(q): Query<SessionsQuery>,
) -> Result<Response, ApiError> {
    let id = project_id(&st, &id).await?;
    let limit = q.limit.unwrap_or(50);
    if limit == 0 || limit > 500 {
        return Err(ApiError::bad_request("limit must be 1..=500"));
    }
    let before = q.before.unwrap_or(i64::MAX);
    let sessions = st.analytics.sessions(id, limit, before).await?;
    let next_before = if sessions.len() == limit as usize {
        sessions.last().map(|s| s.start_ts)
    } else {
        None
    };
    Ok(Json(json!({ "sessions": sessions, "next_before": next_before })).into_response())
}

pub async fn session_events(
    State(st): State<Arc<AppState>>,
    Path((id, session)): Path<(String, String)>,
) -> Result<Response, ApiError> {
    let id = project_id(&st, &id).await?;
    let session = Uuid::parse_str(&session)
        .map_err(|_| ApiError::bad_request("session id must be a UUID"))?;
    let events = st.analytics.session_events(id, session).await?;
    if events.is_empty() {
        return Err(ApiError::not_found("session not found"));
    }
    Ok(Json(json!({ "session_id": session, "events": events })).into_response())
}

pub async fn screens(
    State(st): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(q): Query<DaysQuery>,
) -> Result<Response, ApiError> {
    let id = project_id(&st, &id).await?;
    let days = days_param(q.days)?;
    let screens = st.analytics.screens(id, from_date(days)).await?;
    Ok(Json(json!({ "days": days, "screens": screens })).into_response())
}

#[derive(Deserialize)]
pub struct FunnelRequest {
    steps: Vec<FunnelStep>,
    window_ms: Option<u64>,
    days: Option<u32>,
}

#[derive(Serialize)]
struct FunnelStepResult<'a> {
    index: usize,
    step: &'a FunnelStep,
    sessions: u64,
}

pub async fn funnel(
    State(st): State<Arc<AppState>>,
    Path(id): Path<String>,
    body: Result<Json<FunnelRequest>, axum::extract::rejection::JsonRejection>,
) -> Result<Response, ApiError> {
    let id = project_id(&st, &id).await?;
    let Json(req) = body.map_err(|e| ApiError::bad_request(e.body_text()))?;
    validate_steps(&req.steps)?;
    let window_ms = req.window_ms.unwrap_or(30 * 60 * 1000);
    if window_ms == 0 || window_ms > MAX_WINDOW_MS {
        return Err(ApiError::bad_request("window_ms must be 1..=7776000000"));
    }
    let days = days_param(req.days)?;
    let levels = st
        .analytics
        .funnel(id, &req.steps, window_ms, from_date(days))
        .await?;
    let results: Vec<FunnelStepResult> = req
        .steps
        .iter()
        .enumerate()
        .map(|(i, step)| FunnelStepResult {
            index: i,
            step,
            sessions: levels
                .iter()
                .filter(|(lvl, _)| *lvl as usize > i)
                .map(|(_, n)| n)
                .sum(),
        })
        .collect();
    Ok(Json(json!({ "window_ms": window_ms, "days": days, "steps": results })).into_response())
}

fn validate_steps(steps: &[FunnelStep]) -> Result<(), ApiError> {
    if steps.is_empty() || steps.len() > MAX_FUNNEL_STEPS {
        return Err(ApiError::bad_request(format!(
            "steps must contain 1..={MAX_FUNNEL_STEPS} items"
        )));
    }
    for (i, s) in steps.iter().enumerate() {
        if !EVENT_TYPES.contains(&s.event_type.as_str()) {
            return Err(ApiError::bad_request(format!(
                "steps[{i}].type is not a known event type"
            )));
        }
        for (field, v) in [("screen_id", &s.screen_id), ("target_id", &s.target_id)] {
            if let Some(v) = v
                && !is_ident(v)
            {
                return Err(ApiError::bad_request(format!(
                    "steps[{i}].{field} is not a valid identifier"
                )));
            }
        }
        if let Some(n) = &s.name
            && !is_event_name(n)
        {
            return Err(ApiError::bad_request(format!(
                "steps[{i}].name is not a valid event name"
            )));
        }
    }
    Ok(())
}

/// `^[A-Za-z0-9_.:/-]{1,128}$`
fn is_ident(s: &str) -> bool {
    (1..=128).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.:/-".contains(&b))
}

/// `^[a-z][a-z0-9_]{0,63}$`
fn is_event_name(s: &str) -> bool {
    let b = s.as_bytes();
    (1..=64).contains(&b.len())
        && b[0].is_ascii_lowercase()
        && b.iter()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'_')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn idents() {
        assert!(is_ident("home"));
        assert!(is_ident("checkout/payment:v2"));
        assert!(!is_ident(""));
        assert!(!is_ident("a b"));
        assert!(!is_ident("x'; DROP TABLE"));
        assert!(is_event_name("add_to_cart"));
        assert!(!is_event_name("AddToCart"));
        assert!(!is_event_name("1abc"));
    }
}
