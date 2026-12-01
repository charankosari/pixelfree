//! pixelfree server: event ingestion + admin query API.

pub mod admin;
pub mod clickhouse;
pub mod config;
pub mod error;
pub mod ingest;
pub mod limits;
pub mod model;
pub mod postgres;
pub mod store;
pub mod validation;

use std::sync::Arc;

use axum::Router;
use axum::extract::DefaultBodyLimit;
use axum::http::{Method, header};
use axum::routing::{get, post};
use tower_http::cors::{Any, CorsLayer};
use tower_http::trace::TraceLayer;

use crate::limits::{KeyCache, RateLimiter};
use crate::store::{AnalyticsStore, EventSink, ProjectStore};
use crate::validation::BatchValidator;

pub struct AppState {
    pub projects: Arc<dyn ProjectStore>,
    pub sink: Arc<dyn EventSink>,
    pub analytics: Arc<dyn AnalyticsStore>,
    pub key_cache: KeyCache,
    pub rate_limiter: RateLimiter,
    pub validator: BatchValidator,
    pub admin_token: String,
    /// Privacy threshold for `/heatmap` (distinct sessions).
    pub heatmap_min_sessions: u64,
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
        .route_layer(axum::middleware::from_fn_with_state(
            state.clone(),
            admin::require_admin,
        ))
        // Dashboard runs on another origin; auth is a bearer token, not cookies.
        // Browsers never let a `*` allow-headers wildcard cover `Authorization`,
        // so the header must be listed explicitly.
        .layer(
            CorsLayer::new()
                .allow_origin(Any)
                .allow_methods([Method::GET, Method::POST, Method::OPTIONS])
                .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE]),
        );

    Router::new()
        .route("/healthz", get(|| async { "ok" }))
        // Ingestion enforces its own limits (1 MiB decompressed) while streaming.
        .route(
            "/v1/events/batch",
            post(ingest::post_batch).layer(DefaultBodyLimit::disable()),
        )
        .nest("/v1/admin", admin)
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}
