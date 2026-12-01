//! Coarse location: ingestion enrichment, the IP-never-stored guarantee,
//! `/geo`, the settings extension and the `country` filters.

mod common;

use std::net::SocketAddr;

use axum::body::Body;
use axum::extract::ConnectInfo;
use axum::http::Request;
use common::*;
use pixelfree_server::geo::GeoLevel;
use pixelfree_server::store::{GeoData, Role};
use serde_json::{Value, json};

const P: &str = "/v1/admin/projects/00000000-0000-0000-0000-000000000001";

fn batch_req(xff: Option<&str>, peer: Option<&str>) -> Request<Body> {
    let body = serde_json::to_vec(&batch("pk_demo_local", vec![event(1), event(2)])).unwrap();
    let mut req = post_batch(Some("pk_demo_local"), body, false);
    if let Some(x) = xff {
        req.headers_mut()
            .insert("x-forwarded-for", x.parse().unwrap());
    }
    if let Some(p) = peer {
        let addr: SocketAddr = p.parse().unwrap();
        req.extensions_mut().insert(ConnectInfo(addr));
    }
    req
}

fn geo_of(h: &Harness) -> Vec<(String, String, String)> {
    h.sink
        .rows
        .lock()
        .unwrap()
        .iter()
        .map(|r| {
            (
                r.geo_country.clone(),
                r.geo_region.clone(),
                r.geo_city.clone(),
            )
        })
        .collect()
}

fn t(a: &str, b: &str, c: &str) -> (String, String, String) {
    (a.into(), b.into(), c.into())
}

#[tokio::test]
async fn forwarded_ip_is_resolved_and_never_stored() {
    let h = harness();
    let ip = "8.8.8.8";
    let (status, resp) = send(&h.app, batch_req(Some(&format!("{ip}, 10.0.0.1")), None)).await;
    assert_eq!(status, 202);
    let body = json_body(resp).await.to_string();
    assert!(!body.contains(ip));
    // Default level = region.
    assert_eq!(geo_of(&h), vec![t("US", "California", ""); 2]);
    // The IP appears nowhere in what is sent to ClickHouse (serialized rows)
    // nor in the in-memory row values.
    let rows = h.sink.rows.lock().unwrap().clone();
    let wire: String = rows
        .iter()
        .map(|r| serde_json::to_string(r).unwrap())
        .collect();
    assert!(!wire.contains(ip), "IP leaked into inserted rows: {wire}");
    assert!(!wire.contains("10.0.0.1"));
    assert!(!format!("{rows:?}").contains(ip));
    let j: Value = serde_json::from_str(&serde_json::to_string(&rows[0]).unwrap()).unwrap();
    assert_eq!(j["geo_country"], "US");
    assert_eq!(j["geo_region"], "California");
    assert_eq!(j["geo_city"], "");
    // No column could carry an address.
    for (k, v) in j.as_object().unwrap() {
        if let Some(s) = v.as_str() {
            assert!(
                s.parse::<std::net::IpAddr>().is_err(),
                "{k} looks like an IP: {s}"
            );
        }
    }
}

#[tokio::test]
async fn levels_control_stored_fields() {
    for (level, want) in [
        (GeoLevel::Off, t("", "", "")),
        (GeoLevel::Country, t("IN", "", "")),
        (GeoLevel::Region, t("IN", "Telangana", "")),
        (GeoLevel::City, t("IN", "Telangana", "Hyderabad")),
    ] {
        let h = harness();
        *h.projects.geo_level.lock().unwrap() = level;
        let (status, _) = send(&h.app, batch_req(Some("49.36.10.20"), None)).await;
        assert_eq!(status, 202);
        assert_eq!(geo_of(&h), vec![want.clone(); 2], "{level:?}");
    }
}

