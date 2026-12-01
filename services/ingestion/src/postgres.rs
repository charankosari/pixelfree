//! Project metadata in Postgres (runtime queries only — no compile-time
//! `query!` macros, so the crate builds without a database).

use async_trait::async_trait;
use chrono::{DateTime, Utc};
use sqlx::Row;
use sqlx::postgres::{PgPool, PgPoolOptions, PgRow};
use uuid::Uuid;

use crate::geo::GeoLevel;
use crate::store::{
    AccountStore, AuditEntry, Member, MemberChange, Project, ProjectKeyInfo, ProjectStore, Role,
    StoreError, StoreResult, User,
};

#[derive(Clone)]
pub struct Postgres {
    pool: PgPool,
}

impl Postgres {
    /// Lazily connecting pool: the server starts even if Postgres is not yet
    /// reachable; requests fail with 503 until it is.
    pub fn connect_lazy(url: &str) -> anyhow::Result<Self> {
        let pool = PgPoolOptions::new()
            .max_connections(10)
            .acquire_timeout(std::time::Duration::from_secs(5))
            .connect_lazy(url)?;
        Ok(Self { pool })
    }
}

fn project(row: &PgRow) -> Result<Project, sqlx::Error> {
    Ok(Project {
        id: row.try_get::<Uuid, _>("id")?,
        name: row.try_get("name")?,
        public_key: row.try_get("public_key")?,
        created_at: row.try_get::<DateTime<Utc>, _>("created_at")?,
    })
}

#[async_trait]
impl ProjectStore for Postgres {
    async fn lookup_key(&self, public_key: &str) -> StoreResult<Option<ProjectKeyInfo>> {
        let row = sqlx::query("SELECT id, enabled, geo_level FROM projects WHERE public_key = $1")
            .bind(public_key)
            .fetch_optional(&self.pool)
            .await
            .map_err(StoreError::new)?;
        row.map(|r| -> Result<_, sqlx::Error> {
            Ok(ProjectKeyInfo {
                project_id: r.try_get("id")?,
                enabled: r.try_get("enabled")?,
                geo_level: geo_level(r.try_get::<&str, _>("geo_level")?)?,
            })
        })
        .transpose()
        .map_err(StoreError::new)
    }

    async fn list_projects(&self) -> StoreResult<Vec<Project>> {
        let rows = sqlx::query(
            "SELECT id, name, public_key, created_at FROM projects ORDER BY created_at, id",
        )
        .fetch_all(&self.pool)
        .await
        .map_err(StoreError::new)?;
        rows.iter()
            .map(project)
            .collect::<Result<_, _>>()
            .map_err(StoreError::new)
    }

    async fn get_project(&self, id: Uuid) -> StoreResult<Option<Project>> {
        let row =
            sqlx::query("SELECT id, name, public_key, created_at FROM projects WHERE id = $1")
                .bind(id)
                .fetch_optional(&self.pool)
                .await
                .map_err(StoreError::new)?;
        row.as_ref()
            .map(project)
            .transpose()
            .map_err(StoreError::new)
    }

    async fn create_project(&self, name: &str, public_key: &str) -> StoreResult<Project> {
        let row = sqlx::query(
            "INSERT INTO projects (id, name, public_key) VALUES ($1, $2, $3)
             RETURNING id, name, public_key, created_at",
        )
        .bind(Uuid::new_v4())
        .bind(name)
        .bind(public_key)
        .fetch_one(&self.pool)
        .await
        .map_err(StoreError::new)?;
        project(&row).map_err(StoreError::new)
    }
}

// ------------------------------------------------------------------ accounts

fn user(row: &PgRow) -> Result<User, sqlx::Error> {
    Ok(User {
        id: row.try_get("id")?,
        email: row.try_get("email")?,
        is_admin: row.try_get("is_admin")?,
    })
}

fn geo_level(s: &str) -> Result<GeoLevel, sqlx::Error> {
    GeoLevel::parse(s).ok_or_else(|| sqlx::Error::Decode(format!("unknown geo_level {s:?}").into()))
}

fn role(s: &str) -> Result<Role, sqlx::Error> {
    Role::parse(s).ok_or_else(|| sqlx::Error::Decode(format!("unknown role {s:?}").into()))
}

impl Postgres {
    /// The current role of `user` in `project` and the number of *other*
    /// owners, locking the project's membership rows so that concurrent
    /// changes cannot remove the last owner.
    async fn lock_owners(
        tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
        project: Uuid,
        user: Uuid,
    ) -> Result<(Option<Role>, usize), sqlx::Error> {
        let rows =
            sqlx::query("SELECT user_id, role FROM memberships WHERE project_id = $1 FOR UPDATE")
                .bind(project)
                .fetch_all(&mut **tx)
                .await?;
        let mut current = None;
        let mut others = 0;
        for r in &rows {
            let uid: Uuid = r.try_get("user_id")?;
            let rl = role(r.try_get::<&str, _>("role")?)?;
            if uid == user {
                current = Some(rl);
            } else if rl == Role::Owner {
                others += 1;
            }
        }
        Ok((current, others))
    }
}

