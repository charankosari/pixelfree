#![allow(dead_code)]

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use axum::Router;
use axum::body::Body;
use axum::http::{Request, Response};
use chrono::{NaiveDate, Utc};
use http_body_util::BodyExt;
mod accounts;
pub use accounts::{FakeAccounts, FakeEraser};

use pixelfree_server::auth::{LoginLimiter, hash_password, new_token, session_expiry};
use pixelfree_server::geo::{GeoCount, GeoInfo, GeoLevel, GeoResolver};
use pixelfree_server::limits::{KeyCache, RateLimiter};
use pixelfree_server::model::EventRow;
use pixelfree_server::store::*;
use pixelfree_server::validation::BatchValidator;
use pixelfree_server::{AppState, router};
use serde_json::{Value, json};
use tower::ServiceExt;
use uuid::Uuid;

pub const ADMIN: &str = "test-admin-token";
pub const DEMO_PROJECT: Uuid = Uuid::from_u128(0x1);
pub const MIN_SESSIONS: u64 = 5;
pub const MIN_USERS: u64 = 5;

/// In-memory project store. `accept_any` makes every key valid (fixture tests).
#[derive(Default)]
pub struct FakeProjects {
    pub accept_any: bool,
    pub projects: Mutex<Vec<(Project, bool)>>,
    pub lookups: Mutex<u32>,
    /// `geo_level` returned for every key (default `region`).
    pub geo_level: Mutex<GeoLevel>,
}

impl FakeProjects {
    pub fn with_demo() -> Self {
        let p = FakeProjects::default();
        p.projects.lock().unwrap().push((
            Project {
                id: DEMO_PROJECT,
                name: "Demo".into(),
                public_key: "pk_demo_local".into(),
                created_at: Utc::now(),
            },
            true,
        ));
        p.projects.lock().unwrap().push((
            Project {
                id: Uuid::from_u128(2),
                name: "Off".into(),
                public_key: "pk_disabled".into(),
                created_at: Utc::now(),
            },
            false,
        ));
        p
    }
}

#[async_trait]
impl ProjectStore for FakeProjects {
    async fn lookup_key(&self, key: &str) -> StoreResult<Option<ProjectKeyInfo>> {
        *self.lookups.lock().unwrap() += 1;
        let geo_level = *self.geo_level.lock().unwrap();
        if self.accept_any {
            return Ok(Some(ProjectKeyInfo {
                project_id: DEMO_PROJECT,
                enabled: true,
                geo_level,
            }));
        }
        Ok(self
            .projects
            .lock()
            .unwrap()
            .iter()
            .find(|(p, _)| p.public_key == key)
            .map(|(p, en)| ProjectKeyInfo {
                project_id: p.id,
                enabled: *en,
                geo_level,
            }))
    }
    async fn list_projects(&self) -> StoreResult<Vec<Project>> {
        Ok(self
            .projects
            .lock()
            .unwrap()
            .iter()
            .map(|(p, _)| p.clone())
            .collect())
    }
    async fn get_project(&self, id: Uuid) -> StoreResult<Option<Project>> {
        Ok(self
            .projects
            .lock()
            .unwrap()
            .iter()
            .find(|(p, _)| p.id == id)
            .map(|(p, _)| p.clone()))
    }
    async fn create_project(&self, name: &str, key: &str) -> StoreResult<Project> {
        let p = Project {
            id: Uuid::new_v4(),
            name: name.into(),
            public_key: key.into(),
            created_at: Utc::now(),
        };
        self.projects.lock().unwrap().push((p.clone(), true));
        Ok(p)
    }
}

#[derive(Default)]
pub struct FakeSink {
    pub rows: Mutex<Vec<EventRow>>,
    pub inserts: Mutex<u32>,
    pub fail: AtomicBool,
}

#[async_trait]
impl EventSink for FakeSink {
    async fn insert_events(&self, rows: &[EventRow]) -> StoreResult<()> {
        if self.fail.load(Ordering::SeqCst) {
            return Err(StoreError("down".into()));
        }
        *self.inserts.lock().unwrap() += 1;
        self.rows.lock().unwrap().extend_from_slice(rows);
        Ok(())
    }
}

/// Records which project each analytics query was scoped to.
#[derive(Default)]
pub struct FakeAnalytics {
    pub calls: Mutex<Vec<(String, Uuid)>>,
    pub funnel_levels: Mutex<Vec<(u32, u64)>>,
    /// Returned by `heatmap` (cells/targets filled regardless of the threshold,
    /// so tests can check the handler suppresses them).
    pub heatmap: Mutex<HeatmapData>,
    /// Arguments of the last `heatmap` call: (screen_id, min_sessions).
    pub heatmap_args: Mutex<Option<(String, u64)>>,
    pub issues: Mutex<UxIssues>,
    pub performance: Mutex<PerformanceReport>,
    /// Returned by `geo`.
    pub geo: Mutex<GeoData>,
    /// Arguments of the last `geo` call: (level, country).
    pub geo_args: Mutex<Option<(GeoLevel, Option<String>)>>,
    /// `country` filter of every overview / sessions / funnel call, in order.
    pub countries: Mutex<Vec<(String, Option<String>)>>,
}

