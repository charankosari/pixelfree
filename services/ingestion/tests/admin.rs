mod common;

use axum::body::Body;
use axum::http::Request;
use common::*;
use serde_json::json;
use uuid::Uuid;

fn get(path: &str, token: Option<&str>) -> Request<Body> {
    let mut b = Request::get(path);
    if let Some(t) = token {
        b = b.header("authorization", format!("Bearer {t}"));
    }
    b.body(Body::empty()).unwrap()
}

fn post(path: &str, body: serde_json::Value) -> Request<Body> {
    Request::post(path)
        .header("authorization", format!("Bearer {ADMIN}"))
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

#[tokio::test]
async fn requires_bearer_token() {
    let h = harness();
    assert_eq!(send(&h.app, get("/v1/admin/projects", None)).await.0, 401);
    assert_eq!(
        send(&h.app, get("/v1/admin/projects", Some("wrong")))
            .await
            .0,
        401
    );
    let (status, resp) = send(&h.app, get("/v1/admin/projects", Some(ADMIN))).await;
    assert_eq!(status, 200);
    assert_eq!(
        json_body(resp).await["projects"][0]["public_key"],
        "pk_demo_local"
    );
}

#[tokio::test]
async fn cors_preflight_and_headers() {
    let h = harness();
    let req = Request::builder()
        .method("OPTIONS")
        .uri("/v1/admin/projects")
        .header("origin", "http://localhost:5173")
        .header("access-control-request-method", "GET")
        .header("access-control-request-headers", "authorization")
        .body(Body::empty())
        .unwrap();
    let (status, resp) = send(&h.app, req).await;
    assert!(status < 300, "{status}");
    assert!(resp.headers().contains_key("access-control-allow-origin"));
}

#[tokio::test]
async fn creates_project_with_pk_key() {
    let h = harness();
    let (status, resp) = send(
        &h.app,
        post("/v1/admin/projects", json!({"name": "My App"})),
    )
    .await;
    assert_eq!(status, 201);
    let j = json_body(resp).await;
    let key = j["public_key"].as_str().unwrap();
    assert!(key.starts_with("pk_") && key.len() == 35, "{key}");
    assert!(key[3..].chars().all(|c| c.is_ascii_alphanumeric()));
    assert_eq!(j["name"], "My App");
    assert_eq!(
        send(&h.app, post("/v1/admin/projects", json!({"name": " "})))
            .await
            .0,
        400
    );
}

#[tokio::test]
async fn queries_are_scoped_to_path_project() {
    let h = harness();
    let p = DEMO_PROJECT;
    for path in [
        format!("/v1/admin/projects/{p}/overview?days=7"),
        format!("/v1/admin/projects/{p}/sessions?limit=10"),
        format!("/v1/admin/projects/{p}/screens"),
    ] {
        let (status, _) = send(&h.app, get(&path, Some(ADMIN))).await;
        assert_eq!(status, 200, "{path}");
    }
    let calls = h.analytics.calls.lock().unwrap().clone();
    assert_eq!(calls.len(), 3);
    assert!(calls.iter().all(|(_, id)| *id == p));
}

#[tokio::test]
async fn unknown_project_is_404_and_not_queried() {
    let h = harness();
    let other = Uuid::new_v4();
    let (status, _) = send(
        &h.app,
        get(&format!("/v1/admin/projects/{other}/overview"), Some(ADMIN)),
    )
    .await;
    assert_eq!(status, 404);
    let (status, _) = send(
        &h.app,
        get("/v1/admin/projects/not-a-uuid/overview", Some(ADMIN)),
    )
    .await;
    assert_eq!(status, 400);
    assert!(h.analytics.calls.lock().unwrap().is_empty());
}

#[tokio::test]
async fn overview_is_dense() {
    let h = harness();
    let (status, resp) = send(
        &h.app,
        get(
            &format!("/v1/admin/projects/{DEMO_PROJECT}/overview?days=7"),
            Some(ADMIN),
        ),
    )
    .await;
    assert_eq!(status, 200);
    let j = json_body(resp).await;
    let series = j["series"].as_array().unwrap();
    assert_eq!(series.len(), 7);
    assert_eq!(series[6]["events"], 10);
    assert_eq!(series[0]["events"], 0);
    assert_eq!(j["totals"]["sessions"], 2);
    let (status, _) = send(
        &h.app,
        get(
            &format!("/v1/admin/projects/{DEMO_PROJECT}/overview?days=0"),
            Some(ADMIN),
        ),
    )
    .await;
    assert_eq!(status, 400);
}

#[tokio::test]
async fn session_events_validates_ids() {
    let h = harness();
    let (status, _) = send(
        &h.app,
        get(
            &format!("/v1/admin/projects/{DEMO_PROJECT}/sessions/bad/events"),
            Some(ADMIN),
        ),
    )
    .await;
    assert_eq!(status, 400);
    let s = Uuid::new_v4();
    let (status, _) = send(
        &h.app,
        get(
            &format!("/v1/admin/projects/{DEMO_PROJECT}/sessions/{s}/events"),
            Some(ADMIN),
        ),
    )
    .await;
    assert_eq!(status, 404, "empty session -> 404");
}

#[tokio::test]
async fn funnel_counts_cumulative_levels() {
    let h = harness();
    // windowFunnel levels: 5 sessions reached 0 steps, 4 reached 1, 3 reached 2, 2 reached 3.
    *h.analytics.funnel_levels.lock().unwrap() = vec![(0, 5), (1, 4), (2, 3), (3, 2)];
    let body = json!({
        "steps": [
            {"type": "screen_view", "screen_id": "home"},
            {"type": "custom", "name": "add_to_cart"},
            {"type": "custom", "name": "purchase_completed"}
        ],
        "window_ms": 1800000,
        "days": 7
    });
    let (status, resp) = send(
        &h.app,
        post(&format!("/v1/admin/projects/{DEMO_PROJECT}/funnel"), body),
    )
    .await;
    assert_eq!(status, 200);
    let j = json_body(resp).await;
    let counts: Vec<u64> = j["steps"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["sessions"].as_u64().unwrap())
        .collect();
    assert_eq!(counts, vec![9, 5, 2]);
}

#[tokio::test]
async fn funnel_rejects_bad_steps() {
    let h = harness();
    for steps in [
        json!([]),
        json!([{"type": "nope"}]),
        json!([{"type": "screen_view", "screen_id": "x' OR 1=1 --"}]),
        json!([{"type": "custom", "name": "Bad Name"}]),
    ] {
        let (status, _) = send(
            &h.app,
            post(
                &format!("/v1/admin/projects/{DEMO_PROJECT}/funnel"),
                json!({"steps": steps}),
            ),
        )
        .await;
        assert_eq!(status, 400, "{steps}");
    }
}

fn heatmap_fixture(sessions: u64) -> pixelfree_server::store::HeatmapData {
    use pixelfree_server::store::{HeatmapCell, HeatmapData, TargetTaps};
    HeatmapData {
        total_taps: 93,
        sessions,
        cells: vec![HeatmapCell { c: 5, r: 7, n: 12 }],
        targets: vec![TargetTaps {
            target_id: "product_card_1".into(),
            taps: 30,
            sessions: 22,
        }],
        keyframe: Some(json!({"viewport": {"w": 411.4, "h": 817.5}, "nodes": []})),
    }
}

#[tokio::test]
async fn heatmap_requires_auth_and_valid_screen_id() {
    let h = harness();
    let base = format!("/v1/admin/projects/{DEMO_PROJECT}/heatmap");
    assert_eq!(
        send(&h.app, get(&format!("{base}?screen_id=home"), None))
            .await
            .0,
        401
    );
    for q in [
        "",
        "?screen_id=",
        "?screen_id=a%20b",
        "?screen_id=x'%20OR%201=1",
        "?screen_id=home&days=0",
        "?screen_id=home&days=91",
    ] {
        let (status, _) = send(&h.app, get(&format!("{base}{q}"), Some(ADMIN))).await;
        assert_eq!(status, 400, "{q}");
    }
    let other = Uuid::new_v4();
    let (status, _) = send(
        &h.app,
        get(
            &format!("/v1/admin/projects/{other}/heatmap?screen_id=home"),
            Some(ADMIN),
        ),
    )
    .await;
    assert_eq!(status, 404);
    assert!(h.analytics.calls.lock().unwrap().is_empty());
}

#[tokio::test]
async fn heatmap_shape_above_threshold() {
    let h = harness();
    *h.analytics.heatmap.lock().unwrap() = heatmap_fixture(41);
    let (status, resp) = send(
        &h.app,
        get(
            &format!("/v1/admin/projects/{DEMO_PROJECT}/heatmap?screen_id=auth:login/v2&days=14"),
            Some(ADMIN),
        ),
    )
    .await;
    assert_eq!(status, 200);
    let j = json_body(resp).await;
    assert_eq!(
        j,
        json!({
            "screen_id": "auth:login/v2", "days": 14, "grid": {"cols": 12, "rows": 24},
            "total_taps": 93, "sessions": 41, "min_sessions": MIN_SESSIONS, "suppressed": false,
            "cells": [{"c": 5, "r": 7, "n": 12}],
            "targets": [{"target_id": "product_card_1", "taps": 30, "sessions": 22}],
            "keyframe": {"viewport": {"w": 411.4, "h": 817.5}, "nodes": []}
        })
    );
    assert_eq!(
        *h.analytics.heatmap_args.lock().unwrap(),
        Some(("auth:login/v2".to_string(), MIN_SESSIONS))
    );
    assert_eq!(
        h.analytics.calls.lock().unwrap().clone(),
        vec![("heatmap".to_string(), DEMO_PROJECT)]
    );
}

#[tokio::test]
async fn heatmap_suppressed_below_threshold() {
    let h = harness();
    // The fake returns cells/targets anyway: the handler must withhold them.
    *h.analytics.heatmap.lock().unwrap() = heatmap_fixture(MIN_SESSIONS - 1);
    let (status, resp) = send(
        &h.app,
        get(
            &format!("/v1/admin/projects/{DEMO_PROJECT}/heatmap?screen_id=home"),
            Some(ADMIN),
        ),
    )
    .await;
    assert_eq!(status, 200);
    let j = json_body(resp).await;
    assert_eq!(j["suppressed"], true);
    assert_eq!(j["days"], 7);
    assert_eq!(j["sessions"], MIN_SESSIONS - 1);
    assert_eq!(j["total_taps"], 93);
    assert_eq!(j["cells"], json!([]));
    assert_eq!(j["targets"], json!([]));

    // Exactly at the threshold is not suppressed; no keyframe -> null.
    let mut data = heatmap_fixture(MIN_SESSIONS);
    data.keyframe = None;
    *h.analytics.heatmap.lock().unwrap() = data;
    let (_, resp) = send(
        &h.app,
        get(
            &format!("/v1/admin/projects/{DEMO_PROJECT}/heatmap?screen_id=home"),
            Some(ADMIN),
        ),
    )
    .await;
    let j = json_body(resp).await;
    assert_eq!(j["suppressed"], false);
    assert_eq!(j["cells"].as_array().unwrap().len(), 1);
    assert!(j["keyframe"].is_null());
}

#[tokio::test]
async fn issues_shape_and_auth() {
    use pixelfree_server::store::{DeadTap, RageTap, UxIssues};
    let h = harness();
    let path = format!("/v1/admin/projects/{DEMO_PROJECT}/issues?days=30");
    assert_eq!(send(&h.app, get(&path, None)).await.0, 401);
    assert_eq!(send(&h.app, get(&path, Some("nope"))).await.0, 401);
    assert_eq!(
        send(
            &h.app,
            get(
                &format!("/v1/admin/projects/{DEMO_PROJECT}/issues?days=0"),
                Some(ADMIN)
            )
        )
        .await
        .0,
        400
    );
    *h.analytics.issues.lock().unwrap() = UxIssues {
        rage_taps: vec![RageTap {
            screen_id: Some("home".into()),
            target_id: "auto:c3r12".into(),
            occurrences: 2,
            sessions: 2,
            example_sessions: vec!["s2".into(), "s1".into()],
        }],
        dead_taps: vec![DeadTap {
            screen_id: None,
            target_id: "buy".into(),
            taps: 3,
            dead: 1,
            dead_ratio: 0.333,
            sessions: 1,
            example_sessions: vec!["s3".into()],
        }],
    };
    let (status, resp) = send(&h.app, get(&path, Some(ADMIN))).await;
    assert_eq!(status, 200);
    assert_eq!(
        json_body(resp).await,
        json!({
            "days": 30,
            "rage_taps": [{"screen_id": "home", "target_id": "auto:c3r12", "occurrences": 2,
                           "sessions": 2, "example_sessions": ["s2", "s1"]}],
            "dead_taps": [{"screen_id": null, "target_id": "buy", "taps": 3, "dead": 1,
                           "dead_ratio": 0.333, "sessions": 1, "example_sessions": ["s3"]}]
        })
    );
    let (status, resp) = send(
        &h.app,
        get(
            &format!("/v1/admin/projects/{DEMO_PROJECT}/issues"),
            Some(ADMIN),
        ),
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(json_body(resp).await["days"], 7);
    assert!(
        h.analytics
            .calls
            .lock()
            .unwrap()
            .iter()
            .all(|(name, id)| name == "issues" && *id == DEMO_PROJECT)
    );
}

#[tokio::test]
async fn performance_shape_and_auth() {
    use pixelfree_server::store::{ErrorStats, PerformanceReport, RequestStats, StartupStats};
    let h = harness();
    let path = format!("/v1/admin/projects/{DEMO_PROJECT}/performance?days=7");
    assert_eq!(send(&h.app, get(&path, None)).await.0, 401);
    *h.analytics.performance.lock().unwrap() = PerformanceReport {
        requests: vec![RequestStats {
            method: "GET".into(),
            host: "api.shop.com".into(),
            route: "/v1/orders/:id".into(),
            count: 4,
            error_rate: 0.25,
            p50_ms: 80.0,
            p95_ms: 410.0,
        }],
        startup: StartupStats {
            count: 2,
            p50_ms: Some(840.0),
            p95_ms: Some(1200.0),
        },
        frames: vec![],
        errors: vec![ErrorStats {
            error_type: "TypeError".into(),
            count: 3,
            sessions: 2,
            handled_ratio: 0.667,
        }],
    };
    let (status, resp) = send(&h.app, get(&path, Some(ADMIN))).await;
    assert_eq!(status, 200);
    assert_eq!(
        json_body(resp).await,
        json!({
            "days": 7,
            "requests": [{"method": "GET", "host": "api.shop.com", "route": "/v1/orders/:id", "count": 4,
                          "error_rate": 0.25, "p50_ms": 80.0, "p95_ms": 410.0}],
            "startup": {"count": 2, "p50_ms": 840.0, "p95_ms": 1200.0},
            "frames": [],
            "errors": [{"error_type": "TypeError", "count": 3, "sessions": 2, "handled_ratio": 0.667}]
        })
    );
}
