-- Adds storage for layout_keyframe events (protocol §4b). init.sql already contains this
-- column for fresh installs; run this once on databases created before it.
ALTER TABLE pixelfree.events ADD COLUMN IF NOT EXISTS layout String DEFAULT '' AFTER handled;
