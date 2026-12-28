# Database Schema

Canonical PostgreSQL schema defined in [setup/db.sql](../setup/db.sql).

## Entity Relationship Diagram

```mermaid
erDiagram
	users {
		bigint id PK "1..32 reserved for local stations; sequence starts at 1000"
		varchar login UK "max 40"
		varchar secret UK "max 36"
		varchar display_name "max 255"
		varchar full_name "max 255"
		varchar pronouns "max 128"
		varchar type "max 128"
		text description
		varchar profile_image_url "max 255"
		date dob
		varchar country_code "max 2"
		varchar city "max 100"
		text timezone "default UTC"
		varchar interests "max 300"
		play_style style "enum: das, tap, roll, hybrid"
		controller_type controller "enum: nes, goofy-foot, hyperkin-cadet, padless, keyboard, other"
		varchar rival "max 128"
		varchar rival_reason "max 300"
		integer elo_rank
		double elo_rating
		timestamptz created_at
		timestamptz last_login_at
	}

	events {
		bigint id PK
		varchar slug UK "max 128"
		varchar name "max 255"
		varchar status "draft, active, paused, completed"
		jsonb config "event settings"
		timestamptz created_at
		timestamptz updated_at
	}

	event_players {
		bigint event_id PK "FK -> events.id"
		bigint user_id PK "FK -> users.id"
		integer seed "nullable, whole-event seed"
		varchar external_id "nullable, max 128, unique per event"
		timestamptz created_at
		timestamptz updated_at
	}

	scores {
		bigint id PK
		timestamptz datetime
		bigint player_id FK "references users.id"
		integer session
		smallint start_level
		smallint end_level
		integer score
		smallint lines
		double tetris_rate
		smallint num_droughts
		smallint max_drought
		double das_avg
		integer duration
		varchar clears "max 600"
		varchar pieces "max 2400"
		integer transition
		integer num_frames
		varchar frame_file "max 256"
		boolean competition
		boolean manual
	}

	events {
		bigint id PK
		varchar slug UK "max 128"
		varchar name "max 255"
		varchar status "draft, active, paused, completed"
		jsonb config "ranking rules, wave defaults, webhook"
		jsonb station_state "wave timer and 1..32 station assignments"
		timestamptz created_at
		timestamptz updated_at
	}

	qual_scores {
		bigint id PK
		timestamptz datetime
		varchar event "max 255, legacy slug"
		bigint event_id FK "nullable, references events.id"
		varchar round_name "max 128"
		bigint player_id FK "nullable, references users.id (station)"
		bigint score_id FK "nullable, references scores.id"
		bigint on_behalf_of_user_id "logical ref to users.id (participant)"
		varchar display_name "max 255"
		varchar status "valid, voided, practice"
		varchar source "auto, manual, attached"
		integer score_override "nullable"
		smallint start_level_override "nullable"
		smallint end_level_override "nullable"
		smallint lines_override "nullable"
		boolean flagged
		boolean pb_approved "nullable: NULL pending, true approved, false ignored"
		text notes
		jsonb audit_log "array of change entries"
		timestamptz updated_at
	}

	user_identities {
		bigint id PK
		identity_provider provider "enum: google, twitch, github, discord, facebook, slack"
		varchar provider_user_id "max 36"
		bigint user_id FK "references users.id"
		varchar login "nullable, max 40"
		varchar email "max 255"
		varchar access_token "max 128"
		varchar refresh_token "max 128"
		timestamptz created_at
		timestamptz updated_at
		timestamptz last_login_at
	}

	user_emails {
		bigint user_id FK "references users.id"
		varchar email "max 255"
	}

	sessions {
		varchar sid PK
		json sess
		timestamp expire
	}

	users ||--o{ event_players : "joins"
	events ||--o{ event_players : "rosters"
	users ||--o{ scores : "records"
	users ||--o{ user_identities : "links OAuth"
	users ||--o{ user_emails : "owns"
	events |o--o{ qual_scores : "contains"
	users |o--o{ qual_scores : "station (player_id)"
	users ||--o{ qual_scores : "participant (on_behalf_of_user_id)"
	scores |o--o{ qual_scores : "captured game"
```

## Notes and Key Constraints

- Local stations: `users.id` values `1` through `32` are seeded as `player1` through `player32` for local LAN capture stations. `users_id_seq` starts at `1000`, so real accounts and imported event participants always have `id > 32`.
- Manual PB uniqueness: `IDX_scores_manual_scores` enforces a unique `(player_id, start_level, competition) WHERE manual` on `scores`. This lets users record personal-best overrides per start level and competition mode.
- Per-event roster and seeds: `users` stores only long-term player profile fields. Event membership, sheet import keys (`external_id`), and whole-event seeds (`seed`) live in `event_players`, keyed by `(event_id, user_id)`.
- Non-destructive roster imports: `idx_event_players_external_id` enforces uniqueness on `event_players(event_id, external_id) WHERE external_id IS NOT NULL` so re-importing a sheet updates existing participants in place without colliding across events or deleting users or scores.
- Single active event: `idx_events_single_active` enforces at most one row in `events` with `status = 'active'`.
- Separate seeds on overlays: `event_players.seed` is kept separate from `users.display_name` so Match Admin searches clean names while broadcast overlays render `<seed>. <name>` for the active event.
- Identity uniqueness: `user_identities` enforces unique `(provider, provider_user_id)` and `(provider, login)`; `user_emails` enforces unique `(user_id, email)`.
- Sessions: `sessions` is managed by `connect-pg-simple` and has no foreign keys.
- Single active event: `idx_events_single_active` enforces at most one row in `events` with `status = 'active'`. Ranking configuration and live wave/station assignments are stored in `config` and `station_state` JSONB columns.
- Qualifier score overrides and auditing: `qual_scores` references `scores` and `events` optionally so manual entries can exist without touching `scores`. `idx_qual_scores_event_score_unique` prevents duplicate auto-capture links for `(event_id, score_id)`. Overrides (`*_override`) keep the underlying `scores` row immutable, and `audit_log` records every change.
- Tri-state PB approvals: `qual_scores.pb_approved` is nullable (`NULL` = pending review, `true` = approved for profile card PBs, `false` = ignored).
