-- pixelfree metadata (Postgres). Executed once on first container start.

CREATE TABLE IF NOT EXISTS projects (
    id          UUID PRIMARY KEY,
    name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
    -- Public ingestion key embedded in apps: ^pk_[A-Za-z0-9_]{4,64}$
    public_key  TEXT NOT NULL UNIQUE CHECK (public_key ~ '^pk_[A-Za-z0-9_]{4,64}$'),
    enabled     BOOLEAN NOT NULL DEFAULT TRUE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Demo project for local development.
INSERT INTO projects (id, name, public_key)
VALUES ('00000000-0000-4000-8000-000000000001', 'Demo (local)', 'pk_demo_local')
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------
-- Same as migrations/002_users.sql (fresh installs get it here).
CREATE TABLE IF NOT EXISTS users (
    id             UUID PRIMARY KEY,
    -- Stored lower-cased by the server.
    email          TEXT NOT NULL UNIQUE CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 254),
    password_hash  TEXT NOT NULL,                 -- argon2id PHC string
    is_admin       BOOLEAN NOT NULL DEFAULT FALSE,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS memberships (
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id  UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    role        TEXT NOT NULL CHECK (role IN ('owner', 'viewer')),
    PRIMARY KEY (user_id, project_id)
);
CREATE INDEX IF NOT EXISTS memberships_project_idx ON memberships (project_id);

-- Only SHA-256(token) is stored, never the token itself.
CREATE TABLE IF NOT EXISTS auth_sessions (
    token_hash  BYTEA PRIMARY KEY,
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at  TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS auth_sessions_user_idx ON auth_sessions (user_id);
CREATE INDEX IF NOT EXISTS auth_sessions_expires_idx ON auth_sessions (expires_at);

-- NULL = ClickHouse table default TTL (90 days).
ALTER TABLE projects ADD COLUMN IF NOT EXISTS retention_days INT NULL
    CHECK (retention_days BETWEEN 1 AND 90);

CREATE TABLE IF NOT EXISTS audit_log (
    id          BIGSERIAL PRIMARY KEY,
    at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    actor       TEXT NOT NULL,       -- user email, 'admin-token', 'retention' or 'cli'
    project_id  UUID NULL,           -- no FK: entries outlive deleted projects
    action      TEXT NOT NULL,
    details     JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS audit_log_project_idx ON audit_log (project_id, at DESC);

-- ---------------------------------------------------------------------------
-- Same as migrations/003_geo.sql: coarse-location level per project.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS geo_level TEXT NOT NULL DEFAULT 'region'
    CHECK (geo_level IN ('off', 'country', 'region', 'city'));
