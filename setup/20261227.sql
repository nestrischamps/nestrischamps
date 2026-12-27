-- Local Event Tooling migration (idempotent)
-- Safe on existing local databases; does not alter IDX_scores_manual_scores.

ALTER TYPE controller_type ADD VALUE IF NOT EXISTS 'padless';

-- 1. Events table: stores event metadata, ranking/webhook config, and crash-safe station state
CREATE TABLE IF NOT EXISTS events (
	id BIGSERIAL PRIMARY KEY,
	slug VARCHAR(128) UNIQUE NOT NULL,
	name VARCHAR(255) NOT NULL,
	status VARCHAR(16) NOT NULL DEFAULT 'draft'
		CHECK (status IN ('draft', 'active', 'paused', 'completed')),
	config JSONB NOT NULL DEFAULT '{}'::jsonb,
	station_state JSONB NOT NULL DEFAULT '{}'::jsonb,
	created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
	updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Enforce at most one active event at a time
CREATE UNIQUE INDEX IF NOT EXISTS idx_events_single_active
	ON events ((true))
	WHERE status = 'active';

-- 2. Evolve qual_scores for auditability, manual entries, overrides, and PB approval
ALTER TABLE qual_scores
	ADD COLUMN IF NOT EXISTS id BIGSERIAL,
	ADD COLUMN IF NOT EXISTS event_id BIGINT REFERENCES events(id) ON DELETE CASCADE,
	ADD COLUMN IF NOT EXISTS round_name VARCHAR(128) NOT NULL DEFAULT '',
	ADD COLUMN IF NOT EXISTS status VARCHAR(16) NOT NULL DEFAULT 'valid'
		CHECK (status IN ('valid', 'voided', 'practice')),
	ADD COLUMN IF NOT EXISTS source VARCHAR(16) NOT NULL DEFAULT 'auto'
		CHECK (source IN ('auto', 'manual', 'attached')),
	ADD COLUMN IF NOT EXISTS score_override INTEGER,
	ADD COLUMN IF NOT EXISTS start_level_override SMALLINT,
	ADD COLUMN IF NOT EXISTS end_level_override SMALLINT,
	ADD COLUMN IF NOT EXISTS lines_override SMALLINT,
	ADD COLUMN IF NOT EXISTS flagged BOOLEAN NOT NULL DEFAULT false,
	ADD COLUMN IF NOT EXISTS pb_approved BOOLEAN NOT NULL DEFAULT false,
	ADD COLUMN IF NOT EXISTS notes TEXT NOT NULL DEFAULT '',
	ADD COLUMN IF NOT EXISTS audit_log JSONB NOT NULL DEFAULT '[]'::jsonb,
	ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

ALTER TABLE qual_scores ALTER COLUMN score_id DROP NOT NULL;
ALTER TABLE qual_scores ALTER COLUMN player_id DROP NOT NULL;

DO $$
BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conrelid = 'qual_scores'::regclass AND contype = 'p'
	) THEN
		ALTER TABLE qual_scores ADD CONSTRAINT qual_scores_pkey PRIMARY KEY (id);
	END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_qual_scores_event_score_unique
	ON qual_scores (event_id, score_id)
	WHERE event_id IS NOT NULL AND score_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_qual_scores_event_id_status
	ON qual_scores (event_id, status);

CREATE INDEX IF NOT EXISTS idx_qual_scores_event_player
	ON qual_scores (event_id, on_behalf_of_user_id);

-- 3. Minimal users additions for idempotent CSV imports and separate seed tracking
ALTER TABLE users
	ADD COLUMN IF NOT EXISTS external_id VARCHAR(128),
	ADD COLUMN IF NOT EXISTS seed INTEGER;

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_external_id
	ON users (external_id)
	WHERE external_id IS NOT NULL;
