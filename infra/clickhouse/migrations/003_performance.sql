-- Storage for request_summary / startup_summary / frame_summary (protocol section 4d).
-- init.sql already has these for fresh installs; run once on older databases.
ALTER TABLE pixelfree.events
    ADD COLUMN IF NOT EXISTS method        LowCardinality(String) DEFAULT '' AFTER layout,
    ADD COLUMN IF NOT EXISTS host          LowCardinality(String) DEFAULT '' AFTER method,
    ADD COLUMN IF NOT EXISTS route         String DEFAULT '' AFTER host,
    ADD COLUMN IF NOT EXISTS status_class  Nullable(UInt8) AFTER route,
    ADD COLUMN IF NOT EXISTS start_kind    LowCardinality(String) DEFAULT '' AFTER status_class,
    ADD COLUMN IF NOT EXISTS frames        Nullable(UInt32) AFTER start_kind,
    ADD COLUMN IF NOT EXISTS slow_frames   Nullable(UInt32) AFTER frames,
    ADD COLUMN IF NOT EXISTS frozen_frames Nullable(UInt32) AFTER slow_frames;
