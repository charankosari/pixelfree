-- Server-side coarse location (protocol README, "Server-side enrichment: coarse location").
-- Derived from the client IP once per batch; the IP itself is never stored.
-- '' = unknown / not collected (project geo_level, private IP, no GeoIP database).
-- init.sql already has these for fresh installs; run once on older databases:
--   docker compose -f infra/docker-compose.yml exec -T clickhouse \
--     clickhouse-client -u pixelfree --password pixelfree --multiquery < infra/clickhouse/migrations/004_geo.sql
ALTER TABLE pixelfree.events
    ADD COLUMN IF NOT EXISTS geo_country LowCardinality(String) DEFAULT '' AFTER handled,
    ADD COLUMN IF NOT EXISTS geo_region  LowCardinality(String) DEFAULT '' AFTER geo_country,
    ADD COLUMN IF NOT EXISTS geo_city    LowCardinality(String) DEFAULT '' AFTER geo_region;
