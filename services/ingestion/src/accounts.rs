//! User and project-membership management under `/v1/admin`.

use std::sync::Arc;

use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::{Extension, Json};
use serde::Deserialize;
use serde_json::json;
use uuid::Uuid;

use crate::AppState;
use crate::auth::{
    Need, Principal, authorize, check_password_policy, hash_password, normalize_email,
    require_superuser,
};
use crate::error::ApiError;
use crate::store::{MemberChange, Role};

#[derive(Deserialize)]
pub struct CreateUser {
    email: String,
    password: String,
    #[serde(default)]
    is_admin: bool,
}

/// `POST /users` (superuser): 201 `{id,email,is_admin}`, 409 on duplicate email.
pub async fn create_user(
    State(st): State<Arc<AppState>>,
    Extension(p): Extension<Principal>,
    body: Result<Json<CreateUser>, JsonRejection>,
) -> Result<Response, ApiError> {
    require_superuser(&p)?;
    let Json(body) = body.map_err(|e| ApiError::bad_request(e.body_text()))?;
    let email =
        normalize_email(&body.email).ok_or_else(|| ApiError::bad_request("email is not valid"))?;
    check_password_policy(&body.password).map_err(ApiError::bad_request)?;
    let password = body.password;
    let phc = tokio::task::spawn_blocking(move || hash_password(&password))
        .await
        .map_err(|_| ApiError::unavailable("hashing failed"))?
        .map_err(|_| ApiError::unavailable("hashing failed"))?;
    let user = st
        .accounts
        .create_user(&email, &phc, body.is_admin)
        .await?
        .ok_or_else(|| ApiError::conflict("a user with this email already exists"))?;
    st.accounts
        .audit(
            None,
            &p.actor(),
            "user.create",
            json!({ "user_id": user.id, "email": user.email, "is_admin": user.is_admin }),
        )
        .await?;
    tracing::info!(user_id = %user.id, "user created");
    Ok((StatusCode::CREATED, Json(user)).into_response())
}

/// `GET /projects/{id}/members` (owner).
pub async fn list_members(
    State(st): State<Arc<AppState>>,
    Extension(p): Extension<Principal>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let id = authorize(&st, &p, &id, Need::Owner).await?;
    Ok(Json(st.accounts.members(id).await?).into_response())
}

#[derive(Deserialize)]
pub struct AddMember {
    email: String,
    role: String,
}

/// `POST /projects/{id}/members {email, role}` (owner): adds the user or
/// changes their role. 404 if no such user, 409 when it would demote the last owner.
pub async fn add_member(
    State(st): State<Arc<AppState>>,
    Extension(p): Extension<Principal>,
    Path(id): Path<String>,
    body: Result<Json<AddMember>, JsonRejection>,
) -> Result<Response, ApiError> {
    let id = authorize(&st, &p, &id, Need::Owner).await?;
    let Json(body) = body.map_err(|e| ApiError::bad_request(e.body_text()))?;
    let role = Role::parse(&body.role)
        .ok_or_else(|| ApiError::bad_request("role must be \"owner\" or \"viewer\""))?;
    let email =
        normalize_email(&body.email).ok_or_else(|| ApiError::bad_request("email is not valid"))?;
    let (user, _) = st
        .accounts
        .user_by_email(&email)
        .await?
        .ok_or_else(|| ApiError::not_found("no user with this email"))?;
    match st.accounts.set_member(id, user.id, role).await? {
        MemberChange::LastOwner => {
            return Err(ApiError::conflict("a project must keep at least one owner"));
        }
        MemberChange::Done | MemberChange::NotFound => {}
    }
    st.accounts
        .audit(
            Some(id),
            &p.actor(),
            "member.set",
            json!({ "user_id": user.id, "email": user.email, "role": role }),
        )
        .await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({ "user_id": user.id, "email": user.email, "role": role })),
    )
        .into_response())
}

/// `DELETE /projects/{id}/members/{user_id}` (owner): 204, 404 if not a
/// member, 409 for the last owner.
pub async fn remove_member(
    State(st): State<Arc<AppState>>,
    Extension(p): Extension<Principal>,
    Path((id, user_id)): Path<(String, String)>,
) -> Result<Response, ApiError> {
    let id = authorize(&st, &p, &id, Need::Owner).await?;
    let user_id =
        Uuid::parse_str(&user_id).map_err(|_| ApiError::bad_request("user id must be a UUID"))?;
    match st.accounts.remove_member(id, user_id).await? {
        MemberChange::NotFound => Err(ApiError::not_found("member not found")),
        MemberChange::LastOwner => Err(ApiError::conflict(
            "cannot remove the last owner of a project",
        )),
        MemberChange::Done => {
            st.accounts
                .audit(
                    Some(id),
                    &p.actor(),
                    "member.remove",
                    json!({ "user_id": user_id }),
                )
                .await?;
            Ok(StatusCode::NO_CONTENT.into_response())
        }
    }
}
