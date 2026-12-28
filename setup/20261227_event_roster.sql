-- Local Event Roster migration (idempotent)
-- Safe on existing local databases; does not alter users columns or IDX_scores_manual_scores.

ALTER TYPE controller_type ADD VALUE IF NOT EXISTS 'padless';

CREATE TABLE IF NOT EXISTS events (
	id BIGSERIAL PRIMARY KEY,
	slug VARCHAR(128) UNIQUE NOT NULL,
	name VARCHAR(255) NOT NULL,
	status VARCHAR(16) NOT NULL DEFAULT 'draft'
		CHECK (status IN ('draft', 'active', 'paused', 'completed')),
	config JSONB NOT NULL DEFAULT '{}'::jsonb,
	created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
	updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_events_single_active
	ON events ((true))
	WHERE status = 'active';

CREATE TABLE IF NOT EXISTS event_players (
	event_id BIGINT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
	user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	seed INTEGER,
	external_id VARCHAR(128),
	created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
	updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
	PRIMARY KEY (event_id, user_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_event_players_external_id
	ON event_players (event_id, external_id)
	WHERE external_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_event_players_user_id
	ON event_players (user_id);

INSERT INTO users
(id, login, secret, type, description, display_name, profile_image_url, dob, country_code, city, interests)
VALUES
(17, 'player17', 'PLAYER17', '', '', 'Player 17', '', NOW(), '', '', ''),
(18, 'player18', 'PLAYER18', '', '', 'Player 18', '', NOW(), '', '', ''),
(19, 'player19', 'PLAYER19', '', '', 'Player 19', '', NOW(), '', '', ''),
(20, 'player20', 'PLAYER20', '', '', 'Player 20', '', NOW(), '', '', ''),
(21, 'player21', 'PLAYER21', '', '', 'Player 21', '', NOW(), '', '', ''),
(22, 'player22', 'PLAYER22', '', '', 'Player 22', '', NOW(), '', '', ''),
(23, 'player23', 'PLAYER23', '', '', 'Player 23', '', NOW(), '', '', ''),
(24, 'player24', 'PLAYER24', '', '', 'Player 24', '', NOW(), '', '', ''),
(25, 'player25', 'PLAYER25', '', '', 'Player 25', '', NOW(), '', '', ''),
(26, 'player26', 'PLAYER26', '', '', 'Player 26', '', NOW(), '', '', ''),
(27, 'player27', 'PLAYER27', '', '', 'Player 27', '', NOW(), '', '', ''),
(28, 'player28', 'PLAYER28', '', '', 'Player 28', '', NOW(), '', '', ''),
(29, 'player29', 'PLAYER29', '', '', 'Player 29', '', NOW(), '', '', ''),
(30, 'player30', 'PLAYER30', '', '', 'Player 30', '', NOW(), '', '', ''),
(31, 'player31', 'PLAYER31', '', '', 'Player 31', '', NOW(), '', '', ''),
(32, 'player32', 'PLAYER32', '', '', 'Player 32', '', NOW(), '', '', '')
ON CONFLICT (id) DO NOTHING;
