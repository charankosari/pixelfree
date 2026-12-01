//! Runs every file in protocol/fixtures/ingestion through the real handler and
//! through the unmodified schema.

mod common;

use std::path::PathBuf;

use app_analytics_server::validation::BatchValidator;
use common::*;
use serde_json::Value;

fn fixture_dir(kind: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../protocol/fixtures/ingestion")
        .join(kind)
}

fn load(kind: &str) -> Vec<(String, Value)> {
    let mut out: Vec<(String, Value)> = std::fs::read_dir(fixture_dir(kind))
        .unwrap_or_else(|e| panic!("reading {kind} fixtures: {e}"))
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .map(|p| {
            let name = p.file_name().unwrap().to_string_lossy().into_owned();
            let v: Value = serde_json::from_str(&std::fs::read_to_string(&p).unwrap()).unwrap();
            (name, v)
        })
        .collect();
    out.sort_by(|a, b| a.0.cmp(&b.0));
    assert!(!out.is_empty(), "no {kind} fixtures");
    out
}

async fn run(name: &str, fx: &Value) {
    let h = harness_with(
        FakeProjects {
            accept_any: true,
            ..Default::default()
        },
        0.0,
        1.0,
    );
    let batch = &fx["batch"];
    let key = batch
        .get("project_key")
        .and_then(Value::as_str)
        .unwrap_or("pk_test_fixture");
    let body = batch.to_string().into_bytes();
    let (status, resp) = send(&h.app, post_batch(Some(key), gzip(&body), true)).await;
    let expect = &fx["expect"];
    assert_eq!(
        status as u64,
        expect["status"].as_u64().unwrap(),
        "{name}: status"
    );
    let j = json_body(resp).await;
    if status == 202 {
        assert_eq!(j["accepted"], expect["accepted"], "{name}: accepted ({j})");
        let got: Vec<u64> = j["rejected"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| r["index"].as_u64().unwrap())
            .collect();
        let want: Vec<u64> = expect["rejected"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_u64().unwrap())
            .collect();
        assert_eq!(got, want, "{name}: rejected indices ({j})");
        assert_eq!(
            h.sink.rows.lock().unwrap().len() as u64,
            expect["accepted"].as_u64().unwrap()
        );
    } else {
        assert!(j["error"].is_string(), "{name}: JSON error body");
        assert!(
            h.sink.rows.lock().unwrap().is_empty(),
            "{name}: nothing stored"
        );
    }
}

#[tokio::test]
async fn valid_fixtures() {
    let v = BatchValidator::new();
    for (name, fx) in load("valid") {
        assert!(
            v.is_valid_full(&fx["batch"]),
            "{name} must pass the unmodified schema"
        );
        assert_eq!(fx["expect"]["status"], 202, "{name}");
        assert_eq!(
            fx["expect"]["rejected"].as_array().map(Vec::len),
            Some(0),
            "{name}"
        );
        run(&name, &fx).await;
    }
}

#[tokio::test]
async fn invalid_fixtures() {
    let v = BatchValidator::new();
    let all = load("invalid");
    assert!(all.iter().any(|(n, _)| n.starts_with("envelope_")));
    assert!(all.iter().any(|(n, _)| n.starts_with("events_")));
    for (name, fx) in all {
        assert!(
            !v.is_valid_full(&fx["batch"]),
            "{name} must fail the unmodified schema"
        );
        run(&name, &fx).await;
    }
}

/// The split validators (envelope + per-event) agree with the full schema:
/// a batch is fully valid iff the envelope and every event are valid.
#[tokio::test]
async fn split_validation_agrees_with_full_schema() {
    let v = BatchValidator::new();
    for (name, fx) in load("valid").into_iter().chain(load("invalid")) {
        let b = &fx["batch"];
        let split_ok = v.validate_envelope(b).is_ok()
            && b["events"]
                .as_array()
                .is_some_and(|evs| evs.iter().all(|e| v.validate_event(e).is_ok()));
        assert_eq!(split_ok, v.is_valid_full(b), "{name}");
        // Each individual event of an events_* fixture: rejected iff the full
        // schema rejects a batch containing only that event.
        if name.starts_with("events_") {
            for (i, e) in b["events"].as_array().unwrap().iter().enumerate() {
                let mut single = b.clone();
                single["events"] = Value::Array(vec![e.clone()]);
                assert_eq!(
                    v.validate_event(e).is_ok(),
                    v.is_valid_full(&single),
                    "{name} event {i}"
                );
            }
        }
    }
}
