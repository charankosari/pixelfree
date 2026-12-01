mod common;

use axum::body::Body;
use axum::http::Request;
use common::*;
use pixelfree_server::store::Role;
use serde_json::{Value, json};
use uuid::Uuid;

const OTHER_PROJECT: Uuid = Uuid::from_u128(2);
const ANON: &str = "a3f1c2d4-0000-4000-8000-000000000001";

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

fn p(path: &str) -> String {
    format!("/v1/admin/projects/{DEMO_PROJECT}{path}")
}

async fn status(h: &Harness, method: &str, path: &str, token: &str, body: Option<Value>) -> u16 {
    send(&h.app, req(method, path, Some(token), body)).await.0
}

// ------------------------------------------------------------------ login / me

#[tokio::test]
async fn login_success_me_and_logout() {
    let h = harness();
    let u = h.add_user("ann@example.com", "correct-horse-1", false);
    h.add_member(DEMO_PROJECT, &u, Role::Viewer);

    let (st, resp) = send(
        &h.app,
        req(
            "POST",
            "/v1/auth/login",
            None,
            Some(json!({"email": " ANN@example.com", "password": "correct-horse-1"})),
        ),
    )
    .await;
    assert_eq!(st, 200);
    let j = json_body(resp).await;
    let token = j["token"].as_str().unwrap().to_string();
    assert_eq!(token.len(), 43);
    assert!(j["expires_at"].is_string());
    assert_eq!(j["user"]["email"], "ann@example.com");
    assert_eq!(j["user"]["is_admin"], false);
    assert_eq!(j["user"]["id"], u.id.to_string());
    // Only the hash is stored.
    let stored = h.accounts.sessions.lock().unwrap()[0].0.clone();
    assert_ne!(stored, token.as_bytes());

    let (st, resp) = send(&h.app, req("GET", "/v1/auth/me", Some(&token), None)).await;
    assert_eq!(st, 200);
    let me = json_body(resp).await;
    assert_eq!(me["user"]["email"], "ann@example.com");
    let projects = me["projects"].as_array().unwrap();
    assert_eq!(projects.len(), 1);
    assert_eq!(projects[0]["id"], DEMO_PROJECT.to_string());
    assert_eq!(projects[0]["role"], "viewer");
    assert_eq!(projects[0]["public_key"], "pk_demo_local");

    let (st, _) = send(&h.app, req("POST", "/v1/auth/logout", Some(&token), None)).await;
    assert_eq!(st, 204);
    assert_eq!(status(&h, "GET", "/v1/auth/me", &token, None).await, 401);
}

#[tokio::test]
async fn login_failures_are_uniform_and_rate_limited() {
    let h = harness();
    h.add_user("bob@example.com", "correct-horse-2", false);
    let login = |email: &str, pw: &str| {
        req(
            "POST",
            "/v1/auth/login",
            None,
            Some(json!({"email": email, "password": pw})),
        )
    };
    let (st, resp) = send(&h.app, login("bob@example.com", "wrong-password")).await;
    assert_eq!(st, 401);
    let wrong = json_body(resp).await;
    let (st, resp) = send(&h.app, login("nobody@example.com", "wrong-password")).await;
    assert_eq!(st, 401);
    assert_eq!(json_body(resp).await, wrong);
    assert_eq!(wrong, json!({"error": "invalid credentials"}));

    // 1 failure so far for bob; 9 more reach the limit.
    for _ in 0..9 {
        assert_eq!(
            send(&h.app, login("bob@example.com", "nope-nope-nope"))
                .await
                .0,
            401
        );
    }
    let (st, resp) = send(&h.app, login("BOB@example.com", "correct-horse-2")).await;
    assert_eq!(st, 429, "blocked even with the right password");
    assert!(resp.headers().contains_key("retry-after"));
    // Other emails are unaffected.
    assert_eq!(send(&h.app, login("nobody@example.com", "x")).await.0, 401);
}

