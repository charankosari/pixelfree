//! Project metadata in Postgres (runtime queries only — no compile-time
//! `query!` macros, so the crate builds without a database).

use async_trait::async_trait;
use chrono::{DateTime, Utc};
use sqlx::Row;
use sqlx::postgres::{PgPool, PgPoolOptions, PgRow};
use uuid::Uuid;

use crate::store::{Project, ProjectKeyInfo, ProjectStore, StoreError, StoreResult};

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
        let row = sqlx::query("SELECT id, enabled FROM projects WHERE public_key = $1")
            .bind(public_key)
            .fetch_optional(&self.pool)
            .await
            .map_err(StoreError::new)?;
        row.map(|r| -> Result<_, sqlx::Error> {
            Ok(ProjectKeyInfo {
                project_id: r.try_get("id")?,
                enabled: r.try_get("enabled")?,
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
