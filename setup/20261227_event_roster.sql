-- Local Event Roster migration (idempotent)
-- Safe on existing local databases; does not alter IDX_scores_manual_scores.

ALTER TYPE controller_type ADD VALUE IF NOT EXISTS 'padless';

ALTER TABLE users
	ADD COLUMN IF NOT EXISTS external_id VARCHAR(128),
	ADD COLUMN IF NOT EXISTS seed INTEGER;

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_external_id
	ON users (external_id)
	WHERE external_id IS NOT NULL;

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
