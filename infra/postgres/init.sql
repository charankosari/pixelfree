-- app-analytics metadata (Postgres). Executed once on first container start.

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