#[tokio::test]
async fn diagnostics_events_never_carry_location() {
    let h = harness();
    let diag = json!({
        "id": "0e0a0000-0000-4000-8000-000000000009", "type": "error_summary",
        "session_id": "5e1f0c2a-7d3b-4c8e-9a6f-1b2c3d4e5f60", "seq": 9,
        "ts": 1_764_590_409_000u64, "purpose": "diagnostics",
        "error_type": "TypeError", "handled": false
    });
    let body = serde_json::to_vec(&batch("pk_demo_local", vec![event(1), diag])).unwrap();
    let mut req = post_batch(Some("pk_demo_local"), body, false);
    req.headers_mut()
        .insert("x-forwarded-for", "8.8.8.8".parse().unwrap());
    let (status, resp) = send(&h.app, req).await;
    assert_eq!(status, 202);
    assert_eq!(json_body(resp).await["accepted"], 2);
    assert_eq!(geo_of(&h), vec![t("US", "California", ""), t("", "", "")]);
}

#[tokio::test]
async fn private_unknown_and_garbage_addresses_store_nothing() {
    for xff in [
        "10.1.2.3",
        "192.168.0.10",
        "100.64.3.4",
        "::1",
        "fe80::1",
        "garbage",
        "203.0.113.5",
    ] {
        let h = harness();
        let (status, _) = send(&h.app, batch_req(Some(xff), None)).await;
        assert_eq!(status, 202, "{xff}");
        assert_eq!(geo_of(&h), vec![t("", "", ""); 2], "{xff}");
    }
    // Garbage XFF falls back to the TCP peer.
    let h = harness();
    send(&h.app, batch_req(Some("nonsense"), Some("5.9.1.1:4444"))).await;
    assert_eq!(geo_of(&h)[0].0, "DE");
}

#[tokio::test]
async fn without_trust_proxy_only_the_peer_counts() {
    let h = harness_opts(FakeProjects::with_demo(), 0.0, 1.0, false);
    send(&h.app, batch_req(Some("8.8.8.8"), None)).await;
    assert_eq!(geo_of(&h)[0], t("", "", ""));
    let h = harness_opts(FakeProjects::with_demo(), 0.0, 1.0, false);
    send(&h.app, batch_req(Some("8.8.8.8"), Some("5.9.7.7:5000"))).await;
    assert_eq!(geo_of(&h)[0], t("DE", "Saxony", ""));
    let h = harness_opts(FakeProjects::with_demo(), 0.0, 1.0, false);
    send(&h.app, batch_req(None, Some("[::ffff:8.8.8.8]:443"))).await;
    assert_eq!(geo_of(&h)[0].0, "US");
}

#[tokio::test]
async fn errors_never_echo_the_ip() {
    let h = harness();
    let mut req = post_batch(Some("pk_demo_local"), b"{not json".to_vec(), false);
    req.headers_mut()
        .insert("x-forwarded-for", "8.8.8.8".parse().unwrap());
    let (status, resp) = send(&h.app, req).await;
    assert_eq!(status, 400);
    assert!(!json_body(resp).await.to_string().contains("8.8.8.8"));
    let mut req = post_batch(Some("pk_unknown"), b"{}".to_vec(), false);
    req.headers_mut()
        .insert("x-forwarded-for", "8.8.8.8".parse().unwrap());
    let (status, resp) = send(&h.app, req).await;
    assert_eq!(status, 401);
    assert!(!json_body(resp).await.to_string().contains("8.8.8.8"));
}

// ------------------------------------------------------------------ admin

fn req(method: &str, path: &str, token: Option<&str>, body: Option<Value>) -> Request<Body> {
    let mut b = Request::builder().method(method).uri(path);
    if let Some(t) = token {
        b = b.header("authorization", format!("Bearer {t}"));
    }
    match body {
        Some(v) => b
            .header("content-type", "application/json")
            .body(Body::from(v.to_string()))
            .unwrap(),
        None => b.body(Body::empty()).unwrap(),
    }
}

async fn call(
    h: &Harness,
    method: &str,
    path: &str,
    token: &str,
    body: Option<Value>,
) -> (u16, Value) {
    let (s, resp) = send(&h.app, req(method, path, Some(token), body)).await;
    (s, json_body(resp).await)
}

