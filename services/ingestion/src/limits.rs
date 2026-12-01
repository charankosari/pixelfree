//! In-memory project-key cache and per-key token-bucket rate limiter.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::store::{ProjectKeyInfo, ProjectStore, StoreResult};

/// Upper bound on cached entries; the cache is simply cleared when exceeded
/// (protects against floods of random unknown keys).
const MAX_CACHE_ENTRIES: usize = 10_000;

/// Caches positive *and* negative key lookups for `ttl`.
pub struct KeyCache {
    ttl: Duration,
    entries: Mutex<HashMap<String, (Instant, Option<ProjectKeyInfo>)>>,
}

impl KeyCache {
    pub fn new(ttl: Duration) -> Self {
        Self {
            ttl,
            entries: Mutex::new(HashMap::new()),
        }
    }

    pub async fn lookup(
        &self,
        key: &str,
        store: &dyn ProjectStore,
    ) -> StoreResult<Option<ProjectKeyInfo>> {
        if let Some((at, info)) = self.entries.lock().unwrap().get(key)
            && at.elapsed() < self.ttl
        {
            return Ok(info.clone());
        }
        let info = store.lookup_key(key).await?;
        let mut entries = self.entries.lock().unwrap();
        if entries.len() >= MAX_CACHE_ENTRIES {
            entries.clear();
        }
        entries.insert(key.to_string(), (Instant::now(), info.clone()));
        Ok(info)
    }

    /// Drop cached entries of `project` (e.g. after its `geo_level` changed)
    /// so the next batch sees the new settings immediately.
    pub fn invalidate_project(&self, project: uuid::Uuid) {
        self.entries
            .lock()
            .unwrap()
            .retain(|_, (_, info)| info.as_ref().is_none_or(|i| i.project_id != project));
    }
}

/// Token bucket per project key: `burst` capacity, refilled at `per_sec`
/// tokens per second. Each batch request costs one token.
pub struct RateLimiter {
    per_sec: f64,
    burst: f64,
    buckets: Mutex<HashMap<String, (f64, Instant)>>,
}

impl RateLimiter {
    /// `per_sec <= 0` disables limiting.
    pub fn new(per_sec: f64, burst: f64) -> Self {
        Self {
            per_sec,
            burst: burst.max(1.0),
            buckets: Mutex::new(HashMap::new()),
        }
    }

    /// `Ok(())` if allowed, otherwise `Err(retry_after_secs)` (≥ 1).
    pub fn check(&self, key: &str) -> Result<(), u64> {
        self.check_at(key, Instant::now())
    }

    pub fn check_at(&self, key: &str, now: Instant) -> Result<(), u64> {
        if self.per_sec <= 0.0 {
            return Ok(());
        }
        let mut buckets = self.buckets.lock().unwrap();
        if buckets.len() >= MAX_CACHE_ENTRIES && !buckets.contains_key(key) {
            buckets.clear();
        }
        let (tokens, last) = buckets.entry(key.to_string()).or_insert((self.burst, now));
        let elapsed = now.saturating_duration_since(*last).as_secs_f64();
        *tokens = (*tokens + elapsed * self.per_sec).min(self.burst);
        *last = now;
        if *tokens >= 1.0 {
            *tokens -= 1.0;
            Ok(())
        } else {
            let wait = (1.0 - *tokens) / self.per_sec;
            Err(wait.ceil().max(1.0) as u64)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_bucket() {
        let rl = RateLimiter::new(1.0, 2.0);
        let t0 = Instant::now();
        assert!(rl.check_at("k", t0).is_ok());
        assert!(rl.check_at("k", t0).is_ok());
        assert_eq!(rl.check_at("k", t0), Err(1));
        // Other keys are independent.
        assert!(rl.check_at("other", t0).is_ok());
        // Refill after one second.
        assert!(rl.check_at("k", t0 + Duration::from_millis(1000)).is_ok());
        assert!(rl.check_at("k", t0 + Duration::from_millis(1000)).is_err());
    }

    #[test]
    fn disabled_limiter() {
        let rl = RateLimiter::new(0.0, 1.0);
        for _ in 0..100 {
            assert!(rl.check("k").is_ok());
        }
    }
}