impl FakeAnalytics {
    fn country(&self, call: &str, c: Option<&str>) {
        self.countries
            .lock()
            .unwrap()
            .push((call.into(), c.map(str::to_string)));
    }
}

#[async_trait]
impl AnalyticsStore for FakeAnalytics {
    async fn overview(
        &self,
        p: Uuid,
        _from: NaiveDate,
        country: Option<&str>,
    ) -> StoreResult<(Vec<DayStats>, Totals)> {
        self.calls.lock().unwrap().push(("overview".into(), p));
        self.country("overview", country);
        let today = Utc::now().date_naive().format("%Y-%m-%d").to_string();
        Ok((
            vec![DayStats {
                day: today,
                sessions: 2,
                users: 1,
                events: 10,
            }],
            Totals {
                sessions: 2,
                users: 1,
                events: 10,
            },
        ))
    }
    async fn sessions(
        &self,
        p: Uuid,
        _l: u32,
        _b: i64,
        country: Option<&str>,
    ) -> StoreResult<Vec<SessionSummary>> {
        self.calls.lock().unwrap().push(("sessions".into(), p));
        self.country("sessions", country);
        Ok(vec![])
    }
    async fn session_events(&self, p: Uuid, _s: Uuid) -> StoreResult<Vec<SessionEvent>> {
        self.calls
            .lock()
            .unwrap()
            .push(("session_events".into(), p));
        Ok(vec![])
    }
    async fn screens(&self, p: Uuid, _from: NaiveDate) -> StoreResult<Vec<ScreenStats>> {
        self.calls.lock().unwrap().push(("screens".into(), p));
        Ok(vec![])
    }
    async fn funnel(
        &self,
        p: Uuid,
        _s: &[FunnelStep],
        _w: u64,
        _f: NaiveDate,
        country: Option<&str>,
    ) -> StoreResult<Vec<(u32, u64)>> {
        self.calls.lock().unwrap().push(("funnel".into(), p));
        self.country("funnel", country);
        Ok(self.funnel_levels.lock().unwrap().clone())
    }
    async fn heatmap(
        &self,
        p: Uuid,
        screen_id: &str,
        _f: NaiveDate,
        min_sessions: u64,
    ) -> StoreResult<HeatmapData> {
        self.calls.lock().unwrap().push(("heatmap".into(), p));
        *self.heatmap_args.lock().unwrap() = Some((screen_id.into(), min_sessions));
        Ok(self.heatmap.lock().unwrap().clone())
    }
    async fn issues(&self, p: Uuid, _f: NaiveDate) -> StoreResult<UxIssues> {
        self.calls.lock().unwrap().push(("issues".into(), p));
        Ok(self.issues.lock().unwrap().clone())
    }
    async fn performance(&self, p: Uuid, _f: NaiveDate) -> StoreResult<PerformanceReport> {
        self.calls.lock().unwrap().push(("performance".into(), p));
        Ok(self.performance.lock().unwrap().clone())
    }
    async fn geo(
        &self,
        p: Uuid,
        _f: NaiveDate,
        level: GeoLevel,
        country: Option<&str>,
    ) -> StoreResult<GeoData> {
        self.calls.lock().unwrap().push(("geo".into(), p));
        *self.geo_args.lock().unwrap() = Some((level, country.map(str::to_string)));
        Ok(self.geo.lock().unwrap().clone())
    }
}

/// Test resolver: 8.8.8.8 -> US, 49.36.x.x -> IN, 5.9.x.x -> DE, else nothing.
pub struct FakeGeo;

impl GeoResolver for FakeGeo {
    fn lookup(&self, ip: std::net::IpAddr) -> Option<GeoInfo> {
        let s = ip.to_string();
        let (country, region, city) = if s == "8.8.8.8" {
            ("US", "California", "Mountain View")
        } else if s.starts_with("49.36.") {
            ("IN", "Telangana", "Hyderabad")
        } else if s.starts_with("5.9.") {
            ("DE", "Saxony", "Falkenstein")
        } else {
            return None;
        };
        Some(GeoInfo {
            country: country.into(),
            region: region.into(),
            city: city.into(),
        })
    }
}

pub fn geo_count(country: &str, region: &str, city: &str, users: u64, sessions: u64) -> GeoCount {
    GeoCount {
        country: country.into(),
        region: region.into(),
        city: city.into(),
        users,
        sessions,
    }
}

pub struct Harness {
    pub app: Router,
    pub projects: Arc<FakeProjects>,
    pub sink: Arc<FakeSink>,
    pub analytics: Arc<FakeAnalytics>,
    pub accounts: Arc<FakeAccounts>,
    pub eraser: Arc<FakeEraser>,
}

