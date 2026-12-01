use std::net::SocketAddr;
use std::sync::Arc;

use pixelfree_server::auth::{LoginLimiter, check_password_policy, hash_password, normalize_email};
use pixelfree_server::clickhouse::ClickHouse;
use pixelfree_server::config::Config;
use pixelfree_server::limits::{KeyCache, RateLimiter};
use pixelfree_server::postgres::Postgres;
use pixelfree_server::store::AccountStore;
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

    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().map(String::as_str) == Some("create-user") {
        std::process::exit(create_user_cli(&args[1..]).await);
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
        projects: pg.clone(),
        sink: ch.clone(),
        analytics: ch.clone(),
        accounts: pg,
        eraser: ch,
        login_limiter: LoginLimiter::default(),
        key_cache: KeyCache::new(cfg.key_cache_ttl),
        rate_limiter: RateLimiter::new(cfg.rate_limit_per_sec, cfg.rate_limit_burst),
        validator: BatchValidator::new(),
        admin_token: cfg.admin_token.clone(),
        heatmap_min_sessions: cfg.heatmap_min_sessions,
        geo: pixelfree_server::geo::load(cfg.geoip_db_path.as_deref()),
        trust_proxy: cfg.trust_proxy,
        geo_min_users: cfg.geo_min_users,
    });

    pixelfree_server::privacy::spawn_retention(state.accounts.clone(), state.eraser.clone());

    let listener = tokio::net::TcpListener::bind(&cfg.bind_addr).await?;
    tracing::info!(addr = %cfg.bind_addr, "pixelfree-server listening");
    // ConnectInfo provides the TCP peer address for coarse location; it is
    // only ever resolved to a country/region/city and then dropped.
    axum::serve(
        listener,
        router(state).into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown())
    .await?;
    Ok(())
}

/// `pixelfree-server create-user --email E --password P [--admin]`: creates a
/// user directly in Postgres (`DATABASE_URL`), prints its id. Exit code 0 on
/// success, 1 on failure (e.g. duplicate email), 2 on usage errors.
async fn create_user_cli(args: &[String]) -> i32 {
    const USAGE: &str =
        "usage: pixelfree-server create-user --email <email> --password <password> [--admin]";
    let (mut email, mut password, mut admin) = (None, None, false);
    let mut it = args.iter();
    while let Some(a) = it.next() {
        match a.as_str() {
            "--email" => email = it.next().cloned(),
            "--password" => password = it.next().cloned(),
            "--admin" => admin = true,
            _ => {
                eprintln!(
                    "unknown argument {a:?}
{USAGE}"
                );
                return 2;
            }
        }
    }
    let (Some(email), Some(password)) = (email, password) else {
        eprintln!("{USAGE}");
        return 2;
    };
    let Some(email) = normalize_email(&email) else {
        eprintln!("invalid email");
        return 2;
    };
    if let Err(e) = check_password_policy(&password) {
        eprintln!("{e}");
        return 2;
    }
    let url = std::env::var("DATABASE_URL")
        .ok()
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| "postgres://pixelfree:pixelfree@localhost:5432/pixelfree".into());
    let result = async {
        let pg = Postgres::connect_lazy(&url)?;
        let phc = hash_password(&password)?;
        let user = pg.create_user(&email, &phc, admin).await?;
        if let Some(u) = &user {
            pg.audit(
                None,
                "cli",
                "user.create",
                serde_json::json!({ "user_id": u.id, "email": u.email, "is_admin": u.is_admin }),
            )
            .await?;
        }
        anyhow::Ok(user)
    }
    .await;
    match result {
        Ok(Some(u)) => {
            println!("{}", u.id);
            0
        }
        Ok(None) => {
            eprintln!("a user with this email already exists");
            1
        }
        Err(e) => {
            eprintln!("create-user failed: {e}");
            1
        }
    }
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
