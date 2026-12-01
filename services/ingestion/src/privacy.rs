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

fn settings_json(days: Option<u32>) -> Value {
    json!({ "retention_days": days, "max_retention_days": MAX_RETENTION_DAYS })
}

/// `GET /projects/{id}/settings` (viewer).
pub async fn get_settings(
    State(st): State<Arc<AppState>>,
    Extension(p): Extension<Principal>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let id = authorize(&st, &p, &id, Need::Read).await?;
    let days = st.accounts.retention_days(id).await?;
    Ok(Json(settings_json(days)).into_response())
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

/// `PUT /projects/{id}/settings {"retention_days": n|null}` (owner).
pub async fn put_settings(
    State(st): State<Arc<AppState>>,
    Extension(p): Extension<Principal>,
    Path(id): Path<String>,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Response, ApiError> {
    let id = authorize(&st, &p, &id, Need::Owner).await?;
    let Json(body) = body.map_err(|e| ApiError::bad_request(e.body_text()))?;
    let days = parse_retention(&body)?;
    let before = st.accounts.retention_days(id).await?;
    st.accounts.set_retention_days(id, days).await?;
    st.accounts
        .audit(
            Some(id),
            &p.actor(),
            "settings.update",
            json!({ "retention_days": { "from": before, "to": days } }),
        )
        .await?;
    Ok(Json(settings_json(days)).into_response())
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
}
