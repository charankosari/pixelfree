//! Accounts, sessions and authorization.
//!
//! * `ADMIN_TOKEN` (bearer) = superuser, used by scripts and tests.
//! * Users log in with email + password (argon2id) and get an opaque session
//!   token (32 random bytes, base64url). Only its SHA-256 is stored; sessions
//!   expire after 7 days.
//! * Users with `is_admin` act as superuser; everybody else only sees projects
//!   they are a member of (`viewer` = read-only, `owner` = everything).

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use argon2::Argon2;
use argon2::password_hash::rand_core::{OsRng, RngCore};
use argon2::password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use axum::Json;
use axum::extract::{Request, State};
use axum::http::{StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::AppState;
use crate::error::ApiError;
use crate::store::{Project, Role, User};

pub const SESSION_TTL_DAYS: i64 = 7;
pub const MIN_PASSWORD_CHARS: usize = 10;
/// Upper bound so a huge password cannot be used to burn CPU in argon2.
pub const MAX_PASSWORD_BYTES: usize = 1024;
pub const LOGIN_MAX_FAILURES: usize = 10;
pub const LOGIN_WINDOW: Duration = Duration::from_secs(15 * 60);
const ADMIN_TOKEN_ACTOR: &str = "admin-token";

// ------------------------------------------------------------------ primitives

/// Lower-cased, trimmed email, or `None` if it does not look like one.
pub fn normalize_email(raw: &str) -> Option<String> {
    let e = raw.trim().to_lowercase();
    let (local, domain) = e.split_once('@')?;
    let ok = (3..=254).contains(&e.len())
        && !local.is_empty()
        && !domain.is_empty()
        && !domain.contains('@')
        && !e.chars().any(|c| c.is_whitespace() || c.is_control());
    ok.then_some(e)
}

/// Password policy: at least 10 characters, at most 1024 bytes.
pub fn check_password_policy(pw: &str) -> Result<(), String> {
    if pw.chars().count() < MIN_PASSWORD_CHARS {
        return Err(format!(
            "password must be at least {MIN_PASSWORD_CHARS} characters"
        ));
    }
    if pw.len() > MAX_PASSWORD_BYTES {
        return Err(format!(
            "password must be at most {MAX_PASSWORD_BYTES} bytes"
        ));
    }
    Ok(())
}

/// argon2id (default parameters) PHC string.
pub fn hash_password(pw: &str) -> anyhow::Result<String> {
    let salt = SaltString::generate(&mut OsRng);
    Argon2::default()
        .hash_password(pw.as_bytes(), &salt)
        .map(|h| h.to_string())
        .map_err(|e| anyhow::anyhow!("password hashing failed: {e}"))
}

pub fn verify_password(pw: &str, phc: &str) -> bool {
    PasswordHash::new(phc)
        .is_ok_and(|h| Argon2::default().verify_password(pw.as_bytes(), &h).is_ok())
}

/// Hash verified for unknown emails so that response time does not reveal
/// whether an account exists.
fn dummy_hash() -> &'static str {
    static DUMMY: OnceLock<String> = OnceLock::new();
    DUMMY.get_or_init(|| hash_password("pixelfree-dummy-password").unwrap_or_default())
}

/// New session token (base64url of 32 random bytes) and its SHA-256.
pub fn new_token() -> (String, Vec<u8>) {
    let mut bytes = [0u8; 32];
    OsRng.fill_bytes(&mut bytes);
    let token = URL_SAFE_NO_PAD.encode(bytes);
    let hash = hash_token(&token);
    (token, hash)
}

pub fn hash_token(token: &str) -> Vec<u8> {
    Sha256::digest(token.as_bytes()).to_vec()
}

pub fn session_expiry(now: DateTime<Utc>) -> DateTime<Utc> {
    now + chrono::Duration::days(SESSION_TTL_DAYS)
}

pub(crate) fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

// ------------------------------------------------------------------ login limiter

/// At most `LOGIN_MAX_FAILURES` failed logins per email per `LOGIN_WINDOW`
/// (in memory, per server process).
#[derive(Default)]
pub struct LoginLimiter {
    failures: Mutex<HashMap<String, Vec<Instant>>>,
}

impl LoginLimiter {
    /// `Some(retry_after_secs)` when the email is currently blocked.
    pub fn blocked(&self, email: &str) -> Option<u64> {
        let mut map = self.failures.lock().unwrap();
        let v = map.get_mut(email)?;
        v.retain(|t| t.elapsed() < LOGIN_WINDOW);
        if v.len() >= LOGIN_MAX_FAILURES {
            let oldest = v.iter().min().copied()?;
            let left = LOGIN_WINDOW.saturating_sub(oldest.elapsed());
            return Some(left.as_secs().max(1));
        }
        None
    }

    pub fn record_failure(&self, email: &str) {
        let mut map = self.failures.lock().unwrap();
        if map.len() >= 100_000 {
            map.retain(|_, v| v.iter().any(|t| t.elapsed() < LOGIN_WINDOW));
        }
        map.entry(email.to_string())
            .or_default()
            .push(Instant::now());
    }

