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
