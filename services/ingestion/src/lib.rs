//! pixelfree server: event ingestion + admin query API.

pub mod accounts;
pub mod admin;
pub mod auth;
pub mod clickhouse;
pub mod config;
pub mod error;
pub mod geo;
pub mod ingest;
pub mod limits;
pub mod model;
pub mod postgres;
pub mod privacy;
pub mod store;
pub mod validation;

use std::sync::Arc;

use axum::Router;
use axum::extract::DefaultBodyLimit;
use axum::http::{Method, header};
use axum::routing::{delete, get, post};
use tower_http::cors::{Any, CorsLayer};
use tower_http::trace::TraceLayer;

use crate::auth::LoginLimiter;
use crate::geo::GeoResolver;
use crate::limits::{KeyCache, RateLimiter};
use crate::store::{AccountStore, AnalyticsStore, EventEraser, EventSink, ProjectStore};
use crate::validation::BatchValidator;

pub struct AppState {
    pub projects: Arc<dyn ProjectStore>,
    pub sink: Arc<dyn EventSink>,
    pub analytics: Arc<dyn AnalyticsStore>,
    /// Users, sessions, memberships, settings, audit log.
    pub accounts: Arc<dyn AccountStore>,
    /// ClickHouse deletions (GDPR/DPDP requests, retention).
    pub eraser: Arc<dyn EventEraser>,
    pub login_limiter: LoginLimiter,
    pub key_cache: KeyCache,
    pub rate_limiter: RateLimiter,
    pub validator: BatchValidator,
    pub admin_token: String,
    /// Privacy threshold for `/heatmap` (distinct sessions).
    pub heatmap_min_sessions: u64,
    /// IP → coarse location; `None` = disabled (no `GEOIP_DB_PATH` / unreadable).
    pub geo: Option<Arc<dyn GeoResolver>>,
    /// Take the client IP from the first `X-Forwarded-For` entry.
    pub trust_proxy: bool,
    /// k-anonymity threshold for `/geo` (distinct users).
    pub geo_min_users: u64,
}

pub fn router(state: Arc<AppState>) -> Router {
    let admin = Router::new()
        .route(
            "/projects",
            get(admin::list_projects).post(admin::create_project),
        )
        .route("/projects/{id}/overview", get(admin::overview))
        .route("/projects/{id}/sessions", get(admin::sessions))
        .route(
            "/projects/{id}/sessions/{session_id}/events",
            get(admin::session_events),
        )
        .route("/projects/{id}/screens", get(admin::screens))
        .route("/projects/{id}/funnel", post(admin::funnel))
        .route("/projects/{id}/heatmap", get(admin::heatmap))
        .route("/projects/{id}/issues", get(admin::issues))
        .route("/projects/{id}/performance", get(admin::performance))
        .route("/projects/{id}/geo", get(admin::geo))
        .route("/users", post(accounts::create_user))
        .route(
            "/projects/{id}/members",
            get(accounts::list_members).post(accounts::add_member),
        )
        .route(
            "/projects/{id}/members/{user_id}",
            delete(accounts::remove_member),
        )
        .route("/projects/{id}/deletion", post(privacy::delete_user_data))
        .route(
            "/projects/{id}/settings",
            get(privacy::get_settings).put(privacy::put_settings),
        )
        .route("/projects/{id}/audit", get(privacy::audit_log))
        .route_layer(axum::middleware::from_fn_with_state(
            state.clone(),
            auth::authenticate,
        ))
        .layer(cors());

    let auth_routes = Router::new()
        .route("/me", get(auth::me))
        .route("/logout", post(auth::logout))
        .route_layer(axum::middleware::from_fn_with_state(
            state.clone(),
            auth::authenticate,
        ))
        .route("/login", post(auth::login))
        .layer(cors());

    Router::new()
        .route("/healthz", get(|| async { "ok" }))
        // Ingestion enforces its own limits (1 MiB decompressed) while streaming.
        .route(
            "/v1/events/batch",
            post(ingest::post_batch).layer(DefaultBodyLimit::disable()),
        )
        .nest("/v1/admin", admin)
        .nest("/v1/auth", auth_routes)
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

/// Dashboard runs on another origin; auth is a bearer token, not cookies.
/// Browsers never let a `*` allow-headers wildcard cover `Authorization`,
/// so the header must be listed explicitly.
fn cors() -> CorsLayer {
    CorsLayer::new()
        .allow_origin(Any)
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::DELETE,
            Method::OPTIONS,
        ])
        .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE])
}
