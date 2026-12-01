use std::sync::Arc;

use pixelfree_server::clickhouse::ClickHouse;
use pixelfree_server::config::Config;
use pixelfree_server::limits::{KeyCache, RateLimiter};
use pixelfree_server::postgres::Postgres;
use pixelfree_server::validation::BatchValidator;
use pixelfree_server::{AppState, router};
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let filter = EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| EnvFilter::new("info,tower_http=info"));
    if std::env::var("LOG_FORMAT").as_deref() == Ok("json") {
        tracing_subscriber::fmt()
            .json()
            .with_env_filter(filter)
            .init();
    } else {
        tracing_subscriber::fmt().with_env_filter(filter).init();
    }

    let cfg = match Config::from_env() {
        Ok(c) => c,
        Err(e) => {
            tracing::error!("configuration error: {e}");
            std::process::exit(2);
        }
    };

    let pg = Arc::new(Postgres::connect_lazy(&cfg.database_url)?);
    let ch = Arc::new(ClickHouse::new(
        &cfg.clickhouse_url,
        &cfg.clickhouse_user,
        &cfg.clickhouse_password,
        &cfg.clickhouse_db,
    )?);
    if let Err(e) = ch.ping().await {
        tracing::warn!("clickhouse not reachable yet: {e}");
    }

    let state = Arc::new(AppState {
        projects: pg,
        sink: ch.clone(),
        analytics: ch,
        key_cache: KeyCache::new(cfg.key_cache_ttl),
        rate_limiter: RateLimiter::new(cfg.rate_limit_per_sec, cfg.rate_limit_burst),
        validator: BatchValidator::new(),
        admin_token: cfg.admin_token.clone(),
        heatmap_min_sessions: cfg.heatmap_min_sessions,
    });

    let listener = tokio::net::TcpListener::bind(&cfg.bind_addr).await?;
    tracing::info!(addr = %cfg.bind_addr, "pixelfree-server listening");
    axum::serve(listener, router(state))
        .with_graceful_shutdown(shutdown())
        .await?;
    Ok(())
}

async fn shutdown() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let term = async {
        if let Ok(mut s) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            s.recv().await;
        }
    };
    #[cfg(not(unix))]
    let term = std::future::pending::<()>();
    tokio::select! { _ = ctrl_c => {}, _ = term => {} }
    tracing::info!("shutting down");
}
