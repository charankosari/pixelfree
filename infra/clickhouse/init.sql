-- pixelfree ClickHouse schema (protocol v1).
--
-- Dedup design
-- ------------
-- SDKs retry failed batches with the SAME batch_id and event ids. ReplacingMergeTree
-- collapses rows whose ORDER BY key is identical *within one partition*, so both the
-- sorting key and the partition key must be built only from values that are identical
-- on every retry:
--   * project_id, session_id, seq, event_id  -> come from the event, stable
--   * client_ts (the event `ts`)              -> set at capture time, stable
--   * server_ts = ts + (received_at - sent_at) -> NOT stable (received_at changes per
--     attempt, and sent_at may too) -> must NOT appear in ORDER BY / PARTITION BY.
-- Hence ORDER BY (project_id, toDate(client_ts), session_id, seq, event_id) and
-- PARTITION BY toYYYYMM(client_ts). Without a version column the last inserted copy
-- wins, which is fine because all copies of an event carry identical event data.
--
-- Merges are eventual, so every read query in the server uses `FINAL` and is exact
-- even while duplicates are still physically present.
--
-- Trade-off: partitioning/TTL follow the *device* clock. A device with a wildly wrong
-- clock lands its events in an odd partition (still deduplicated correctly). Analytics
-- queries filter on the skew-corrected server_ts.
--
-- Storage conventions
-- -------------------
--   * Optional identifier/string fields (screen_id, prev_screen_id, layout_id,
--     target_id, name, error_type, app_build, os_version, form_factor) are '' when
--     absent. The protocol forbids empty identifiers, so '' unambiguously = absent.
--   * Optional numbers/bools are Nullable.
--   * props is the JSON text of the props object ('' when absent). JSON text keeps the
--     protocol's value types (string / number / bool / null), which Map(String,String)
--     would erase. Query with JSONExtractString(props, 'key'), JSONExtractFloat, etc.

CREATE DATABASE IF NOT EXISTS pixelfree;

CREATE TABLE IF NOT EXISTS pixelfree.events
(
    -- tenant + identity
    project_id        UUID,
    event_id          UUID,
    batch_id          UUID,
    anon_id           UUID,
    session_id        UUID,

    -- envelope (denormalised)
    protocol_version  UInt8,
    sdk_name          LowCardinality(String),
    sdk_version       LowCardinality(String),
    app_version       LowCardinality(String),
    app_build         LowCardinality(String),
    platform          LowCardinality(String),
    os_version        LowCardinality(String),
    ui_toolkit        LowCardinality(String),
    form_factor       LowCardinality(String),

    -- event common fields
    type              LowCardinality(String),
    seq               UInt64,
    purpose           LowCardinality(String),
    screen_id         String,

    -- type-specific fields
    prev_screen_id    String,
    layout_id         String,
    sensitive         Nullable(Bool),
    target_id         String,
    x                 Nullable(Float64),
    y                 Nullable(Float64),
    max_offset_y      Nullable(Float64),
    duration_ms       Nullable(UInt64),
    foreground_ms     Nullable(UInt64),
    name              LowCardinality(String),
    props             String,
    error_type        LowCardinality(String),
    handled           Nullable(Bool),
    -- server-side coarse location from the client IP (the IP is never stored);
    -- '' = unknown / not collected. See migrations/004_geo.sql.
    geo_country       LowCardinality(String) DEFAULT '',   -- ISO 3166-1 alpha-2
    geo_region        LowCardinality(String) DEFAULT '',   -- English subdivision name
    geo_city          LowCardinality(String) DEFAULT '',   -- English city name
    layout            String DEFAULT '',          -- layout_keyframe: {"viewport":..,"nodes":[..]} JSON text
    method            LowCardinality(String) DEFAULT '',   -- request_summary
    host              LowCardinality(String) DEFAULT '',
    route             String DEFAULT '',
    status_class      Nullable(UInt8),
    start_kind        LowCardinality(String) DEFAULT '',   -- startup_summary
    frames            Nullable(UInt32),                    -- frame_summary
    slow_frames       Nullable(UInt32),
    frozen_frames     Nullable(UInt32),

    -- time
    client_ts         DateTime64(3, 'UTC'),   -- event ts, device clock
    server_ts         DateTime64(3, 'UTC'),   -- ts + (received_at - sent_at)
    sent_at           DateTime64(3, 'UTC'),   -- envelope sent_at, device clock
    received_at       DateTime64(3, 'UTC')    -- server receive time
)
ENGINE = ReplacingMergeTree
PARTITION BY toYYYYMM(client_ts)
ORDER BY (project_id, toDate(client_ts), session_id, seq, event_id)
TTL toDateTime(client_ts) + INTERVAL 90 DAY DELETE
SETTINGS index_granularity = 8192;