#[async_trait]
impl AccountStore for Postgres {
    async fn create_user(
        &self,
        email: &str,
        password_hash: &str,
        is_admin: bool,
    ) -> StoreResult<Option<User>> {
        let row = sqlx::query(
            "INSERT INTO users (id, email, password_hash, is_admin) VALUES ($1, lower($2), $3, $4)
             ON CONFLICT (email) DO NOTHING
             RETURNING id, email, is_admin",
        )
        .bind(Uuid::new_v4())
        .bind(email)
        .bind(password_hash)
        .bind(is_admin)
        .fetch_optional(&self.pool)
        .await
        .map_err(StoreError::new)?;
        row.as_ref().map(user).transpose().map_err(StoreError::new)
    }

    async fn user_by_email(&self, email: &str) -> StoreResult<Option<(User, String)>> {
        let row = sqlx::query(
            "SELECT id, email, is_admin, password_hash FROM users WHERE email = lower($1)",
        )
        .bind(email)
        .fetch_optional(&self.pool)
        .await
        .map_err(StoreError::new)?;
        row.map(|r| -> Result<_, sqlx::Error> { Ok((user(&r)?, r.try_get("password_hash")?)) })
            .transpose()
            .map_err(StoreError::new)
    }

    async fn create_session(
        &self,
        token_hash: &[u8],
        user: Uuid,
        expires_at: DateTime<Utc>,
    ) -> StoreResult<()> {
        sqlx::query(
            "INSERT INTO auth_sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)",
        )
        .bind(token_hash)
        .bind(user)
        .bind(expires_at)
        .execute(&self.pool)
        .await
        .map_err(StoreError::new)?;
        Ok(())
    }

    async fn session_user(&self, token_hash: &[u8]) -> StoreResult<Option<User>> {
        let row = sqlx::query(
            "SELECT u.id, u.email, u.is_admin FROM auth_sessions s JOIN users u ON u.id = s.user_id
             WHERE s.token_hash = $1 AND s.expires_at > now()",
        )
        .bind(token_hash)
        .fetch_optional(&self.pool)
        .await
        .map_err(StoreError::new)?;
        row.as_ref().map(user).transpose().map_err(StoreError::new)
    }

    async fn delete_session(&self, token_hash: &[u8]) -> StoreResult<()> {
        sqlx::query("DELETE FROM auth_sessions WHERE token_hash = $1")
            .bind(token_hash)
            .execute(&self.pool)
            .await
            .map_err(StoreError::new)?;
        Ok(())
    }

    async fn delete_expired_sessions(&self) -> StoreResult<u64> {
        let r = sqlx::query("DELETE FROM auth_sessions WHERE expires_at <= now()")
            .execute(&self.pool)
            .await
            .map_err(StoreError::new)?;
        Ok(r.rows_affected())
    }

    async fn memberships(&self, user: Uuid) -> StoreResult<Vec<(Uuid, Role)>> {
        let rows = sqlx::query("SELECT project_id, role FROM memberships WHERE user_id = $1")
            .bind(user)
            .fetch_all(&self.pool)
            .await
            .map_err(StoreError::new)?;
        rows.iter()
            .map(|r| -> Result<_, sqlx::Error> {
                Ok((
                    r.try_get("project_id")?,
                    role(r.try_get::<&str, _>("role")?)?,
                ))
            })
            .collect::<Result<_, _>>()
            .map_err(StoreError::new)
    }

    async fn membership(&self, user: Uuid, project: Uuid) -> StoreResult<Option<Role>> {
        let row =
            sqlx::query("SELECT role FROM memberships WHERE user_id = $1 AND project_id = $2")
                .bind(user)
                .bind(project)
                .fetch_optional(&self.pool)
                .await
                .map_err(StoreError::new)?;
        row.map(|r| role(r.try_get::<&str, _>("role")?))
            .transpose()
            .map_err(StoreError::new)
    }

    async fn members(&self, project: Uuid) -> StoreResult<Vec<Member>> {
        let rows = sqlx::query(
            "SELECT m.user_id, u.email, m.role FROM memberships m JOIN users u ON u.id = m.user_id
             WHERE m.project_id = $1 ORDER BY u.email",
        )
        .bind(project)
        .fetch_all(&self.pool)
        .await
        .map_err(StoreError::new)?;
        rows.iter()
            .map(|r| -> Result<_, sqlx::Error> {
                Ok(Member {
                    user_id: r.try_get("user_id")?,
                    email: r.try_get("email")?,
                    role: role(r.try_get::<&str, _>("role")?)?,
                })
            })
            .collect::<Result<_, _>>()
            .map_err(StoreError::new)
    }

    async fn set_member(&self, project: Uuid, user: Uuid, new: Role) -> StoreResult<MemberChange> {
        let mut tx = self.pool.begin().await.map_err(StoreError::new)?;
        let (current, others) = Self::lock_owners(&mut tx, project, user)
            .await
            .map_err(StoreError::new)?;
        if current == Some(Role::Owner) && new != Role::Owner && others == 0 {
            return Ok(MemberChange::LastOwner);
        }
        sqlx::query(
            "INSERT INTO memberships (user_id, project_id, role) VALUES ($1, $2, $3)
             ON CONFLICT (user_id, project_id) DO UPDATE SET role = EXCLUDED.role",
        )
        .bind(user)
        .bind(project)
        .bind(new.as_str())
        .execute(&mut *tx)
        .await
        .map_err(StoreError::new)?;
        tx.commit().await.map_err(StoreError::new)?;
        Ok(MemberChange::Done)
    }

