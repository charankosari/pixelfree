mod common;

use std::sync::atomic::Ordering;

use common::*;
use serde_json::{Value, json};

#[tokio::test]
async fn healthz() {
    let h = harness();
    let (status, _) = send(
        &h.app,
        axum::http::Request::get("/healthz")
            .body(axum::body::Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, 200);
}

#[tokio::test]
async fn accepts_plain_batch_and_applies_skew_correction() {
    let h = harness();
    let body = batch("pk_demo_local", vec![event(1), event(2)]);
    let (status, resp) = send(
        &h.app,
        post_batch(Some("pk_demo_local"), body.to_string().into_bytes(), false),
    )
    .await;
    assert_eq!(status, 202);
    assert_eq!(
        json_body(resp).await,
        json!({"accepted": 2, "rejected": []})
    );
    let rows = h.sink.rows.lock().unwrap().clone();
    assert_eq!(rows.len(), 2);
    assert_eq!(*h.sink.inserts.lock().unwrap(), 1, "one insert per batch");
    let r = &rows[0];
    assert_eq!(r.project_id, DEMO_PROJECT.to_string());
    assert_eq!(r.client_ts_ms, 1_764_590_401_000);
    // received_at ≈ now; sent_at is a fixed past value => offset = received - sent.
    let received =
        chrono::DateTime::parse_from_rfc3339(&format!("{}Z", r.received_at.replace(' ', "T")))
            .unwrap()
            .timestamp_millis();
    assert_eq!(
        r.server_ts_ms,
        1_764_590_401_000 + (received - 1_764_590_460_000)
    );
    assert_eq!(r.platform, "android");
    assert_eq!(r.anon_id, "a3f1c2d4-0000-4000-8000-000000000001");
}

#[tokio::test]
async fn accepts_gzip_batch() {
    let h = harness();
    let body = batch("pk_demo_local", vec![event(1)]).to_string();
    let (status, resp) = send(
        &h.app,
        post_batch(Some("pk_demo_local"), gzip(body.as_bytes()), true),
    )
    .await;
    assert_eq!(status, 202);
    assert_eq!(json_body(resp).await["accepted"], 1);
}

#[tokio::test]
async fn invalid_gzip_is_400() {
    let h = harness();
    let (status, resp) = send(
        &h.app,
        post_batch(Some("pk_demo_local"), b"definitely not gzip".to_vec(), true),
    )
    .await;
    assert_eq!(status, 400);
    assert!(json_body(resp).await["error"].is_string());
}

#[tokio::test]
async fn unsupported_encoding_is_415() {
    let h = harness();
    let mut req = post_batch(Some("pk_demo_local"), b"{}".to_vec(), false);
    req.headers_mut()
        .insert("content-encoding", "br".parse().unwrap());
    let (status, _) = send(&h.app, req).await;
    assert_eq!(status, 415);
}

/// Build a schema-valid batch whose JSON is just over `target` bytes.
fn padded_batch(target: usize) -> String {
    let make = |i: u64| {
        let mut e = event(i);
        e["type"] = json!("custom");
        e["name"] = json!("pad");
        let props: serde_json::Map<String, Value> = (0..20)
            .map(|k| (format!("k{k}"), json!("x".repeat(128))))
            .collect();
        e["props"] = Value::Object(props);
        e
    };
    let per_event = make(1).to_string().len() + 1;
    let base = batch("pk_demo_local", vec![]).to_string().len();
    let n = ((target.saturating_sub(base)) / per_event) as u64;
    let mut events: Vec<Value> = (1..=n).map(make).collect();
    loop {
        let s = batch("pk_demo_local", events.clone()).to_string();
        if s.len() > target {
            return s;
        }
        events.push(make(events.len() as u64 + 1));
    }
}

#[tokio::test]
async fn decompressed_size_limit_is_413() {
    let h = harness();
    // Compresses to a few KiB but inflates to > 1 MiB.
    let body = padded_batch(1024 * 1024 + 10);
    let gz = gzip(body.as_bytes());
    assert!(gz.len() < 1024 * 1024);
    let (status, _) = send(&h.app, post_batch(Some("pk_demo_local"), gz, true)).await;
    assert_eq!(status, 413);
    assert!(h.sink.rows.lock().unwrap().is_empty());
}

#[tokio::test]
async fn plain_size_limit_is_413() {
    let h = harness();
    let body = padded_batch(1024 * 1024 + 10);
    let (status, _) = send(
        &h.app,
        post_batch(Some("pk_demo_local"), body.into_bytes(), false),
    )
    .await;
    assert_eq!(status, 413);
}

#[tokio::test]
async fn just_under_limit_is_accepted() {
    let h = harness();
    let mut body = padded_batch(1024 * 1024 - 4000);
    if body.len() > 1024 * 1024 {
        body = padded_batch(1024 * 1024 - 8000);
    }
    assert!(body.len() <= 1024 * 1024);
    let (status, _) = send(
        &h.app,
        post_batch(Some("pk_demo_local"), gzip(body.as_bytes()), true),
    )
    .await;
    assert_eq!(status, 202);
}

#[tokio::test]
async fn more_than_500_events_is_413() {
    let h = harness();
    let events: Vec<Value> = (1..=501).map(event).collect();
    let body = batch("pk_demo_local", events).to_string();
    let (status, _) = send(
        &h.app,
        post_batch(Some("pk_demo_local"), gzip(body.as_bytes()), true),
    )
    .await;
    assert_eq!(status, 413);
    let events: Vec<Value> = (1..=500).map(event).collect();
    let body = batch("pk_demo_local", events).to_string();
    let (status, resp) = send(
        &h.app,
        post_batch(Some("pk_demo_local"), gzip(body.as_bytes()), true),
    )
    .await;
    assert_eq!(status, 202);
    assert_eq!(json_body(resp).await["accepted"], 500);
}

#[tokio::test]
async fn missing_key_is_401() {
    let h = harness();
    let body = batch("pk_demo_local", vec![event(1)]).to_string();
    let (status, _) = send(&h.app, post_batch(None, body.into_bytes(), false)).await;
    assert_eq!(status, 401);
}

#[tokio::test]
async fn unknown_and_disabled_keys_are_401() {
    let h = harness();
    for key in ["pk_nope_nope", "pk_disabled"] {
        let body = batch(key, vec![event(1)]).to_string();
        let (status, resp) = send(&h.app, post_batch(Some(key), body.into_bytes(), false)).await;
        assert_eq!(status, 401, "{key}");
        assert!(json_body(resp).await["error"].is_string());
    }
    assert!(h.sink.rows.lock().unwrap().is_empty());
}

#[tokio::test]
async fn key_mismatch_is_rejected() {
    let h = harness();
    let body = batch("pk_other_key", vec![event(1)]).to_string();
    let (status, resp) = send(
        &h.app,
        post_batch(Some("pk_demo_local"), body.into_bytes(), false),
    )
    .await;
    assert_eq!(status, 400);
    assert!(
        json_body(resp).await["error"]
            .as_str()
            .unwrap()
            .contains("project_key")
    );
    assert!(h.sink.rows.lock().unwrap().is_empty());
}

#[tokio::test]
async fn invalid_json_and_envelope_are_400_with_json_error() {
    let h = harness();
    let (status, resp) = send(
        &h.app,
        post_batch(Some("pk_demo_local"), b"{not json".to_vec(), false),
    )
    .await;
    assert_eq!(status, 400);
    assert!(json_body(resp).await["error"].is_string());

    let mut b = batch("pk_demo_local", vec![event(1)]);
    b["protocol_version"] = json!(2);
    let (status, resp) = send(
        &h.app,
        post_batch(Some("pk_demo_local"), b.to_string().into_bytes(), false),
    )
    .await;
    assert_eq!(status, 400);
    let j = json_body(resp).await;
    assert_eq!(j["error"], "invalid envelope");
    assert!(
        j["details"][0]
            .as_str()
            .unwrap()
            .contains("/protocol_version")
    );
}

#[tokio::test]
async fn per_event_rejection() {
    let h = harness();
    let mut bad_type = event(2);
    bad_type["type"] = json!("page_view");
    let mut missing_screen = event(3);
    missing_screen.as_object_mut().unwrap().remove("screen_id");
    let body = batch(
        "pk_demo_local",
        vec![event(1), bad_type, missing_screen, event(4)],
    )
    .to_string();
    let (status, resp) = send(
        &h.app,
        post_batch(Some("pk_demo_local"), body.into_bytes(), false),
    )
    .await;
    assert_eq!(status, 202);
    let j = json_body(resp).await;
    assert_eq!(j["accepted"], 2);
    let rejected = j["rejected"].as_array().unwrap();
    assert_eq!(
        rejected
            .iter()
            .map(|r| r["index"].as_u64().unwrap())
            .collect::<Vec<_>>(),
        vec![1, 2]
    );
    assert!(rejected[0]["reason"].as_str().unwrap().contains("/type"));
    assert!(
        rejected[1]["reason"]
            .as_str()
            .unwrap()
            .contains("screen_id")
    );
    let seqs: Vec<u64> = h.sink.rows.lock().unwrap().iter().map(|r| r.seq).collect();
    assert_eq!(seqs, vec![1, 4]);
}

#[tokio::test]
async fn all_events_rejected_skips_insert() {
    let h = harness();
    let mut bad = event(1);
    bad["seq"] = json!(0);
    let body = batch("pk_demo_local", vec![bad]).to_string();
    let (status, resp) = send(
        &h.app,
        post_batch(Some("pk_demo_local"), body.into_bytes(), false),
    )
    .await;
    assert_eq!(status, 202);
    assert_eq!(json_body(resp).await["accepted"], 0);
    assert_eq!(*h.sink.inserts.lock().unwrap(), 0);
}

#[tokio::test]
async fn sink_failure_is_503() {
    let h = harness();
    h.sink.fail.store(true, Ordering::SeqCst);
    let body = batch("pk_demo_local", vec![event(1)]).to_string();
    let (status, _) = send(
        &h.app,
        post_batch(Some("pk_demo_local"), body.into_bytes(), false),
    )
    .await;
    assert_eq!(status, 503);
}

#[tokio::test]
async fn rate_limit_is_429_with_retry_after() {
    let h = harness_with(FakeProjects::with_demo(), 0.5, 2.0);
    let body = batch("pk_demo_local", vec![event(1)]).to_string();
    for _ in 0..2 {
        let (status, _) = send(
            &h.app,
            post_batch(Some("pk_demo_local"), body.clone().into_bytes(), false),
        )
        .await;
        assert_eq!(status, 202);
    }
    let (status, resp) = send(
        &h.app,
        post_batch(Some("pk_demo_local"), body.into_bytes(), false),
    )
    .await;
    assert_eq!(status, 429);
    let retry: u64 = resp.headers()["retry-after"]
        .to_str()
        .unwrap()
        .parse()
        .unwrap();
    assert!((1..=2).contains(&retry), "{retry}");
}

#[tokio::test]
async fn key_lookups_are_cached() {
    let h = harness();
    let body = batch("pk_demo_local", vec![event(1)]).to_string();
    for _ in 0..5 {
        send(
            &h.app,
            post_batch(Some("pk_demo_local"), body.clone().into_bytes(), false),
        )
        .await;
    }
    assert_eq!(*h.projects.lookups.lock().unwrap(), 1);
}

#[tokio::test]
async fn retried_batch_produces_identical_dedup_keys() {
    // The ClickHouse dedup key is (project_id, toDate(client_ts), session_id, seq, event_id):
    // a retry must produce identical values for all of them even though server_ts differs.
    let h = harness();
    let mut b = batch("pk_demo_local", vec![event(1)]);
    send(
        &h.app,
        post_batch(Some("pk_demo_local"), b.to_string().into_bytes(), false),
    )
    .await;
    b["sent_at"] = json!(1_764_590_999_000u64); // client re-stamps sent_at on retry
    b["events"][0]["id"] = json!(b["events"][0]["id"].as_str().unwrap().to_uppercase());
    send(
        &h.app,
        post_batch(Some("pk_demo_local"), b.to_string().into_bytes(), false),
    )
    .await;
    let rows = h.sink.rows.lock().unwrap().clone();
    let key = |r: &app_analytics_server::model::EventRow| {
        (
            r.project_id.clone(),
            r.client_ts.clone(),
            r.session_id.clone(),
            r.seq,
            r.event_id.clone(),
        )
    };
    assert_eq!(key(&rows[0]), key(&rows[1]));
    assert_ne!(rows[0].server_ts, rows[1].server_ts);
}
