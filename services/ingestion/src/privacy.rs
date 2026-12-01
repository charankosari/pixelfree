//! Privacy operations: per-user data deletion, retention settings, the
//! retention background task and the audit log.
//!
//! ClickHouse deletions are `ALTER TABLE events DELETE` mutations: they are
//! accepted immediately and applied asynchronously in the background.

use std::sync::Arc;
use std::time::Duration;

use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::{Extension, Json};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::AppState;
use crate::auth::{Need, Principal, authorize};
use crate::error::ApiError;
use crate::geo::GeoLevel;
use crate::store::{AccountStore, EventEraser, StoreResult};

/// The `events` table TTL; per-project retention can only be shorter.
pub const MAX_RETENTION_DAYS: u32 = 90;
pub const RETENTION_ACTOR: &str = "retention";
const MAX_AUDIT_LIMIT: u32 = 500;

#[derive(Deserialize)]
pub struct DeletionRequest {
    anon_id: String,
}

/// `POST /projects/{id}/deletion {"anon_id"}` (owner): delete all events of
/// one install ("delete my data"). 202 once the mutation is accepted.
pub async fn delete_user_data(
    State(st): State<Arc<AppState>>,
    Extension(p): Extension<Principal>,
    Path(id): Path<String>,
    body: Result<Json<DeletionRequest>, JsonRejection>,
) -> Result<Response, ApiError> {
    let id = authorize(&st, &p, &id, Need::Owner).await?;
    let Json(body) = body.map_err(|e| ApiError::bad_request(e.body_text()))?;
    let anon_id = Uuid::parse_str(body.anon_id.trim())
        .map_err(|_| ApiError::bad_request("anon_id must be a UUID"))?;
    let matched = st.eraser.count_anon_events(id, anon_id).await?;
    st.eraser.delete_anon_events(id, anon_id).await?;
    st.accounts
        .audit(
            Some(id),
            &p.actor(),
            "data.delete",
            json!({ "anon_id": anon_id, "events_matched": matched }),
        )
        .await?;
    tracing::info!(project_id = %id, events_matched = matched, "user data deletion requested");
    Ok((
        StatusCode::ACCEPTED,
        Json(json!({ "status": "accepted", "anon_id": anon_id, "events_matched": matched })),
    )
        .into_response())
}

fn settings_json(days: Option<u32>, geo: GeoLevel) -> Value {
    json!({
        "retention_days": days,
        "max_retention_days": MAX_RETENTION_DAYS,
        "geo_level": geo,
    })
}

async fn current_settings(st: &AppState, id: Uuid) -> Result<(Option<u32>, GeoLevel), ApiError> {
    let days = st.accounts.retention_days(id).await?;
    let geo = st.accounts.geo_level(id).await?.unwrap_or_default();
    Ok((days, geo))
}

/// `GET /projects/{id}/settings` (viewer).
pub async fn get_settings(
    State(st): State<Arc<AppState>>,
    Extension(p): Extension<Principal>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let id = authorize(&st, &p, &id, Need::Read).await?;
    let (days, geo) = current_settings(&st, id).await?;
    Ok(Json(settings_json(days, geo)).into_response())
}

/// A validated settings change: each member is `Some` when its key was given.
#[derive(Debug, PartialEq)]
pub struct SettingsUpdate {
    pub retention_days: Option<Option<u32>>,
    pub geo_level: Option<GeoLevel>,
}

/// Validates a settings body: an object with any subset of
/// `retention_days` (integer `1..=90` or `null`) and `geo_level`
/// (`off|country|region|city`); at least one of them is required. Other
/// keys (e.g. `max_retention_days` echoed back from a GET) are ignored.
pub fn parse_settings(body: &Value) -> Result<SettingsUpdate, ApiError> {
    if !body.is_object() {
        return Err(ApiError::bad_request("settings body must be a JSON object"));
    }
    let retention_days = match body.get("retention_days") {
        None => None,
        Some(_) => Some(parse_retention(body)?),
    };
    let geo_level = match body.get("geo_level") {
        None => None,
        Some(v) => Some(v.as_str().and_then(GeoLevel::parse).ok_or_else(|| {
            ApiError::bad_request("geo_level must be one of off, country, region, city")
        })?),
    };
    if retention_days.is_none() && geo_level.is_none() {
        return Err(ApiError::bad_request(
            "body must contain retention_days and/or geo_level",
        ));
    }
    Ok(SettingsUpdate {
        retention_days,
        geo_level,
    })
}

/// Validates the `retention_days` member of a settings body: an integer
/// `1..=90` or `null` (table default). The key is required.
pub fn parse_retention(body: &Value) -> Result<Option<u32>, ApiError> {
    let err = || {
        ApiError::bad_request(format!(
            "retention_days must be an integer 1..={MAX_RETENTION_DAYS} or null"
        ))
    };
    match body.get("retention_days") {
        Some(Value::Null) => Ok(None),
        Some(Value::Number(n)) => n
            .as_u64()
            .filter(|d| (1..=u64::from(MAX_RETENTION_DAYS)).contains(d))
            .map(|d| Some(d as u32))
            .ok_or_else(err),
        _ => Err(err()),
    }
}

