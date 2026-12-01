//! Admin / query API under `/v1/admin`. Every project-scoped query is filtered
//! by the project id from the path (tenant isolation), after checking the
//! project exists.

use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::{Extension, Json};
use chrono::{Days, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

use crate::AppState;
use crate::auth::{
    Need, Principal, accessible_projects, authorize, project_json, require_superuser,
};
use crate::error::ApiError;
use crate::geo::{GeoLevel, fold_k_anonymous, is_country_code};
use crate::store::{DayStats, FunnelStep, Role};

const MAX_DAYS: u32 = 90;
const MAX_FUNNEL_STEPS: usize = 10;
const MAX_WINDOW_MS: u64 = 90 * 24 * 3600 * 1000;
const EVENT_TYPES: [&str; 12] = [
    "session_start",
    "app_foreground",
    "app_background",
    "screen_view",
    "tap",
    "scroll_summary",
    "custom",
    "error_summary",
    "layout_keyframe",
    "request_summary",
    "startup_summary",
    "frame_summary",
];

// ------------------------------------------------------------------ projects

/// `GET /projects`: projects the caller can access, with its `role`.
pub async fn list_projects(
    State(st): State<Arc<AppState>>,
    Extension(p): Extension<Principal>,
) -> Result<Response, ApiError> {
    let projects: Vec<serde_json::Value> = accessible_projects(&st, &p)
        .await?
        .iter()
        .map(|(pr, r)| project_json(pr, *r))
        .collect();
    Ok(Json(json!({ "projects": projects })).into_response())
}

#[derive(Deserialize)]
pub struct CreateProject {
    name: String,
}

/// `POST /projects` (superuser). A creating user becomes the project's owner.
pub async fn create_project(
    State(st): State<Arc<AppState>>,
    Extension(p): Extension<Principal>,
    body: Result<Json<CreateProject>, axum::extract::rejection::JsonRejection>,
) -> Result<Response, ApiError> {
    require_superuser(&p)?;
    let Json(body) = body.map_err(|e| ApiError::bad_request(e.body_text()))?;
    let name = body.name.trim();
    if name.is_empty() || name.chars().count() > 200 {
        return Err(ApiError::bad_request("name must be 1..200 characters"));
    }
    let key = format!("pk_{}", Uuid::new_v4().simple());
    let project = st.projects.create_project(name, &key).await?;
    if let Some(user) = p.user() {
        st.accounts
            .set_member(project.id, user.id, Role::Owner)
            .await?;
    }
    st.accounts
        .audit(
            Some(project.id),
            &p.actor(),
            "project.create",
            json!({ "name": project.name }),
        )
        .await?;
    tracing::info!(project_id = %project.id, "project created");
    Ok((
        StatusCode::CREATED,
        Json(project_json(&project, Role::Owner)),
    )
        .into_response())
}

// ------------------------------------------------------------------ queries

#[derive(Deserialize)]
pub struct DaysQuery {
    days: Option<u32>,
}

#[derive(Deserialize)]
pub struct DaysCountryQuery {
    days: Option<u32>,
    country: Option<String>,
}

/// Optional `country` filter: ISO 3166-1 alpha-2, `^[A-Z]{2}$` (400 otherwise).
fn country_param(country: Option<&str>) -> Result<Option<&str>, ApiError> {
    match country {
        None => Ok(None),
        Some(c) if is_country_code(c) => Ok(Some(c)),
        Some(_) => Err(ApiError::bad_request(
            "country must be an ISO 3166-1 alpha-2 code (^[A-Z]{2}$)",
        )),
    }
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
    Extension(p): Extension<Principal>,
    Path(id): Path<String>,
    Query(q): Query<DaysCountryQuery>,
) -> Result<Response, ApiError> {
    let id = authorize(&st, &p, &id, Need::Read).await?;
    let days = days_param(q.days)?;
    let country = country_param(q.country.as_deref())?;
    let from = from_date(days);
    let (rows, totals) = st.analytics.overview(id, from, country).await?;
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
    country: Option<String>,
}

pub async fn sessions(
    State(st): State<Arc<AppState>>,
    Extension(p): Extension<Principal>,
    Path(id): Path<String>,
    Query(q): Query<SessionsQuery>,
) -> Result<Response, ApiError> {
    let id = authorize(&st, &p, &id, Need::Read).await?;
    let limit = q.limit.unwrap_or(50);
    if limit == 0 || limit > 500 {
        return Err(ApiError::bad_request("limit must be 1..=500"));
    }
    let before = q.before.unwrap_or(i64::MAX);
    let country = country_param(q.country.as_deref())?;
    let sessions = st.analytics.sessions(id, limit, before, country).await?;
    let next_before = if sessions.len() == limit as usize {
        sessions.last().map(|s| s.start_ts)
    } else {
        None
    };
    Ok(Json(json!({ "sessions": sessions, "next_before": next_before })).into_response())
}

pub async fn session_events(
    State(st): State<Arc<AppState>>,
    Extension(p): Extension<Principal>,
    Path((id, session)): Path<(String, String)>,
) -> Result<Response, ApiError> {
    let id = authorize(&st, &p, &id, Need::Read).await?;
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
    Extension(p): Extension<Principal>,
    Path(id): Path<String>,
    Query(q): Query<DaysQuery>,
) -> Result<Response, ApiError> {
    let id = authorize(&st, &p, &id, Need::Read).await?;
    let days = days_param(q.days)?;
    let screens = st.analytics.screens(id, from_date(days)).await?;
    Ok(Json(json!({ "days": days, "screens": screens })).into_response())
}

#[derive(Deserialize)]
pub struct FunnelRequest {
    steps: Vec<FunnelStep>,
    window_ms: Option<u64>,
    days: Option<u32>,
    country: Option<String>,
}

#[derive(Serialize)]
struct FunnelStepResult<'a> {
    index: usize,
    step: &'a FunnelStep,
    sessions: u64,
}