    pub fn reset(&self, email: &str) {
        self.failures.lock().unwrap().remove(email);
    }
}

// ------------------------------------------------------------------ principal

/// Who is calling. Inserted into request extensions by [`authenticate`].
#[derive(Debug, Clone)]
pub enum Principal {
    AdminToken,
    /// A logged-in user and the SHA-256 of their session token.
    User {
        user: User,
        token_hash: Vec<u8>,
    },
}

impl Principal {
    pub fn is_superuser(&self) -> bool {
        match self {
            Principal::AdminToken => true,
            Principal::User { user, .. } => user.is_admin,
        }
    }
    /// Audit-log actor: the user's email or `admin-token`.
    pub fn actor(&self) -> String {
        match self {
            Principal::AdminToken => ADMIN_TOKEN_ACTOR.to_string(),
            Principal::User { user, .. } => user.email.clone(),
        }
    }
    pub fn user(&self) -> Option<&User> {
        match self {
            Principal::AdminToken => None,
            Principal::User { user, .. } => Some(user),
        }
    }
}

/// What an endpoint needs on a project.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Need {
    Read,
    Owner,
}

/// Middleware: resolves the bearer token to a [`Principal`] (401 otherwise).
pub async fn authenticate(
    State(st): State<Arc<AppState>>,
    mut req: Request,
    next: Next,
) -> Response {
    // CORS preflights carry no credentials; the CORS layer answers them.
    if req.method() == axum::http::Method::OPTIONS {
        return next.run(req).await;
    }
    let token = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty());
    let Some(token) = token else {
        return ApiError::unauthorized("missing bearer token").into_response();
    };
    let principal = if constant_time_eq(token.as_bytes(), st.admin_token.as_bytes()) {
        Principal::AdminToken
    } else {
        let token_hash = hash_token(&token);
        match st.accounts.session_user(&token_hash).await {
            Ok(Some(user)) => Principal::User { user, token_hash },
            Ok(None) => {
                return ApiError::unauthorized("invalid or expired token").into_response();
            }
            Err(e) => return ApiError::from(e).into_response(),
        }
    };
    req.extensions_mut().insert(principal);
    next.run(req).await
}

/// Parse a project id from the path and check the principal may access it
/// with `need`. Non-members get 404 (existence is not revealed), members
/// without the required role 403.
pub async fn authorize(
    st: &AppState,
    p: &Principal,
    raw: &str,
    need: Need,
) -> Result<Uuid, ApiError> {
    let id =
        Uuid::parse_str(raw).map_err(|_| ApiError::bad_request("project id must be a UUID"))?;
    let role = match p {
        _ if p.is_superuser() => match st.projects.get_project(id).await? {
            Some(_) => Role::Owner,
            None => return Err(ApiError::not_found("project not found")),
        },
        Principal::User { user, .. } => st
            .accounts
            .membership(user.id, id)
            .await?
            .ok_or_else(|| ApiError::not_found("project not found"))?,
        Principal::AdminToken => unreachable!("admin token is a superuser"),
    };
    if need == Need::Owner && role != Role::Owner {
        return Err(ApiError::forbidden("owner role required"));
    }
    Ok(id)
}

pub fn require_superuser(p: &Principal) -> Result<(), ApiError> {
    if p.is_superuser() {
        Ok(())
    } else {
        Err(ApiError::forbidden("administrator required"))
    }
}

/// Projects visible to the principal with its role (superusers: all, as owner).
pub async fn accessible_projects(
    st: &AppState,
    p: &Principal,
) -> Result<Vec<(Project, Role)>, ApiError> {
    let all = st.projects.list_projects().await?;
    match p {
        _ if p.is_superuser() => Ok(all.into_iter().map(|pr| (pr, Role::Owner)).collect()),
        Principal::User { user, .. } => {
            let mine: HashMap<Uuid, Role> = st
                .accounts
                .memberships(user.id)
                .await?
                .into_iter()
                .collect();
            Ok(all
                .into_iter()
                .filter_map(|pr| mine.get(&pr.id).map(|r| (pr, *r)))
                .collect())
        }
        Principal::AdminToken => unreachable!("admin token is a superuser"),
    }
}

pub fn project_json(p: &Project, role: Role) -> Value {
    json!({
        "id": p.id,
        "name": p.name,
        "public_key": p.public_key,
        "created_at": p.created_at,
        "role": role,
    })
}

// ------------------------------------------------------------------ handlers

#[derive(Deserialize)]
pub struct LoginRequest {
    email: String,
    password: String,
}