/// `PUT /projects/{id}/settings {"retention_days"?: n|null, "geo_level"?: "…"}`
/// (owner). A `geo_level` change applies to newly ingested batches only.
pub async fn put_settings(
    State(st): State<Arc<AppState>>,
    Extension(p): Extension<Principal>,
    Path(id): Path<String>,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Response, ApiError> {
    let id = authorize(&st, &p, &id, Need::Owner).await?;
    let Json(body) = body.map_err(|e| ApiError::bad_request(e.body_text()))?;
    let update = parse_settings(&body)?;
    let (days_before, geo_before) = current_settings(&st, id).await?;
    let mut details = serde_json::Map::new();
    if let Some(days) = update.retention_days {
        st.accounts.set_retention_days(id, days).await?;
        details.insert(
            "retention_days".into(),
            json!({ "from": days_before, "to": days }),
        );
    }
    if let Some(level) = update.geo_level {
        st.accounts.set_geo_level(id, level).await?;
        // Ingestion caches the level with the project key; drop it so the
        // next batch already uses the new level.
        st.key_cache.invalidate_project(id);
        details.insert(
            "geo_level".into(),
            json!({ "from": geo_before, "to": level }),
        );
    }
    st.accounts
        .audit(
            Some(id),
            &p.actor(),
            "settings.update",
            Value::Object(details),
        )
        .await?;
    let (days, geo) = current_settings(&st, id).await?;
    Ok(Json(settings_json(days, geo)).into_response())
}

#[derive(Deserialize)]
pub struct AuditQuery {
    limit: Option<u32>,
}

/// `GET /projects/{id}/audit?limit=100` (viewer): newest first.
pub async fn audit_log(
    State(st): State<Arc<AppState>>,
    Extension(p): Extension<Principal>,
    Path(id): Path<String>,
    Query(q): Query<AuditQuery>,
) -> Result<Response, ApiError> {
    let id = authorize(&st, &p, &id, Need::Read).await?;
    let limit = q.limit.unwrap_or(100);
    if limit == 0 || limit > MAX_AUDIT_LIMIT {
        return Err(ApiError::bad_request(format!(
            "limit must be 1..={MAX_AUDIT_LIMIT}"
        )));
    }
    Ok(Json(st.accounts.audit_log(id, limit).await?).into_response())
}

// ------------------------------------------------------------------ retention task

/// One retention pass: for each project with `retention_days`, delete events
/// older than that (only if any match) and audit it. Also purges expired
/// login sessions. Returns the number of projects a deletion was started for.
pub async fn run_retention(
    accounts: &dyn AccountStore,
    eraser: &dyn EventEraser,
) -> StoreResult<usize> {
    let mut started = 0;
    for (project, days) in accounts.retention_projects().await? {
        if days == 0 || days > MAX_RETENTION_DAYS {
            continue;
        }
        let res: StoreResult<u64> = async {
            let n = eraser.count_older_than(project, days).await?;
            if n > 0 {
                eraser.delete_older_than(project, days).await?;
                accounts
                    .audit(
                        Some(project),
                        RETENTION_ACTOR,
                        "retention.delete",
                        json!({ "retention_days": days, "events_matched": n }),
                    )
                    .await?;
            }
            Ok(n)
        }
        .await;
        match res {
            Ok(0) => {}
            Ok(n) => {
                started += 1;
                tracing::info!(project_id = %project, days, events_matched = n, "retention deletion started");
            }
            Err(e) => tracing::warn!(project_id = %project, error = %e, "retention pass failed"),
        }
    }
    match accounts.delete_expired_sessions().await {
        Ok(0) => {}
        Ok(n) => tracing::info!(sessions = n, "expired login sessions purged"),
        Err(e) => tracing::warn!(error = %e, "session purge failed"),
    }
    Ok(started)
}

/// Runs [`run_retention`] about a minute after start and then hourly.
pub fn spawn_retention(accounts: Arc<dyn AccountStore>, eraser: Arc<dyn EventEraser>) {
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(60)).await;
        let mut tick = tokio::time::interval(Duration::from_secs(3600));
        loop {
            tick.tick().await;
            if let Err(e) = run_retention(accounts.as_ref(), eraser.as_ref()).await {
                tracing::warn!(error = %e, "retention pass failed");
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retention_range() {
        assert_eq!(
            parse_retention(&json!({"retention_days": null})).unwrap(),
            None
        );
        assert_eq!(
            parse_retention(&json!({"retention_days": 1})).unwrap(),
            Some(1)
        );
        assert_eq!(
            parse_retention(&json!({"retention_days": 90})).unwrap(),
            Some(90)
        );
        for bad in [
            json!({"retention_days": 0}),
            json!({"retention_days": 91}),
            json!({"retention_days": -5}),
            json!({"retention_days": 7.5}),
            json!({"retention_days": "30"}),
            json!({}),
        ] {
            assert!(parse_retention(&bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn settings_subsets() {
        assert_eq!(
            parse_settings(&json!({"geo_level": "city"})).unwrap(),
            SettingsUpdate {
                retention_days: None,
                geo_level: Some(GeoLevel::City)
            }
        );
        assert_eq!(
            parse_settings(&json!({"retention_days": null})).unwrap(),
            SettingsUpdate {
                retention_days: Some(None),
                geo_level: None
            }
        );
        assert_eq!(
            parse_settings(
                &json!({"retention_days": 30, "geo_level": "off", "max_retention_days": 90})
            )
            .unwrap(),
            SettingsUpdate {
                retention_days: Some(Some(30)),
                geo_level: Some(GeoLevel::Off)
            }
        );
        for bad in [
            json!({}),
            json!({"max_retention_days": 90}),
            json!({"geo_level": "street"}),
            json!({"geo_level": "City"}),
            json!({"geo_level": null}),
            json!({"geo_level": 2}),
            json!({"geo_level": "city", "retention_days": 0}),
            json!({"retention_days": 30, "geo_level": "x"}),
            json!([]),
            json!("city"),
        ] {
            assert!(parse_settings(&bad).is_err(), "{bad}");
        }
    }
}