impl Harness {
    /// Create a user with `password` (argon2id) directly in the fake store.
    pub fn add_user(&self, email: &str, password: &str, is_admin: bool) -> User {
        let u = User {
            id: Uuid::new_v4(),
            email: email.to_lowercase(),
            is_admin,
        };
        let h = hash_password(password).unwrap();
        self.accounts.users.lock().unwrap().push((u.clone(), h));
        u
    }
    /// A valid session token for `user` (bypasses login).
    pub fn session(&self, user: &User) -> String {
        let (token, hash) = new_token();
        self.accounts
            .sessions
            .lock()
            .unwrap()
            .push((hash, user.id, session_expiry(Utc::now())));
        token
    }
    pub fn add_member(&self, project: Uuid, user: &User, role: Role) {
        self.accounts
            .members
            .lock()
            .unwrap()
            .push((project, user.id, role));
    }
    /// User with a placeholder hash (cannot log in) plus a session token.
    pub fn user_with_session(&self, email: &str, is_admin: bool) -> (User, String) {
        let u = User {
            id: Uuid::new_v4(),
            email: email.into(),
            is_admin,
        };
        self.accounts
            .users
            .lock()
            .unwrap()
            .push((u.clone(), "x".into()));
        let t = self.session(&u);
        (u, t)
    }
}

pub fn harness_with(projects: FakeProjects, rate_per_sec: f64, burst: f64) -> Harness {
    harness_opts(projects, rate_per_sec, burst, true)
}

/// Like [`harness_with`], choosing `TRUST_PROXY`.
pub fn harness_opts(
    projects: FakeProjects,
    rate_per_sec: f64,
    burst: f64,
    trust_proxy: bool,
) -> Harness {
    let projects = Arc::new(projects);
    let sink = Arc::new(FakeSink::default());
    let analytics = Arc::new(FakeAnalytics::default());
    let accounts = Arc::new(FakeAccounts::default());
    let eraser = Arc::new(FakeEraser::default());
    let state = Arc::new(AppState {
        projects: projects.clone(),
        sink: sink.clone(),
        analytics: analytics.clone(),
        accounts: accounts.clone(),
        eraser: eraser.clone(),
        login_limiter: LoginLimiter::default(),
        key_cache: KeyCache::new(Duration::from_secs(30)),
        rate_limiter: RateLimiter::new(rate_per_sec, burst),
        validator: BatchValidator::new(),
        admin_token: ADMIN.into(),
        heatmap_min_sessions: MIN_SESSIONS,
        geo: Some(Arc::new(FakeGeo)),
        trust_proxy,
        geo_min_users: MIN_USERS,
    });
    Harness {
        app: router(state),
        projects,
        sink,
        analytics,
        accounts,
        eraser,
    }
}

pub fn harness() -> Harness {
    harness_with(FakeProjects::with_demo(), 0.0, 1.0)
}

pub fn event(seq: u64) -> Value {
    json!({
        "id": format!("0e0a0000-0000-4000-8000-{seq:012}"),
        "type": "screen_view",
        "screen_id": "home",
        "session_id": "5e1f0c2a-7d3b-4c8e-9a6f-1b2c3d4e5f60",
        "seq": seq,
        "ts": 1_764_590_400_000u64 + seq * 1000,
        "purpose": "analytics"
    })
}

pub fn batch(key: &str, events: Vec<Value>) -> Value {
    json!({
        "protocol_version": 1,
        "project_key": key,
        "batch_id": "0b8a4a6e-0000-4000-8000-000000000001",
        "sent_at": 1_764_590_460_000u64,
        "sdk": { "name": "pixelfree-react-native", "version": "0.1.0" },
        "app": { "version": "1.2.0", "build": "120" },
        "device": { "platform": "android", "os_version": "15", "ui_toolkit": "react_native", "form_factor": "phone" },
        "anon_id": "a3f1c2d4-0000-4000-8000-000000000001",
        "events": events
    })
}

pub fn gzip(data: &[u8]) -> Vec<u8> {
    use flate2::Compression;
    use flate2::write::GzEncoder;
    use std::io::Write;
    let mut e = GzEncoder::new(Vec::new(), Compression::default());
    e.write_all(data).unwrap();
    e.finish().unwrap()
}

pub fn post_batch(key: Option<&str>, body: Vec<u8>, gz: bool) -> Request<Body> {
    let mut b = Request::post("/v1/events/batch").header("content-type", "application/json");
    if let Some(k) = key {
        b = b.header("x-project-key", k);
    }
    if gz {
        b = b.header("content-encoding", "gzip");
    }
    b.body(Body::from(body)).unwrap()
}

pub async fn send(app: &Router, req: Request<Body>) -> (u16, Response<Body>) {
    let resp = app.clone().oneshot(req).await.unwrap();
    (resp.status().as_u16(), resp)
}

pub async fn json_body(resp: Response<Body>) -> Value {
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    serde_json::from_slice(&bytes).unwrap_or(Value::Null)
}