/// `POST /v1/auth/login`
pub async fn login(
    State(st): State<Arc<AppState>>,
    body: Result<Json<LoginRequest>, axum::extract::rejection::JsonRejection>,
) -> Result<Response, ApiError> {
    let Json(body) = body.map_err(|e| ApiError::bad_request(e.body_text()))?;
    let invalid = || ApiError::unauthorized("invalid credentials");
    // Unparseable emails are keyed by their raw lower-cased form.
    let email = normalize_email(&body.email).unwrap_or_else(|| body.email.trim().to_lowercase());
    if let Some(secs) = st.login_limiter.blocked(&email) {
        let mut e = ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "too many failed login attempts, try again later",
        );
        e.retry_after = Some(secs);
        return Err(e);
    }
    let password = body.password;
    let found = if password.len() > MAX_PASSWORD_BYTES {
        None
    } else {
        st.accounts.user_by_email(&email).await?
    };
    let user = tokio::task::spawn_blocking(move || match found {
        Some((user, phc)) => verify_password(&password, &phc).then_some(user),
        None => {
            // Equalize timing with the known-email path.
            let _ = verify_password(&password, dummy_hash());
            None
        }
    })
    .await
    .map_err(|_| ApiError::unavailable("login temporarily unavailable"))?;
    let Some(user) = user else {
        st.login_limiter.record_failure(&email);
        tracing::info!("login failed");
        return Err(invalid());
    };
    st.login_limiter.reset(&email);
    let (token, token_hash) = new_token();
    let expires_at = session_expiry(Utc::now());
    st.accounts
        .create_session(&token_hash, user.id, expires_at)
        .await?;
    tracing::info!(user_id = %user.id, "login");
    Ok(Json(json!({ "token": token, "expires_at": expires_at, "user": user })).into_response())
}

/// `POST /v1/auth/logout`: deletes the caller's session (no-op for `ADMIN_TOKEN`).
pub async fn logout(
    State(st): State<Arc<AppState>>,
    axum::Extension(p): axum::Extension<Principal>,
) -> Result<Response, ApiError> {
    if let Principal::User { token_hash, .. } = &p {
        st.accounts.delete_session(token_hash).await?;
    }
    Ok(StatusCode::NO_CONTENT.into_response())
}

/// `GET /v1/auth/me`
pub async fn me(
    State(st): State<Arc<AppState>>,
    axum::Extension(p): axum::Extension<Principal>,
) -> Result<Response, ApiError> {
    let user = match &p {
        Principal::AdminToken => {
            json!({ "id": null, "email": ADMIN_TOKEN_ACTOR, "is_admin": true })
        }
        Principal::User { user, .. } => json!(user),
    };
    let projects: Vec<Value> = accessible_projects(&st, &p)
        .await?
        .iter()
        .map(|(pr, r)| project_json(pr, *r))
        .collect();
    Ok(Json(json!({ "user": user, "projects": projects })).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_are_random_and_hashed() {
        let (t1, h1) = new_token();
        let (t2, h2) = new_token();
        assert_ne!(t1, t2);
        assert_eq!(t1.len(), 43, "32 bytes base64url without padding");
        assert!(
            t1.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        );
        assert_eq!(h1.len(), 32);
        assert_eq!(h1, hash_token(&t1));
        assert_ne!(h1, h2);
        assert_ne!(h1, t1.as_bytes());
    }

    #[test]
    fn session_expires_after_seven_days() {
        let now = Utc::now();
        assert_eq!((session_expiry(now) - now).num_days(), 7);
    }

    #[test]
    fn password_policy() {
        assert!(check_password_policy("short").is_err());
        assert!(check_password_policy("123456789").is_err());
        assert!(check_password_policy("1234567890").is_ok());
        assert!(
            check_password_policy("ääääääääää").is_ok(),
            "counts characters"
        );
        assert!(check_password_policy(&"x".repeat(1025)).is_err());
    }

    #[test]
    fn password_hash_roundtrip() {
        let h = hash_password("correct horse battery").unwrap();
        assert!(h.starts_with("$argon2id$"));
        assert!(verify_password("correct horse battery", &h));
        assert!(!verify_password("wrong horse battery", &h));
        assert!(!verify_password("x", "not a phc string"));
    }

    #[test]
    fn emails() {
        assert_eq!(
            normalize_email(" Ann@Example.COM ").as_deref(),
            Some("ann@example.com")
        );
        assert!(normalize_email("no-at-sign").is_none());
        assert!(normalize_email("@x.y").is_none());
        assert!(normalize_email("a@").is_none());
        assert!(normalize_email("a b@x.y").is_none());
        assert!(normalize_email("a@b@c").is_none());
    }

    #[test]
    fn limiter_blocks_after_ten_failures() {
        let l = LoginLimiter::default();
        for _ in 0..LOGIN_MAX_FAILURES - 1 {
            l.record_failure("a@x.y");
        }
        assert!(l.blocked("a@x.y").is_none());
        l.record_failure("a@x.y");
        assert!(l.blocked("a@x.y").is_some_and(|s| s > 0 && s <= 900));
        assert!(l.blocked("b@x.y").is_none());
        l.reset("a@x.y");
        assert!(l.blocked("a@x.y").is_none());
    }
}