#[tokio::test]
async fn me_with_admin_token_and_bad_tokens() {
    let h = harness();
    let (st, resp) = send(&h.app, req("GET", "/v1/auth/me", Some(ADMIN), None)).await;
    assert_eq!(st, 200);
    let me = json_body(resp).await;
    assert_eq!(
        me["user"],
        json!({"id": null, "email": "admin-token", "is_admin": true})
    );
    let projects = me["projects"].as_array().unwrap();
    assert_eq!(projects.len(), 2);
    assert!(projects.iter().all(|p| p["role"] == "owner"));

    assert_eq!(
        send(&h.app, req("GET", "/v1/auth/me", None, None)).await.0,
        401
    );
    assert_eq!(status(&h, "GET", "/v1/auth/me", "garbage", None).await, 401);
    // Expired session.
    let (u, _) = h.user_with_session("old@example.com", false);
    let (token, hash) = pixelfree_server::auth::new_token();
    h.accounts.sessions.lock().unwrap().push((
        hash,
        u.id,
        chrono::Utc::now() - chrono::Duration::seconds(1),
    ));
    assert_eq!(status(&h, "GET", "/v1/auth/me", &token, None).await, 401);
    assert_eq!(
        status(&h, "GET", "/v1/admin/projects", &token, None).await,
        401
    );
}

#[tokio::test]
async fn auth_cors_preflight() {
    let h = harness();
    let r = Request::builder()
        .method("OPTIONS")
        .uri("/v1/auth/me")
        .header("origin", "http://localhost:5173")
        .header("access-control-request-method", "GET")
        .header("access-control-request-headers", "authorization")
        .body(Body::empty())
        .unwrap();
    let (st, resp) = send(&h.app, r).await;
    assert!(st < 300, "{st}");
    let allow = resp
        .headers()
        .get("access-control-allow-headers")
        .unwrap()
        .to_str()
        .unwrap()
        .to_lowercase();
    assert!(allow.contains("authorization"));
    let r = Request::builder()
        .method("OPTIONS")
        .uri(p("/settings"))
        .header("origin", "http://localhost:5173")
        .header("access-control-request-method", "PUT")
        .body(Body::empty())
        .unwrap();
    let (_, resp) = send(&h.app, r).await;
    let methods = resp
        .headers()
        .get("access-control-allow-methods")
        .unwrap()
        .to_str()
        .unwrap()
        .to_string();
    assert!(
        methods.contains("PUT") && methods.contains("DELETE"),
        "{methods}"
    );
}

// ------------------------------------------------------------------ role matrix

#[tokio::test]
async fn viewer_reads_but_cannot_write() {
    let h = harness();
    let (u, t) = h.user_with_session("viewer@example.com", false);
    h.add_member(DEMO_PROJECT, &u, Role::Viewer);

    for path in [
        "/overview",
        "/sessions",
        "/screens",
        "/issues",
        "/performance",
        "/settings",
        "/audit",
        "/heatmap?screen_id=home",
    ] {
        assert_eq!(status(&h, "GET", &p(path), &t, None).await, 200, "{path}");
    }
    let funnel = json!({"steps": [{"type": "screen_view"}]});
    assert_eq!(
        status(&h, "POST", &p("/funnel"), &t, Some(funnel)).await,
        200
    );

    let del = json!({"anon_id": ANON});
    assert_eq!(
        status(&h, "POST", &p("/deletion"), &t, Some(del)).await,
        403
    );
    let put = json!({"retention_days": 30});
    assert_eq!(status(&h, "PUT", &p("/settings"), &t, Some(put)).await, 403);
    assert_eq!(status(&h, "GET", &p("/members"), &t, None).await, 403);
    let add = json!({"email": "viewer@example.com", "role": "owner"});
    assert_eq!(status(&h, "POST", &p("/members"), &t, Some(add)).await, 403);
    assert_eq!(
        status(
            &h,
            "POST",
            "/v1/admin/projects",
            &t,
            Some(json!({"name": "x"}))
        )
        .await,
        403
    );
    let user = json!({"email": "x@example.com", "password": "long-enough-1"});
    assert_eq!(
        status(&h, "POST", "/v1/admin/users", &t, Some(user)).await,
        403
    );
    assert!(h.eraser.deletes.lock().unwrap().is_empty());
    assert!(h.accounts.retention.lock().unwrap().is_empty());

    // Listing only shows accessible projects, with the role.
    let (_, resp) = send(&h.app, req("GET", "/v1/admin/projects", Some(&t), None)).await;
    let j = json_body(resp).await;
    let list = j["projects"].as_array().unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0]["role"], "viewer");
}

