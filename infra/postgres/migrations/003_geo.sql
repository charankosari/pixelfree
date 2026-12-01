-- 003: per-project coarse-location level (protocol README, "Server-side
-- enrichment: coarse location"). Idempotent; safe to re-run.
--   docker compose -f infra/docker-compose.yml exec -T postgres \
--     psql -U pixelfree -d pixelfree < infra/postgres/migrations/003_geo.sql
--   off     -> nothing stored
--   country -> geo_country (ISO 3166-1 alpha-2)
--   region  -> + geo_region (English subdivision name)   [default]
--   city    -> + geo_city (English city name)
ALTER TABLE projects ADD COLUMN IF NOT EXISTS geo_level TEXT NOT NULL DEFAULT 'region'
    CHECK (geo_level IN ('off', 'country', 'region', 'city'));