pub async fn funnel(
    State(st): State<Arc<AppState>>,
    Extension(p): Extension<Principal>,
    Path(id): Path<String>,
    body: Result<Json<FunnelRequest>, axum::extract::rejection::JsonRejection>,
) -> Result<Response, ApiError> {
    let id = authorize(&st, &p, &id, Need::Read).await?;
    let Json(req) = body.map_err(|e| ApiError::bad_request(e.body_text()))?;
    validate_steps(&req.steps)?;
    let window_ms = req.window_ms.unwrap_or(30 * 60 * 1000);
    if window_ms == 0 || window_ms > MAX_WINDOW_MS {
        return Err(ApiError::bad_request("window_ms must be 1..=7776000000"));
    }
    let days = days_param(req.days)?;
    let country = country_param(req.country.as_deref())?;
    let levels = st
        .analytics
        .funnel(id, &req.steps, window_ms, from_date(days), country)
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

// ------------------------------------------------------------------ heatmap / issues

/// Fixed heatmap grid (see `src/sql/heatmap_cells.sql`).
const GRID_COLS: u32 = 12;
const GRID_ROWS: u32 = 24;

#[derive(Deserialize)]
pub struct HeatmapQuery {
    screen_id: Option<String>,
    days: Option<u32>,
}

/// `GET /projects/{id}/heatmap?screen_id=<ident>&days=7`: taps on one screen
/// binned on a 12 x 24 grid. Cells and targets are withheld (`suppressed`)
/// when fewer than `HEATMAP_MIN_SESSIONS` sessions contributed coordinate taps.
pub async fn heatmap(
    State(st): State<Arc<AppState>>,
    Extension(p): Extension<Principal>,
    Path(id): Path<String>,
    Query(q): Query<HeatmapQuery>,
) -> Result<Response, ApiError> {
    let id = authorize(&st, &p, &id, Need::Read).await?;
    let screen_id = q.screen_id.filter(|s| is_ident(s)).ok_or_else(|| {
        ApiError::bad_request("screen_id is required and must be a valid identifier")
    })?;
    let days = days_param(q.days)?;
    let min_sessions = st.heatmap_min_sessions;
    let mut data = st
        .analytics
        .heatmap(id, &screen_id, from_date(days), min_sessions)
        .await?;
    // Enforced here as well, whatever the store returned.
    let suppressed = data.sessions < min_sessions;
    if suppressed {
        data.cells.clear();
        data.targets.clear();
    }
    Ok(Json(json!({
        "screen_id": screen_id,
        "days": days,
        "grid": { "cols": GRID_COLS, "rows": GRID_ROWS },
        "total_taps": data.total_taps,
        "sessions": data.sessions,
        "min_sessions": min_sessions,
        "suppressed": suppressed,
        "cells": data.cells,
        "targets": data.targets,
        "keyframe": data.keyframe,
    }))
    .into_response())
}

/// `GET /projects/{id}/issues?days=7`: suspected rage taps and dead taps.
pub async fn performance(
    State(st): State<Arc<AppState>>,
    Extension(p): Extension<Principal>,
    Path(id): Path<String>,
    Query(q): Query<DaysQuery>,
) -> Result<Response, ApiError> {
    let id = authorize(&st, &p, &id, Need::Read).await?;
    let days = days_param(q.days)?;
    let p = st.analytics.performance(id, from_date(days)).await?;
    Ok(Json(json!({
        "days": days,
        "requests": p.requests,
        "startup": p.startup,
        "frames": p.frames,
        "errors": p.errors,
    }))
    .into_response())
}

pub async fn issues(
    State(st): State<Arc<AppState>>,
    Extension(p): Extension<Principal>,
    Path(id): Path<String>,
    Query(q): Query<DaysQuery>,
) -> Result<Response, ApiError> {
    let id = authorize(&st, &p, &id, Need::Read).await?;
    let days = days_param(q.days)?;
    let issues = st.analytics.issues(id, from_date(days)).await?;
    Ok(Json(json!({
        "days": days,
        "rage_taps": issues.rage_taps,
        "dead_taps": issues.dead_taps,
    }))
    .into_response())
}

#[derive(Deserialize)]
pub struct GeoQuery {
    days: Option<u32>,
    level: Option<String>,
    country: Option<String>,
}

/// `GET /projects/{id}/geo?days=7&level=country|region|city&country=IN`:
/// distinct users / sessions per coarse location. Groups with fewer than
/// `GEO_MIN_USERS` users are folded into `"other"` buckets (see
/// [`fold_k_anonymous`]); the raw small groups never leave the server.
pub async fn geo(
    State(st): State<Arc<AppState>>,
    Extension(p): Extension<Principal>,
    Path(id): Path<String>,
    Query(q): Query<GeoQuery>,
) -> Result<Response, ApiError> {
    let id = authorize(&st, &p, &id, Need::Read).await?;
    let days = days_param(q.days)?;
    let level = match q.level.as_deref().unwrap_or("country") {
        "country" => GeoLevel::Country,
        "region" => GeoLevel::Region,
        "city" => GeoLevel::City,
        _ => {
            return Err(ApiError::bad_request(
                "level must be country, region or city",
            ));
        }
    };
    let country = country_param(q.country.as_deref())?;
    let data = st
        .analytics
        .geo(id, from_date(days), level, country)
        .await?;
    let countries = data.countries.into_iter().collect();
    let regions = data
        .regions
        .into_iter()
        .map(|(c, r, n)| ((c, r), n))
        .collect();
    let k = st.geo_min_users;
    let rows = fold_k_anonymous(level, &data.rows, &countries, &regions, k);
    Ok(Json(json!({
        "days": days,
        "level": level,
        "country": country,
        "min_users": k,
        "total_users": data.total_users,
        "total_sessions": data.total_sessions,
        "rows": rows,
    }))
    .into_response())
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

    #[test]
    fn country_filter() {
        assert_eq!(country_param(None).unwrap(), None);
        assert_eq!(country_param(Some("IN")).unwrap(), Some("IN"));
        for bad in ["in", "IND", "", "I", "1N", "other", "I N"] {
            assert!(country_param(Some(bad)).is_err(), "{bad:?}");
        }
    }
}
