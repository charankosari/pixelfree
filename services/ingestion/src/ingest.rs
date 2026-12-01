//! `POST /v1/events/batch`.

use std::io::Read;
use std::sync::Arc;

use axum::Json;
use axum::body::Body;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use flate2::read::MultiGzDecoder;
use http_body_util::{BodyExt, LengthLimitError, Limited};
use serde::Serialize;
use serde_json::Value;

use crate::AppState;
use crate::error::ApiError;
use crate::geo::{PeerAddr, client_ip, resolve};
use crate::model::{Envelope, EventRow};
use crate::validation::MAX_EVENTS;

/// Maximum decompressed body size (protocol §1).
pub const MAX_BODY_BYTES: usize = 1024 * 1024;
/// Maximum on-the-wire body size (gzip of incompressible data can be slightly
/// larger than its input).
pub const MAX_WIRE_BYTES: usize = MAX_BODY_BYTES + 64 * 1024;

#[derive(Debug, Serialize)]
pub struct Rejected {
    pub index: usize,
    pub reason: String,
}

#[derive(Debug, Serialize)]
pub struct BatchResponse {
    pub accepted: usize,
    pub rejected: Vec<Rejected>,
}

pub async fn post_batch(
    State(st): State<Arc<AppState>>,
    PeerAddr(peer): PeerAddr,
    headers: HeaderMap,
    body: Body,
) -> Response {
    match handle(&st, peer, &headers, body).await {
        Ok(resp) => (StatusCode::ACCEPTED, Json(resp)).into_response(),
        Err(e) => e.into_response(),
    }
}

async fn handle(
    st: &AppState,
    peer: Option<std::net::SocketAddr>,
    headers: &HeaderMap,
    body: Body,
) -> Result<BatchResponse, ApiError> {
    let received_at = chrono::Utc::now().timestamp_millis();

    // 1. Authenticate the key before doing any expensive work.
    let key = headers
        .get("x-project-key")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|k| !k.is_empty())
        .ok_or_else(|| ApiError::unauthorized("missing X-Project-Key header"))?;
    let info = st
        .key_cache
        .lookup(key, st.projects.as_ref())
        .await?
        .filter(|i| i.enabled)
        .ok_or_else(|| ApiError::unauthorized("unknown or disabled project key"))?;

    // 2. Rate limit per key.
    if let Err(retry_after) = st.rate_limiter.check(key) {
        tracing::warn!(project_id = %info.project_id, "rate limited");
        let mut e = ApiError::new(StatusCode::TOO_MANY_REQUESTS, "rate limited");
        e.retry_after = Some(retry_after);
        return Err(e);
    }

    // 3. Read + decompress the body with hard limits.
    let gzip = match headers
        .get(header::CONTENT_ENCODING)
        .map(|v| v.to_str().unwrap_or("?").trim().to_ascii_lowercase())
    {
        None => false,
        Some(enc) if enc.is_empty() || enc == "identity" => false,
        Some(enc) if enc == "gzip" || enc == "x-gzip" => true,
        Some(_) => {
            return Err(ApiError::new(
                StatusCode::UNSUPPORTED_MEDIA_TYPE,
                "unsupported Content-Encoding",
            ));
        }
    };
    if let Some(len) = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok())
        && len > MAX_WIRE_BYTES as u64
    {
        return Err(ApiError::too_large("body exceeds 1 MiB"));
    }
    let wire = match Limited::new(body, MAX_WIRE_BYTES).collect().await {
        Ok(c) => c.to_bytes(),
        Err(e) if e.downcast_ref::<LengthLimitError>().is_some() => {
            return Err(ApiError::too_large("body exceeds 1 MiB"));
        }
        Err(_) => return Err(ApiError::bad_request("failed to read body")),
    };
    let raw = if gzip {
        gunzip_limited(&wire, MAX_BODY_BYTES)?
    } else {
        wire.to_vec()
    };
    if raw.len() > MAX_BODY_BYTES {
        return Err(ApiError::too_large("decompressed body exceeds 1 MiB"));
    }

    // 4. Parse + validate the envelope.
    let batch: Value = serde_json::from_slice(&raw)
        .map_err(|_| ApiError::bad_request("body is not valid JSON"))?;
    if let Some(events) = batch.get("events").and_then(Value::as_array)
        && events.len() > MAX_EVENTS
    {
        return Err(ApiError::too_large(format!(
            "batch has more than {MAX_EVENTS} events"
        )));
    }
    st.validator
        .validate_envelope(&batch)
        .map_err(|details| ApiError::bad_request("invalid envelope").with_details(details))?;
    if batch.get("project_key").and_then(Value::as_str) != Some(key) {
        return Err(ApiError::bad_request(
            "X-Project-Key does not match body project_key",
        ));
    }

    // 5. Validate events individually.
    let env = Envelope::from_validated(&batch);
    let events = batch
        .get("events")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default();
    let mut rows = Vec::with_capacity(events.len());
    let mut rejected = Vec::new();
    for (index, ev) in events.iter().enumerate() {
        match st.validator.validate_event(ev) {
            Ok(()) => rows.push(EventRow::from_validated(
                info.project_id,
                &env,
                ev,
                received_at,
            )),
            Err(reason) => rejected.push(Rejected { index, reason }),
        }
    }

    // 6. Coarse location, once per batch. The client IP is resolved to the
    //    names allowed by the project's geo_level and dropped right here:
    //    it is never stored, logged or returned (also not in errors).
    if !rows.is_empty() {
        let geo = resolve(
            st.geo.as_deref(),
            info.geo_level,
            client_ip(headers, peer, st.trust_proxy),
        );
        // Location rides on analytics consent: diagnostics events (which may
        // be sent without it) never carry it.
        for row in rows.iter_mut().filter(|r| r.purpose != "diagnostics") {
            row.set_geo(&geo);
        }
    }

    // 7. Persist (one insert per batch). Failure -> 503 so the client retries;
    //    ReplacingMergeTree deduplicates the re-sent events.
    if !rows.is_empty() {
        st.sink.insert_events(&rows).await?;
    }
    tracing::info!(
        project_id = %info.project_id,
        accepted = rows.len(),
        rejected = rejected.len(),
        gzip,
        bytes = raw.len(),
        "batch ingested"
    );
    Ok(BatchResponse {
        accepted: rows.len(),
        rejected,
    })
}

/// Decompress gzip, failing with 413 as soon as the output exceeds `limit`.
fn gunzip_limited(data: &[u8], limit: usize) -> Result<Vec<u8>, ApiError> {
    let mut out = Vec::with_capacity(data.len().saturating_mul(4).min(limit + 1));
    MultiGzDecoder::new(data)
        .take(limit as u64 + 1)
        .read_to_end(&mut out)
        .map_err(|_| ApiError::bad_request("invalid gzip body"))?;
    if out.len() > limit {
        return Err(ApiError::too_large("decompressed body exceeds 1 MiB"));
    }
    Ok(out)
}