#[tokio::test]
async fn geo_endpoint_auth_and_validation() {
    let h = harness();
    assert_eq!(
        send(&h.app, req("GET", &format!("{P}/geo"), None, None))
            .await
            .0,
        401
    );
    let (_, outsider) = h.user_with_session("out@example.com", false);
    assert_eq!(
        call(&h, "GET", &format!("{P}/geo"), &outsider, None)
            .await
            .0,
        404
    );
    let (viewer, vt) = h.user_with_session("viewer@example.com", false);
    h.add_member(DEMO_PROJECT, &viewer, Role::Viewer);
    assert_eq!(call(&h, "GET", &format!("{P}/geo"), &vt, None).await.0, 200);
    for bad in [
        "days=0",
        "days=91",
        "level=street",
        "level=off",
        "level=Country",
        "country=in",
        "country=IND",
        "country=other",
    ] {
        assert_eq!(
            call(&h, "GET", &format!("{P}/geo?{bad}"), ADMIN, None)
                .await
                .0,
            400,
            "{bad}"
        );
    }
    assert_eq!(
        call(&h, "GET", "/v1/admin/projects/not-a-uuid/geo", ADMIN, None)
            .await
            .0,
        400
    );
}

#[tokio::test]
async fn geo_endpoint_shape_and_k_anonymity() {
    let h = harness();
    *h.analytics.geo.lock().unwrap() = GeoData {
        rows: vec![
            geo_count("IN", "Telangana", "", 20, 31),
            geo_count("IN", "Kerala", "", 2, 2),
            geo_count("US", "California", "", 6, 7),
            geo_count("DE", "Berlin", "", 1, 1),
        ],
        countries: vec![("IN".into(), 22), ("US".into(), 6), ("DE".into(), 1)],
        regions: vec![],
        total_users: 40,
        total_sessions: 50,
    };
    let (s, j) = call(
        &h,
        "GET",
        &format!("{P}/geo?days=30&level=region"),
        ADMIN,
        None,
    )
    .await;
    assert_eq!(s, 200);
    assert_eq!(
        j,
        json!({
            "days": 30, "level": "region", "country": null, "min_users": MIN_USERS,
            "total_users": 40, "total_sessions": 50,
            "rows": [
                {"country": "IN", "region": "Telangana", "users": 20, "sessions": 31},
                {"country": "US", "region": "California", "users": 6, "sessions": 7},
                {"country": "IN", "region": "other", "users": 2, "sessions": 2},
                {"country": "other", "region": null, "users": 1, "sessions": 1}
            ]
        })
    );
    assert_eq!(
        *h.analytics.geo_args.lock().unwrap(),
        Some((GeoLevel::Region, None))
    );

    // Country level (default), with a country filter passed through.
    *h.analytics.geo.lock().unwrap() = GeoData {
        rows: vec![geo_count("IN", "", "", 3, 4)],
        ..Default::default()
    };
    let (s, j) = call(&h, "GET", &format!("{P}/geo?country=IN"), ADMIN, None).await;
    assert_eq!(s, 200);
    assert_eq!(j["level"], "country");
    assert_eq!(j["days"], 7);
    assert_eq!(j["country"], "IN");
    assert_eq!(
        j["rows"],
        json!([{"country": "other", "users": 3, "sessions": 4}])
    );
    assert_eq!(
        *h.analytics.geo_args.lock().unwrap(),
        Some((GeoLevel::Country, Some("IN".into())))
    );
}

