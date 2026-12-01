use std::time::Duration;

/// Runtime configuration, read from environment variables.
#[derive(Debug, Clone)]
pub struct Config {
    pub bind_addr: String,
    pub database_url: String,
    pub clickhouse_url: String,
    pub clickhouse_user: String,
    pub clickhouse_password: String,
    pub clickhouse_db: String,
    pub admin_token: String,
    pub rate_limit_per_sec: f64,
    pub rate_limit_burst: f64,
    pub key_cache_ttl: Duration,
}

impl Config {
    pub fn from_env() -> anyhow::Result<Self> {
        Self::from_lookup(|k| std::env::var(k).ok())
    }

    pub fn from_lookup(get: impl Fn(&str) -> Option<String>) -> anyhow::Result<Self> {
        let var = |k: &str, default: &str| {
            get(k)
                .filter(|v| !v.is_empty())
                .unwrap_or_else(|| default.to_string())
        };
        let num = |k: &str, default: f64| -> anyhow::Result<f64> {
            match get(k).filter(|v| !v.is_empty()) {
                None => Ok(default),
                Some(v) => v
                    .parse::<f64>()
                    .map_err(|_| anyhow::anyhow!("{k} must be a number, got {v:?}")),
            }
        };
        let admin_token = get("ADMIN_TOKEN")
            .map(|t| t.trim().to_string())
            .unwrap_or_default();
        if admin_token.is_empty() {
            anyhow::bail!(
                "ADMIN_TOKEN is required (refusing to start without admin authentication)"
            );
        }
        Ok(Self {
            bind_addr: var("BIND_ADDR", "0.0.0.0:8080"),
            database_url: var(
                "DATABASE_URL",
                "postgres://app_analytics:app_analytics@localhost:5432/app_analytics",
            ),
            clickhouse_url: var("CLICKHOUSE_URL", "http://localhost:8123"),
            clickhouse_user: var("CLICKHOUSE_USER", "default"),
            clickhouse_password: get("CLICKHOUSE_PASSWORD").unwrap_or_default(),
            clickhouse_db: var("CLICKHOUSE_DB", "app_analytics"),
            admin_token,
            rate_limit_per_sec: num("RATE_LIMIT_PER_SEC", 200.0)?,
            rate_limit_burst: num("RATE_LIMIT_BURST", 1000.0)?,
            key_cache_ttl: Duration::from_secs_f64(num("KEY_CACHE_TTL_SECS", 30.0)?.max(0.0)),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn admin_token_required() {
        assert!(Config::from_lookup(|_| None).is_err());
        assert!(Config::from_lookup(|k| (k == "ADMIN_TOKEN").then(|| "  ".to_string())).is_err());
        let c = Config::from_lookup(|k| (k == "ADMIN_TOKEN").then(|| "t".to_string())).unwrap();
        assert_eq!(c.bind_addr, "0.0.0.0:8080");
        assert_eq!(c.clickhouse_db, "app_analytics");
    }
}
