-- 002: dashboard accounts, project memberships, login sessions, per-project
-- retention and the audit log. Idempotent; safe to re-run.
--   docker compose -f infra/docker-compose.yml exec -T postgres \
--     psql -U pixelfree -d pixelfree < infra/postgres/migrations/002_users.sql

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