#[tokio::test]
async fn non_member_gets_404_without_queries() {
    let h = harness();
    let (u, t) = h.user_with_session("stranger@example.com", false);
    h.add_member(OTHER_PROJECT, &u, Role::Owner);
    for (m, path, body) in [
        ("GET", "/overview", None),
        ("GET", "/settings", None),
        ("GET", "/audit", None),
        ("POST", "/deletion", Some(json!({"anon_id": ANON}))),
        ("GET", "/members", None),
    ] {
        assert_eq!(status(&h, m, &p(path), &t, body).await, 404, "{path}");
    }
    assert!(h.analytics.calls.lock().unwrap().is_empty());
    // Unknown project: same 404.
    let unknown = format!("/v1/admin/projects/{}/overview", Uuid::from_u128(99));
    assert_eq!(status(&h, "GET", &unknown, &t, None).await, 404);
    // Their own project is fine.
    let own = format!("/v1/admin/projects/{OTHER_PROJECT}/overview");
    assert_eq!(status(&h, "GET", &own, &t, None).await, 200);
}

#[tokio::test]
async fn owner_and_superusers_can_write() {
    let h = harness();
    let (owner, ot) = h.user_with_session("owner@example.com", false);
    h.add_member(DEMO_PROJECT, &owner, Role::Owner);
    let (_, at) = h.user_with_session("root@example.com", true);
    for t in [ot.as_str(), at.as_str(), ADMIN] {
        let put = json!({"retention_days": 30});
        assert_eq!(status(&h, "PUT", &p("/settings"), t, Some(put)).await, 200);
        let del = json!({"anon_id": ANON});
        assert_eq!(status(&h, "POST", &p("/deletion"), t, Some(del)).await, 202);
        assert_eq!(status(&h, "GET", &p("/members"), t, None).await, 200);
    }
    // Owner (not admin) still cannot create projects or users.
    assert_eq!(
        status(
            &h,
            "POST",
            "/v1/admin/projects",
            &ot,
            Some(json!({"name": "x"}))
        )
        .await,
        403
    );
    let actors: Vec<String> = h.accounts.actions().into_iter().map(|a| a.1).collect();
    assert!(actors.contains(&"owner@example.com".to_string()));
    assert!(actors.contains(&"root@example.com".to_string()));
    assert!(actors.contains(&"admin-token".to_string()));
}

#[tokio::test]
async fn admin_user_creates_project_and_becomes_owner() {
    let h = harness();
    let (u, t) = h.user_with_session("root@example.com", true);
    let (st, resp) = send(
        &h.app,
        req(
            "POST",
            "/v1/admin/projects",
            Some(&t),
            Some(json!({"name": "Shop"})),
        ),
    )
    .await;
    assert_eq!(st, 201);
    let j = json_body(resp).await;
    assert_eq!(j["role"], "owner");
    let id: Uuid = j["id"].as_str().unwrap().parse().unwrap();
    assert_eq!(
        h.accounts.members.lock().unwrap().as_slice(),
        &[(id, u.id, Role::Owner)]
    );
}

// ------------------------------------------------------------------ users & members