#[tokio::test]
async fn settings_geo_level_round_trip_and_audit() {
    let h = harness();
    let (s, j) = call(&h, "GET", &format!("{P}/settings"), ADMIN, None).await;
    assert_eq!(s, 200);
    assert_eq!(j["geo_level"], "region");

    // Subset: geo_level only leaves retention untouched.
    call(
        &h,
        "PUT",
        &format!("{P}/settings"),
        ADMIN,
        Some(json!({"retention_days": 30})),
    )
    .await;
    let (s, j) = call(
        &h,
        "PUT",
        &format!("{P}/settings"),
        ADMIN,
        Some(json!({"geo_level": "city"})),
    )
    .await;
    assert_eq!(s, 200);
    assert_eq!(
        j,
        json!({"retention_days": 30, "max_retention_days": 90, "geo_level": "city"})
    );
    let audit = h.accounts.audit.lock().unwrap().last().unwrap().1.clone();
    assert_eq!(audit.action, "settings.update");
    assert_eq!(
        audit.details,
        json!({"geo_level": {"from": "region", "to": "city"}})
    );

    // Both keys at once, audited together.
    let (s, j) = call(
        &h,
        "PUT",
        &format!("{P}/settings"),
        ADMIN,
        Some(json!({"retention_days": null, "geo_level": "off"})),
    )
    .await;
    assert_eq!(s, 200);
    assert_eq!(j["geo_level"], "off");
    assert_eq!(j["retention_days"], Value::Null);
    let audit = h.accounts.audit.lock().unwrap().last().unwrap().1.clone();
    assert_eq!(
        audit.details,
        json!({"retention_days": {"from": 30, "to": null}, "geo_level": {"from": "city", "to": "off"}})
    );

    for bad in [
        json!({"geo_level": "street"}),
        json!({"geo_level": null}),
        json!({}),
    ] {
        assert_eq!(
            call(
                &h,
                "PUT",
                &format!("{P}/settings"),
                ADMIN,
                Some(bad.clone())
            )
            .await
            .0,
            400,
            "{bad}"
        );
    }
    // Viewers can read but not change it.
    let (viewer, vt) = h.user_with_session("v@example.com", false);
    h.add_member(DEMO_PROJECT, &viewer, Role::Viewer);
    assert_eq!(
        call(&h, "GET", &format!("{P}/settings"), &vt, None).await.1["geo_level"],
        "off"
    );
    assert_eq!(
        call(
            &h,
            "PUT",
            &format!("{P}/settings"),
            &vt,
            Some(json!({"geo_level": "city"}))
        )
        .await
        .0,
        403
    );
}

#[tokio::test]
async fn level_change_invalidates_the_key_cache() {
    let h = harness();
    send(&h.app, batch_req(Some("49.36.1.1"), None)).await;
    assert_eq!(geo_of(&h)[0], t("IN", "Telangana", ""));
    // The store now says `city`; without invalidation the cached `region`
    // would be used for KEY_CACHE_TTL_SECS.
    *h.projects.geo_level.lock().unwrap() = GeoLevel::City;
    send(&h.app, batch_req(Some("49.36.1.1"), None)).await;
    assert_eq!(geo_of(&h)[2], t("IN", "Telangana", ""), "still cached");
    let (s, _) = call(
        &h,
        "PUT",
        &format!("{P}/settings"),
        ADMIN,
        Some(json!({"geo_level": "city"})),
    )
    .await;
    assert_eq!(s, 200);
    send(&h.app, batch_req(Some("49.36.1.1"), None)).await;
    assert_eq!(geo_of(&h)[4], t("IN", "Telangana", "Hyderabad"));
}

#[tokio::test]
async fn country_filter_on_overview_sessions_funnel() {
    let h = harness();
    assert_eq!(
        call(&h, "GET", &format!("{P}/overview?country=IN"), ADMIN, None)
            .await
            .0,
        200
    );
    assert_eq!(
        call(&h, "GET", &format!("{P}/overview"), ADMIN, None)
            .await
            .0,
        200
    );
    assert_eq!(
        call(&h, "GET", &format!("{P}/sessions?country=US"), ADMIN, None)
            .await
            .0,
        200
    );
    let steps = json!([{"type": "screen_view"}]);
    assert_eq!(
        call(
            &h,
            "POST",
            &format!("{P}/funnel"),
            ADMIN,
            Some(json!({"steps": steps, "country": "DE"}))
        )
        .await
        .0,
        200
    );
    assert_eq!(
        *h.analytics.countries.lock().unwrap(),
        vec![
            ("overview".to_string(), Some("IN".to_string())),
            ("overview".to_string(), None),
            ("sessions".to_string(), Some("US".to_string())),
            ("funnel".to_string(), Some("DE".to_string())),
        ]
    );
    for path in [
        "overview?country=in",
        "sessions?country=USA",
        "overview?country=",
    ] {
        assert_eq!(
            call(&h, "GET", &format!("{P}/{path}"), ADMIN, None).await.0,
            400,
            "{path}"
        );
    }
    assert_eq!(
        call(
            &h,
            "POST",
            &format!("{P}/funnel"),
            ADMIN,
            Some(json!({"steps": steps, "country": "x"}))
        )
        .await
        .0,
        400
    );
    assert_eq!(h.analytics.countries.lock().unwrap().len(), 4);
}