    async fn remove_member(&self, project: Uuid, user: Uuid) -> StoreResult<MemberChange> {
        let mut tx = self.pool.begin().await.map_err(StoreError::new)?;
        let (current, others) = Self::lock_owners(&mut tx, project, user)
            .await
            .map_err(StoreError::new)?;
        match current {
            None => return Ok(MemberChange::NotFound),
            Some(Role::Owner) if others == 0 => return Ok(MemberChange::LastOwner),
            Some(_) => {}
        }
        sqlx::query("DELETE FROM memberships WHERE user_id = $1 AND project_id = $2")
            .bind(user)
            .bind(project)
            .execute(&mut *tx)
            .await
            .map_err(StoreError::new)?;
        tx.commit().await.map_err(StoreError::new)?;
        Ok(MemberChange::Done)
    }

    async fn retention_days(&self, project: Uuid) -> StoreResult<Option<u32>> {
        let row = sqlx::query("SELECT retention_days FROM projects WHERE id = $1")
            .bind(project)
            .fetch_optional(&self.pool)
            .await
            .map_err(StoreError::new)?;
        let days: Option<i32> = match row {
            Some(r) => r.try_get("retention_days").map_err(StoreError::new)?,
            None => None,
        };
        Ok(days.and_then(|d| u32::try_from(d).ok()))
    }

    async fn set_retention_days(&self, project: Uuid, days: Option<u32>) -> StoreResult<()> {
        let days = days.map(|d| i32::try_from(d).unwrap_or(i32::MAX));
        sqlx::query("UPDATE projects SET retention_days = $2 WHERE id = $1")
            .bind(project)
            .bind(days)
            .execute(&self.pool)
            .await
            .map_err(StoreError::new)?;
        Ok(())
    }

    async fn retention_projects(&self) -> StoreResult<Vec<(Uuid, u32)>> {
        let rows = sqlx::query(
            "SELECT id, retention_days FROM projects WHERE retention_days IS NOT NULL ORDER BY id",
        )
        .fetch_all(&self.pool)
        .await
        .map_err(StoreError::new)?;
        rows.iter()
            .map(|r| -> Result<_, sqlx::Error> {
                let d: i32 = r.try_get("retention_days")?;
                Ok((r.try_get("id")?, u32::try_from(d).unwrap_or(0)))
            })
            .collect::<Result<_, _>>()
            .map_err(StoreError::new)
    }

    async fn geo_level(&self, project: Uuid) -> StoreResult<Option<GeoLevel>> {
        let row = sqlx::query("SELECT geo_level FROM projects WHERE id = $1")
            .bind(project)
            .fetch_optional(&self.pool)
            .await
            .map_err(StoreError::new)?;
        row.map(|r| geo_level(r.try_get::<&str, _>("geo_level")?))
            .transpose()
            .map_err(StoreError::new)
    }

    async fn set_geo_level(&self, project: Uuid, level: GeoLevel) -> StoreResult<()> {
        sqlx::query("UPDATE projects SET geo_level = $2 WHERE id = $1")
            .bind(project)
            .bind(level.as_str())
            .execute(&self.pool)
            .await
            .map_err(StoreError::new)?;
        Ok(())
    }

    async fn audit(
        &self,
        project: Option<Uuid>,
        actor: &str,
        action: &str,
        details: serde_json::Value,
    ) -> StoreResult<()> {
        sqlx::query(
            "INSERT INTO audit_log (actor, project_id, action, details)
             VALUES ($1, $2, $3, $4::jsonb)",
        )
        .bind(actor)
        .bind(project)
        .bind(action)
        .bind(details.to_string())
        .execute(&self.pool)
        .await
        .map_err(StoreError::new)?;
        Ok(())
    }

    async fn audit_log(&self, project: Uuid, limit: u32) -> StoreResult<Vec<AuditEntry>> {
        let rows = sqlx::query(
            "SELECT at, actor, action, details::text AS details FROM audit_log
             WHERE project_id = $1 ORDER BY at DESC, id DESC LIMIT $2",
        )
        .bind(project)
        .bind(i64::from(limit))
        .fetch_all(&self.pool)
        .await
        .map_err(StoreError::new)?;
        rows.iter()
            .map(|r| -> Result<_, sqlx::Error> {
                let details: Option<String> = r.try_get("details")?;
                Ok(AuditEntry {
                    at: r.try_get("at")?,
                    actor: r.try_get("actor")?,
                    action: r.try_get("action")?,
                    details: details
                        .and_then(|d| serde_json::from_str(&d).ok())
                        .unwrap_or(serde_json::Value::Null),
                })
            })
            .collect::<Result<_, _>>()
            .map_err(StoreError::new)
    }
}