#[tokio::test]
async fn create_user_validation_and_conflict() {
    let h = harness();
    let users = "/v1/admin/users";
    let ok = json!({"email": "New@Example.com", "password": "long-enough-1"});
    let (st, resp) = send(&h.app, req("POST", users, Some(ADMIN), Some(ok.clone()))).await;
    assert_eq!(st, 201);
    let j = json_body(resp).await;
    assert_eq!(j["email"], "new@example.com");
    assert_eq!(j["is_admin"], false);
    assert!(j["id"].is_string());
    assert!(j.get("password_hash").is_none());
    let stored = h.accounts.users.lock().unwrap()[0].1.clone();
    assert!(stored.starts_with("$argon2id$"));

    assert_eq!(status(&h, "POST", users, ADMIN, Some(ok)).await, 409);
    let short = json!({"email": "s@example.com", "password": "short"});
    assert_eq!(status(&h, "POST", users, ADMIN, Some(short)).await, 400);
    let bad = json!({"email": "not-an-email", "password": "long-enough-1"});
    assert_eq!(status(&h, "POST", users, ADMIN, Some(bad)).await, 400);
}

#[tokio::test]
async fn members_flow_and_last_owner_guard() {
    let h = harness();
    let (owner, ot) = h.user_with_session("owner@example.com", false);
    h.add_member(DEMO_PROJECT, &owner, Role::Owner);
    let (viewer, _) = h.user_with_session("viewer@example.com", false);

    let add = json!({"email": "viewer@example.com", "role": "viewer"});
    let (st, resp) = send(&h.app, req("POST", &p("/members"), Some(&ot), Some(add))).await;
    assert_eq!(st, 201);
    assert_eq!(
        json_body(resp).await,
        json!({"user_id": viewer.id, "email": "viewer@example.com", "role": "viewer"})
    );
    let missing = json!({"email": "ghost@example.com", "role": "viewer"});
    assert_eq!(
        status(&h, "POST", &p("/members"), &ot, Some(missing)).await,
        404
    );
    let bad_role = json!({"email": "viewer@example.com", "role": "admin"});
    assert_eq!(
        status(&h, "POST", &p("/members"), &ot, Some(bad_role)).await,
        400
    );

    let (st, resp) = send(&h.app, req("GET", &p("/members"), Some(&ot), None)).await;
    assert_eq!(st, 200);
    assert_eq!(json_body(resp).await.as_array().unwrap().len(), 2);

    // The only owner cannot be removed or demoted.
    let me = p(&format!("/members/{}", owner.id));
    assert_eq!(status(&h, "DELETE", &me, &ot, None).await, 409);
    let demote = json!({"email": "owner@example.com", "role": "viewer"});
    assert_eq!(
        status(&h, "POST", &p("/members"), &ot, Some(demote)).await,
        409
    );

    // Removing the viewer works; a second removal is 404.
    let v = p(&format!("/members/{}", viewer.id));
    assert_eq!(status(&h, "DELETE", &v, &ot, None).await, 204);
    assert_eq!(status(&h, "DELETE", &v, &ot, None).await, 404);
    assert_eq!(
        status(&h, "DELETE", &p("/members/not-a-uuid"), &ot, None).await,
        400
    );

    // With a second owner, the first may leave.
    let add2 = json!({"email": "viewer@example.com", "role": "owner"});
    assert_eq!(
        status(&h, "POST", &p("/members"), ADMIN, Some(add2)).await,
        201
    );
    assert_eq!(status(&h, "DELETE", &me, &ot, None).await, 204);
    let actions: Vec<String> = h.accounts.actions().into_iter().map(|a| a.2).collect();
    assert!(actions.contains(&"member.set".to_string()));
    assert!(actions.contains(&"member.remove".to_string()));
}

// ------------------------------------------------------------------ privacy

#[tokio::test]
async fn deletion_validates_and_is_audited() {
    let h = harness();
    let anon: Uuid = ANON.parse().unwrap();
    h.eraser
        .counts
        .lock()
        .unwrap()
        .push((DEMO_PROJECT, anon, 17));

    for bad in [json!({"anon_id": "nope"}), json!({}), json!({"anon_id": 5})] {
        assert_eq!(
            status(&h, "POST", &p("/deletion"), ADMIN, Some(bad)).await,
            400
        );
    }
    assert!(h.eraser.deletes.lock().unwrap().is_empty());

    let (st, resp) = send(
        &h.app,
        req(
            "POST",
            &p("/deletion"),
            Some(ADMIN),
            Some(json!({"anon_id": ANON})),
        ),
    )
    .await;
    assert_eq!(st, 202);
    assert_eq!(
        json_body(resp).await,
        json!({"status": "accepted", "anon_id": ANON, "events_matched": 17})
    );
    assert_eq!(
        h.eraser.deletes.lock().unwrap().as_slice(),
        &[("anon".to_string(), DEMO_PROJECT, ANON.to_string())]
    );

    let (st, resp) = send(&h.app, req("GET", &p("/audit?limit=10"), Some(ADMIN), None)).await;
    assert_eq!(st, 200);
    let log = json_body(resp).await;
    assert_eq!(log[0]["actor"], "admin-token");
    assert_eq!(log[0]["action"], "data.delete");
    assert_eq!(log[0]["details"]["anon_id"], ANON);
    assert_eq!(log[0]["details"]["events_matched"], 17);
    assert!(log[0]["at"].is_string());

    assert_eq!(
        status(&h, "GET", &p("/audit?limit=501"), ADMIN, None).await,
        400
    );
    assert_eq!(
        status(&h, "GET", &p("/audit?limit=0"), ADMIN, None).await,
        400
    );
}

#[tokio::test]
async fn settings_range_validation() {
    let h = harness();
    let (st, resp) = send(&h.app, req("GET", &p("/settings"), Some(ADMIN), None)).await;
    assert_eq!(st, 200);
    assert_eq!(
        json_body(resp).await,
        json!({"retention_days": null, "max_retention_days": 90, "geo_level": "region"})
    );
    for bad in [
        json!({"retention_days": 0}),
        json!({"retention_days": 91}),
        json!({"retention_days": "30"}),
        json!({"retention_days": 1.5}),
        json!({}),
    ] {
        assert_eq!(
            status(&h, "PUT", &p("/settings"), ADMIN, Some(bad)).await,
            400
        );
    }
    let (st, resp) = send(
        &h.app,
        req(
            "PUT",
            &p("/settings"),
            Some(ADMIN),
            Some(json!({"retention_days": 30})),
        ),
    )
    .await;
    assert_eq!(st, 200);
    assert_eq!(json_body(resp).await["retention_days"], 30);
    let (_, resp) = send(&h.app, req("GET", &p("/settings"), Some(ADMIN), None)).await;
    assert_eq!(json_body(resp).await["retention_days"], 30);
    let null = json!({"retention_days": null});
    assert_eq!(
        status(&h, "PUT", &p("/settings"), ADMIN, Some(null)).await,
        200
    );
    assert!(h.accounts.retention.lock().unwrap().is_empty());
    assert!(
        h.accounts
            .actions()
            .iter()
            .any(|a| a.2 == "settings.update" && a.0 == Some(DEMO_PROJECT))
    );
}

#[tokio::test]
async fn retention_pass_deletes_only_when_rows_match() {
    let h = harness();
    h.accounts
        .retention
        .lock()
        .unwrap()
        .extend([(DEMO_PROJECT, 30), (OTHER_PROJECT, 7)]);
    h.eraser.old.lock().unwrap().push((DEMO_PROJECT, 5));
    let started = pixelfree_server::privacy::run_retention(h.accounts.as_ref(), h.eraser.as_ref())
        .await
        .unwrap();
    assert_eq!(started, 1);
    assert_eq!(
        h.eraser.deletes.lock().unwrap().as_slice(),
        &[("older".to_string(), DEMO_PROJECT, "30".to_string())]
    );
    let audit = h.accounts.actions();
    assert_eq!(
        audit,
        vec![(
            Some(DEMO_PROJECT),
            "retention".to_string(),
            "retention.delete".to_string()
        )]
    );
}
