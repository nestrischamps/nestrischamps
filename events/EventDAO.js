import { ulid } from 'ulid';
import dbPool from '../modules/db.js';
import ScoreDAO from '../daos/ScoreDAO.js';
import { mergeEventConfig } from './RankingEngine.js';

const VALID_CONTROLLERS = [
	'nes',
	'goofy-foot',
	'hyperkin-cadet',
	'padless',
	'keyboard',
	'other',
];

function slugify(input) {
	return String(input || '')
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 80);
}

function makeReplayUrl(scoreId, frameFile) {
	if (!scoreId || !frameFile) return null;
	return `/replay/stats/${scoreId}?speed=2&das=0`;
}

export class EventDAO {
	constructor(pool = dbPool) {
		this.pool = pool;
	}

	async listEvents() {
		const res = await this.pool.query(
			`SELECT id, slug, name, status, config, station_state, created_at, updated_at
			FROM events
			ORDER BY (status = 'active') DESC, created_at DESC`
		);
		return res.rows.map(row => ({
			...row,
			config: mergeEventConfig(row.config),
			station_state: row.station_state || {},
		}));
	}

	async getEventById(id) {
		const res = await this.pool.query(
			`SELECT id, slug, name, status, config, station_state, created_at, updated_at
			FROM events WHERE id = $1`,
			[id]
		);
		const row = res.rows[0];
		if (!row) return null;
		return {
			...row,
			config: mergeEventConfig(row.config),
			station_state: row.station_state || {},
		};
	}

	async getEventBySlug(slug) {
		const res = await this.pool.query(
			`SELECT id, slug, name, status, config, station_state, created_at, updated_at
			FROM events WHERE slug = $1`,
			[slug]
		);
		const row = res.rows[0];
		if (!row) return null;
		return {
			...row,
			config: mergeEventConfig(row.config),
			station_state: row.station_state || {},
		};
	}

	async getActiveEvent() {
		const res = await this.pool.query(
			`SELECT id, slug, name, status, config, station_state, created_at, updated_at
			FROM events WHERE status = 'active'
			LIMIT 1`
		);
		const row = res.rows[0];
		if (!row) return null;
		return {
			...row,
			config: mergeEventConfig(row.config),
			station_state: row.station_state || {},
		};
	}

	async createEvent({ slug, name, config = {}, status = 'draft' }) {
		const cleanName = String(name || '').trim();
		if (!cleanName) throw new Error('Event name is required');
		const cleanSlug = slugify(slug || cleanName) || `event-${Date.now()}`;
		const mergedConfig = mergeEventConfig(config);

		const res = await this.pool.query(
			`INSERT INTO events (slug, name, status, config, station_state, created_at, updated_at)
			VALUES ($1, $2, $3, $4::jsonb, '{}'::jsonb, NOW(), NOW())
			RETURNING id, slug, name, status, config, station_state, created_at, updated_at`,
			[cleanSlug, cleanName, status, JSON.stringify(mergedConfig)]
		);
		const row = res.rows[0];
		return {
			...row,
			config: mergeEventConfig(row.config),
			station_state: row.station_state || {},
		};
	}

	async updateEvent(id, patch = {}) {
		const existing = await this.getEventById(id);
		if (!existing) return null;

		const nextName =
			patch.name !== undefined ? String(patch.name).trim() : existing.name;
		const nextStatus =
			patch.status !== undefined ? patch.status : existing.status;
		const nextConfig =
			patch.config !== undefined
				? mergeEventConfig({
						...existing.config,
						...patch.config,
						filters: {
							...existing.config.filters,
							...(patch.config.filters || {}),
						},
						threshold_kicker: {
							...existing.config.threshold_kicker,
							...(patch.config.threshold_kicker || {}),
						},
						tiered_points: {
							...existing.config.tiered_points,
							...(patch.config.tiered_points || {}),
						},
						top_n: {
							...existing.config.top_n,
							...(patch.config.top_n || {}),
						},
						webhook: {
							...existing.config.webhook,
							...(patch.config.webhook || {}),
						},
					})
				: existing.config;

		const res = await this.pool.query(
			`UPDATE events
			SET name = $2, status = $3, config = $4::jsonb, updated_at = NOW()
			WHERE id = $1
			RETURNING id, slug, name, status, config, station_state, created_at, updated_at`,
			[id, nextName, nextStatus, JSON.stringify(nextConfig)]
		);
		const row = res.rows[0];
		return {
			...row,
			config: mergeEventConfig(row.config),
			station_state: row.station_state || {},
		};
	}

	async activateEvent(id) {
		const client = await this.pool.connect();
		try {
			await client.query('BEGIN');
			await client.query(
				`UPDATE events SET status = 'paused', updated_at = NOW()
				WHERE status = 'active' AND id <> $1`,
				[id]
			);
			const res = await client.query(
				`UPDATE events SET status = 'active', updated_at = NOW()
				WHERE id = $1
				RETURNING id, slug, name, status, config, station_state, created_at, updated_at`,
				[id]
			);
			await client.query('COMMIT');
			const row = res.rows[0];
			if (!row) return null;
			return {
				...row,
				config: mergeEventConfig(row.config),
				station_state: row.station_state || {},
			};
		} catch (err) {
			await client.query('ROLLBACK');
			throw err;
		} finally {
			client.release();
		}
	}

	async saveStationState(eventId, stationState) {
		await this.pool.query(
			`UPDATE events SET station_state = $2::jsonb, updated_at = NOW() WHERE id = $1`,
			[eventId, JSON.stringify(stationState || {})]
		);
	}

	async listPlayers(search = '') {
		const q = String(search || '').trim();
		const params = [];
		let where = 'u.id > 32';
		if (q) {
			params.push(`%${q}%`);
			where += ` AND (u.display_name ILIKE $1 OR u.full_name ILIKE $1 OR u.login ILIKE $1 OR u.country_code ILIKE $1)`;
		}

		const res = await this.pool.query(
			`SELECT
				u.id, u.external_id, u.login, u.seed, u.display_name, u.full_name,
				u.pronouns, u.profile_image_url, u.dob, u.country_code, u.city,
				u.description, u.interests, u.style, u.controller,
				u.rival, u.rival_reason, u.elo_rank, u.elo_rating,
				MAX(CASE WHEN s.start_level = 18 THEN s.score END) AS pb18,
				MAX(CASE WHEN s.start_level = 19 THEN s.score END) AS pb19,
				MAX(CASE WHEN s.start_level = 29 THEN s.score END) AS pb29
			FROM users u
			LEFT JOIN scores s ON s.player_id = u.id AND s.start_level IN (18, 19, 29)
			WHERE ${where}
			GROUP BY u.id
			ORDER BY LOWER(COALESCE(NULLIF(u.display_name, ''), u.login)) ASC`,
			params
		);

		return res.rows.map(row => ({
			...row,
			display_name: row.display_name?.replace(/^\d+\.\s+/, '') || '',
			dob: row.dob ? new Date(row.dob).toISOString().slice(0, 10) : '',
			pb18: row.pb18 ? Number(row.pb18) : null,
			pb19: row.pb19 ? Number(row.pb19) : null,
			pb29: row.pb29 ? Number(row.pb29) : null,
		}));
	}

	async getPlayerById(id) {
		const res = await this.pool.query(
			`SELECT
				u.id, u.external_id, u.login, u.seed, u.display_name, u.full_name,
				u.pronouns, u.profile_image_url, u.dob, u.country_code, u.city,
				u.description, u.interests, u.style, u.controller,
				u.rival, u.rival_reason, u.elo_rank, u.elo_rating,
				MAX(CASE WHEN s.start_level = 18 THEN s.score END) AS pb18,
				MAX(CASE WHEN s.start_level = 19 THEN s.score END) AS pb19,
				MAX(CASE WHEN s.start_level = 29 THEN s.score END) AS pb29
			FROM users u
			LEFT JOIN scores s ON s.player_id = u.id AND s.start_level IN (18, 19, 29)
			WHERE u.id = $1
			GROUP BY u.id`,
			[id]
		);
		const row = res.rows[0];
		if (!row) return null;
		return {
			...row,
			dob: row.dob ? new Date(row.dob).toISOString().slice(0, 10) : '',
			pb18: row.pb18 ? Number(row.pb18) : null,
			pb19: row.pb19 ? Number(row.pb19) : null,
			pb29: row.pb29 ? Number(row.pb29) : null,
		};
	}

	async createPlayer(data = {}) {
		const displayName = String(data.display_name || '').trim();
		if (!displayName) throw new Error('Display name is required');
		const rawLogin = String(data.login || '').trim();
		const login =
			rawLogin ||
			`__user_${slugify(displayName).replace(/-/g, '_').slice(0, 18)}_${ulid().slice(-6).toLowerCase()}`;
		const externalId =
			data.external_id ||
			`manual:${slugify(login || displayName)}:${ulid().slice(-6).toLowerCase()}`;

		const res = await this.pool.query(
			`INSERT INTO users
			(external_id, login, secret, seed, display_name, full_name, pronouns, profile_image_url, dob, country_code, city, description, interests, style, controller, rival, rival_reason, elo_rank, elo_rating, created_at, last_login_at)
			VALUES
			($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, NOW(), NOW())
			RETURNING id`,
			[
				externalId,
				login,
				ulid(),
				data.seed !== '' && data.seed != null ? parseInt(data.seed, 10) : null,
				displayName,
				String(data.full_name || '').trim(),
				String(data.pronouns || '').trim(),
				String(data.profile_image_url || '').trim(),
				data.dob || null,
				String(data.country_code || 'US')
					.trim()
					.toUpperCase()
					.slice(0, 2),
				String(data.city || '').trim(),
				String(data.description || '').trim(),
				String(data.interests || '').trim(),
				['das', 'tap', 'roll', 'hybrid'].includes(data.style)
					? data.style
					: 'das',
				VALID_CONTROLLERS.includes(data.controller) ? data.controller : 'other',
				String(data.rival || '').trim(),
				String(data.rival_reason || '').trim(),
				Number.parseInt(data.elo_rank, 10) || 0,
				Number.parseFloat(data.elo_rating) || 0,
			]
		);

		const id = res.rows[0].id;
		for (const level of [18, 19, 29]) {
			const pb = Number.parseInt(data[`pb${level}`], 10);
			if (Number.isFinite(pb) && pb > 0) {
				await ScoreDAO.setPB(
					{ id },
					{ start_level: level, end_level: level, score: pb }
				);
			}
		}

		return this.getPlayerById(id);
	}

	async updatePlayer(id, patch = {}) {
		const existing = await this.getPlayerById(id);
		if (!existing) return null;

		const allowed = {
			display_name: patch.display_name,
			full_name: patch.full_name,
			login: patch.login,
			pronouns: patch.pronouns,
			profile_image_url: patch.profile_image_url,
			country_code:
				patch.country_code !== undefined
					? String(patch.country_code || '')
							.trim()
							.toUpperCase()
							.slice(0, 2)
					: undefined,
			city: patch.city,
			dob: patch.dob === '' ? null : patch.dob,
			description: patch.description,
			interests: patch.interests,
			style:
				patch.style !== undefined &&
				['das', 'tap', 'roll', 'hybrid'].includes(patch.style)
					? patch.style
					: undefined,
			controller:
				patch.controller !== undefined &&
				VALID_CONTROLLERS.includes(patch.controller)
					? patch.controller
					: undefined,
			rival: patch.rival,
			rival_reason: patch.rival_reason,
			seed:
				patch.seed !== undefined
					? patch.seed === '' || patch.seed === null
						? null
						: parseInt(patch.seed, 10)
					: undefined,
			elo_rank:
				patch.elo_rank !== undefined
					? Number.parseInt(patch.elo_rank, 10) || 0
					: undefined,
			elo_rating:
				patch.elo_rating !== undefined
					? Number.parseFloat(patch.elo_rating) || 0
					: undefined,
		};

		const setClauses = ['last_login_at = NOW()'];
		const values = [id];
		for (const [col, val] of Object.entries(allowed)) {
			if (val === undefined) continue;
			values.push(val);
			setClauses.push(`${col} = $${values.length}`);
		}

		await this.pool.query(
			`UPDATE users SET ${setClauses.join(', ')} WHERE id = $1`,
			values
		);

		for (const level of [18, 19, 29]) {
			const key = `pb${level}`;
			if (
				patch[key] === undefined ||
				patch[key] === '' ||
				patch[key] === null
			) {
				continue;
			}
			const pb = Number.parseInt(patch[key], 10);
			if (Number.isFinite(pb) && pb > 0) {
				await ScoreDAO.setPB(
					{ id },
					{ start_level: level, end_level: level, score: pb }
				);
			}
		}

		return this.getPlayerById(id);
	}

	async applySeeds(seedAssignments = []) {
		const client = await this.pool.connect();
		try {
			await client.query('BEGIN');
			let updated = 0;
			for (const { player_id, seed } of seedAssignments) {
				if (!player_id) continue;
				const parsedSeed =
					seed === null || seed === '' ? null : parseInt(seed, 10);
				const res = await client.query(
					`UPDATE users SET seed = $2 WHERE id = $1 AND id > 32`,
					[player_id, Number.isFinite(parsedSeed) ? parsedSeed : null]
				);
				updated += res.rowCount;
			}
			await client.query('COMMIT');
			return { updated };
		} catch (err) {
			await client.query('ROLLBACK');
			throw err;
		} finally {
			client.release();
		}
	}

	async getEffectivePBs181929(user) {
		const userId = typeof user === 'object' ? user.id : user;
		const basePBs = await ScoreDAO.getPBs181929({ id: userId });

		const qualRes = await this.pool.query(
			`SELECT
				COALESCE(qs.start_level_override, s.start_level) AS start_level,
				MAX(COALESCE(qs.score_override, s.score)) AS score
			FROM qual_scores qs
			LEFT JOIN scores s ON qs.score_id = s.id
			WHERE qs.on_behalf_of_user_id = $1
				AND qs.status = 'valid'
				AND qs.pb_approved = true
				AND COALESCE(qs.start_level_override, s.start_level) IN (18, 19, 29)
			GROUP BY 1`,
			[userId]
		);

		const merged = { ...basePBs };
		for (const row of qualRes.rows) {
			const lvl = row.start_level;
			const score = Number(row.score || 0);
			if (!merged[lvl] || score > Number(merged[lvl])) {
				merged[lvl] = score;
			}
		}
		return merged;
	}

	async getPendingPBs(eventId) {
		const res = await this.pool.query(
			`WITH base_pbs AS (
				SELECT player_id, start_level, MAX(score) AS base_pb
				FROM scores
				WHERE start_level IN (18, 19, 29) AND player_id > 32
				GROUP BY player_id, start_level
			),
			approved_qual_pbs AS (
				SELECT
					qs.on_behalf_of_user_id AS player_id,
					COALESCE(qs.start_level_override, s.start_level) AS start_level,
					MAX(COALESCE(qs.score_override, s.score)) AS approved_pb
				FROM qual_scores qs
				LEFT JOIN scores s ON qs.score_id = s.id
				WHERE qs.status = 'valid' AND qs.pb_approved = true
					AND COALESCE(qs.start_level_override, s.start_level) IN (18, 19, 29)
				GROUP BY 1, 2
			)
			SELECT
				qs.id AS qual_score_id,
				qs.on_behalf_of_user_id AS player_id,
				u.display_name,
				COALESCE(qs.start_level_override, s.start_level) AS start_level,
				COALESCE(qs.score_override, s.score) AS score,
				GREATEST(COALESCE(bp.base_pb, 0), COALESCE(aq.approved_pb, 0)) AS current_pb,
				qs.datetime,
				qs.score_id,
				s.frame_file
			FROM qual_scores qs
			JOIN users u ON u.id = qs.on_behalf_of_user_id
			LEFT JOIN scores s ON qs.score_id = s.id
			LEFT JOIN base_pbs bp ON bp.player_id = qs.on_behalf_of_user_id
				AND bp.start_level = COALESCE(qs.start_level_override, s.start_level)
			LEFT JOIN approved_qual_pbs aq ON aq.player_id = qs.on_behalf_of_user_id
				AND aq.start_level = COALESCE(qs.start_level_override, s.start_level)
			WHERE qs.event_id = $1
				AND qs.status = 'valid'
				AND qs.pb_approved = false
				AND COALESCE(qs.start_level_override, s.start_level) IN (18, 19, 29)
				AND COALESCE(qs.score_override, s.score) > GREATEST(COALESCE(bp.base_pb, 0), COALESCE(aq.approved_pb, 0))
			ORDER BY qs.datetime DESC`,
			[eventId]
		);

		return res.rows.map(row => ({
			...row,
			score: Number(row.score),
			current_pb: Number(row.current_pb),
			start_level: Number(row.start_level),
			replay_url: makeReplayUrl(row.score_id, row.frame_file),
		}));
	}

	async setPBApproval(eventId, qualScoreId, approved) {
		const action = approved ? 'pb_approved' : 'pb_ignored';
		const res = await this.pool.query(
			`UPDATE qual_scores
			SET pb_approved = $3,
				audit_log = audit_log || jsonb_build_array(
					jsonb_build_object(
						'at', NOW(),
						'action', $4::text,
						'reason', CASE WHEN $3 THEN 'Approved as PB' ELSE 'Ignored for PB' END
					)
				),
				updated_at = NOW()
			WHERE event_id = $1 AND id = $2
			RETURNING id, pb_approved`,
			[eventId, qualScoreId, Boolean(approved), action]
		);
		return res.rows[0] || null;
	}

	async approveAllPendingPBs(eventId) {
		const pending = await this.getPendingPBs(eventId);
		if (pending.length === 0) return { approved: 0 };
		const ids = pending.map(p => p.qual_score_id);
		const res = await this.pool.query(
			`UPDATE qual_scores
			SET pb_approved = true,
				audit_log = audit_log || jsonb_build_array(
					jsonb_build_object('at', NOW(), 'action', 'pb_approved', 'reason', 'Bulk PB approve')
				),
				updated_at = NOW()
			WHERE event_id = $1 AND id = ANY($2::bigint[])`,
			[eventId, ids]
		);
		return { approved: res.rowCount };
	}

	async recordAutoQualScore({
		eventId,
		eventSlug,
		roundName = '',
		stationUserId,
		scoreId,
		participantId,
		displayName,
		pbApproved = false,
	}) {
		const res = await this.pool.query(
			`INSERT INTO qual_scores
			(event, event_id, round_name, player_id, score_id, on_behalf_of_user_id, display_name, status, source, pb_approved, audit_log, updated_at)
			VALUES
			($1, $2, $3, $4, $5, $6, $7, 'valid', 'auto', $8, '[]'::jsonb, NOW())
			ON CONFLICT (event_id, score_id) WHERE event_id IS NOT NULL AND score_id IS NOT NULL
			DO NOTHING
			RETURNING id`,
			[
				eventSlug,
				eventId,
				roundName,
				stationUserId,
				scoreId,
				participantId,
				displayName || '',
				Boolean(pbApproved),
			]
		);
		if (!res.rows[0]) return null;
		return this.getQualScoreById(eventId, res.rows[0].id);
	}

	async addManualQualScore({
		eventId,
		eventSlug,
		roundName = '',
		stationId = null,
		playerId,
		displayName = '',
		score,
		startLevel = 18,
		endLevel = null,
		lines = 0,
		notes = '',
		pbApproved = false,
	}) {
		const reason = String(notes || '').trim() || 'Manual entry';
		const audit = [
			{
				at: new Date().toISOString(),
				action: 'manual_create',
				next: { score, start_level: startLevel, end_level: endLevel, lines },
				reason,
			},
		];

		const res = await this.pool.query(
			`INSERT INTO qual_scores
			(event, event_id, round_name, player_id, score_id, on_behalf_of_user_id, display_name, status, source, score_override, start_level_override, end_level_override, lines_override, pb_approved, notes, audit_log, updated_at)
			VALUES
			($1, $2, $3, $4, NULL, $5, $6, 'valid', 'manual', $7, $8, $9, $10, $11, $12, $13::jsonb, NOW())
			RETURNING id`,
			[
				eventSlug,
				eventId,
				roundName,
				stationId ? Number(stationId) : null,
				Number(playerId),
				displayName,
				Number(score),
				Number(startLevel),
				endLevel !== null && endLevel !== ''
					? Number(endLevel)
					: Number(startLevel),
				Number(lines || 0),
				Boolean(pbApproved),
				reason,
				JSON.stringify(audit),
			]
		);

		return this.getQualScoreById(eventId, res.rows[0].id);
	}

	async attachStationScores(
		eventId,
		eventSlug,
		items = [],
		reason = 'Recovered unlinked station score'
	) {
		const attached = [];
		for (const item of items) {
			const scoreRes = await this.pool.query(
				`SELECT id, player_id, score, start_level, end_level, lines
				FROM scores WHERE id = $1`,
				[item.score_id]
			);
			const s = scoreRes.rows[0];
			if (!s) continue;

			const playerRes = await this.pool.query(
				`SELECT id, display_name FROM users WHERE id = $1`,
				[item.player_id]
			);
			const p = playerRes.rows[0];
			if (!p) continue;

			const audit = [
				{
					at: new Date().toISOString(),
					action: 'attach',
					next: {
						score_id: s.id,
						player_id: p.id,
						round_name: item.round_name || '',
					},
					reason: String(reason || 'Recovered unlinked station score').trim(),
				},
			];

			const ins = await this.pool.query(
				`INSERT INTO qual_scores
				(event, event_id, round_name, player_id, score_id, on_behalf_of_user_id, display_name, status, source, notes, audit_log, updated_at)
				VALUES
				($1, $2, $3, $4, $5, $6, $7, 'valid', 'attached', $8, $9::jsonb, NOW())
				ON CONFLICT (event_id, score_id) WHERE event_id IS NOT NULL AND score_id IS NOT NULL
				DO NOTHING
				RETURNING id`,
				[
					eventSlug,
					eventId,
					item.round_name || '',
					s.player_id,
					s.id,
					p.id,
					p.display_name || '',
					String(reason || '').trim(),
					JSON.stringify(audit),
				]
			);
			if (ins.rows[0]) {
				attached.push(await this.getQualScoreById(eventId, ins.rows[0].id));
			}
		}
		return attached;
	}

	async getQualScoreById(eventId, qualScoreId) {
		const rows = await this.listQualScores(eventId, { qualScoreId });
		return rows[0] || null;
	}

	async listQualScores(eventId, filters = {}) {
		const params = [eventId];
		const conditions = ['qs.event_id = $1'];

		if (filters.qualScoreId) {
			params.push(filters.qualScoreId);
			conditions.push(`qs.id = $${params.length}`);
		}
		if (filters.status) {
			params.push(filters.status);
			conditions.push(`qs.status = $${params.length}`);
		}
		if (filters.playerId) {
			params.push(filters.playerId);
			conditions.push(`qs.on_behalf_of_user_id = $${params.length}`);
		}
		if (filters.stationId) {
			params.push(filters.stationId);
			conditions.push(`qs.player_id = $${params.length}`);
		}
		if (filters.roundName) {
			params.push(filters.roundName);
			conditions.push(`qs.round_name = $${params.length}`);
		}
		if (filters.flagged === true) {
			conditions.push('qs.flagged = true');
		}

		const res = await this.pool.query(
			`SELECT
				qs.id,
				qs.event_id,
				qs.event AS event_slug,
				qs.round_name,
				qs.datetime,
				qs.updated_at,
				qs.player_id AS station_id,
				qs.score_id,
				qs.on_behalf_of_user_id,
				COALESCE(NULLIF(u.display_name, ''), qs.display_name) AS display_name,
				u.login AS player_login,
				u.country_code,
				qs.status,
				qs.source,
				qs.score_override,
				qs.start_level_override,
				qs.end_level_override,
				qs.lines_override,
				qs.flagged,
				qs.pb_approved,
				qs.notes,
				qs.audit_log,
				s.score AS raw_score,
				s.start_level AS raw_start_level,
				s.end_level AS raw_end_level,
				s.lines AS raw_lines,
				s.duration,
				s.transition,
				s.tetris_rate,
				s.frame_file
			FROM qual_scores qs
			LEFT JOIN scores s ON qs.score_id = s.id
			LEFT JOIN users u ON u.id = qs.on_behalf_of_user_id
			WHERE ${conditions.join(' AND ')}
			ORDER BY qs.datetime DESC, qs.id DESC`,
			params
		);

		return res.rows.map(row => {
			const effectiveScore =
				row.score_override !== null && row.score_override !== undefined
					? Number(row.score_override)
					: Number(row.raw_score ?? 0);
			const effectiveStartLevel =
				row.start_level_override !== null &&
				row.start_level_override !== undefined
					? Number(row.start_level_override)
					: row.raw_start_level !== null && row.raw_start_level !== undefined
						? Number(row.raw_start_level)
						: null;
			const effectiveEndLevel =
				row.end_level_override !== null && row.end_level_override !== undefined
					? Number(row.end_level_override)
					: row.raw_end_level !== null && row.raw_end_level !== undefined
						? Number(row.raw_end_level)
						: null;
			const effectiveLines =
				row.lines_override !== null && row.lines_override !== undefined
					? Number(row.lines_override)
					: Number(row.raw_lines ?? 0);

			return {
				...row,
				score: effectiveScore,
				raw_score: row.raw_score !== null ? Number(row.raw_score) : null,
				start_level: effectiveStartLevel,
				raw_start_level:
					row.raw_start_level !== null ? Number(row.raw_start_level) : null,
				end_level: effectiveEndLevel,
				raw_end_level:
					row.raw_end_level !== null ? Number(row.raw_end_level) : null,
				lines: effectiveLines,
				raw_lines: row.raw_lines !== null ? Number(row.raw_lines) : null,
				audit_log: Array.isArray(row.audit_log) ? row.audit_log : [],
				replay_url: makeReplayUrl(row.score_id, row.frame_file),
			};
		});
	}

	async updateQualScore(eventId, qualScoreId, patch = {}) {
		const existing = await this.getQualScoreById(eventId, qualScoreId);
		if (!existing) return null;

		const reason =
			String(patch.reason || patch.notes || '').trim() || 'Updated by operator';
		const prev = {};
		const next = {};
		const setClauses = ['updated_at = NOW()'];
		const values = [eventId, qualScoreId];

		const apply = (col, val, prevVal) => {
			if (val === undefined) return;
			prev[col] = prevVal;
			next[col] = val;
			values.push(val);
			setClauses.push(`${col} = $${values.length}`);
		};

		if (
			patch.status !== undefined &&
			['valid', 'voided', 'practice'].includes(patch.status)
		) {
			apply('status', patch.status, existing.status);
		}
		if (patch.score_override !== undefined) {
			const v =
				patch.score_override === null || patch.score_override === ''
					? null
					: Number(patch.score_override);
			apply('score_override', v, existing.score_override);
		}
		if (patch.start_level_override !== undefined) {
			const v =
				patch.start_level_override === null || patch.start_level_override === ''
					? null
					: Number(patch.start_level_override);
			apply('start_level_override', v, existing.start_level_override);
		}
		if (patch.end_level_override !== undefined) {
			const v =
				patch.end_level_override === null || patch.end_level_override === ''
					? null
					: Number(patch.end_level_override);
			apply('end_level_override', v, existing.end_level_override);
		}
		if (patch.lines_override !== undefined) {
			const v =
				patch.lines_override === null || patch.lines_override === ''
					? null
					: Number(patch.lines_override);
			apply('lines_override', v, existing.lines_override);
		}
		if (patch.on_behalf_of_user_id !== undefined) {
			const newPlayer = await this.getPlayerById(patch.on_behalf_of_user_id);
			if (newPlayer) {
				apply(
					'on_behalf_of_user_id',
					newPlayer.id,
					existing.on_behalf_of_user_id
				);
				apply('display_name', newPlayer.display_name, existing.display_name);
			}
		}
		if (patch.round_name !== undefined) {
			apply('round_name', String(patch.round_name), existing.round_name);
		}
		if (patch.flagged !== undefined) {
			apply('flagged', Boolean(patch.flagged), existing.flagged);
		}
		if (patch.notes !== undefined) {
			apply('notes', String(patch.notes), existing.notes);
		}

		const action =
			patch.action ||
			(patch.status === 'voided'
				? 'void'
				: patch.status === 'valid' && existing.status !== 'valid'
					? 'restore'
					: patch.on_behalf_of_user_id !== undefined
						? 'reassign'
						: patch.flagged !== undefined && Object.keys(next).length === 1
							? patch.flagged
								? 'flag'
								: 'unflag'
							: 'edit');

		const auditEntry = {
			at: new Date().toISOString(),
			action,
			prev,
			next,
			reason,
		};
		values.push(JSON.stringify(auditEntry));
		setClauses.push(
			`audit_log = audit_log || jsonb_build_array($${values.length}::jsonb)`
		);

		await this.pool.query(
			`UPDATE qual_scores SET ${setClauses.join(', ')}
			WHERE event_id = $1 AND id = $2`,
			values
		);

		return this.getQualScoreById(eventId, qualScoreId);
	}

	async bulkUpdateQualScores(eventId, ids = [], patch = {}) {
		const updated = [];
		for (const id of ids) {
			const row = await this.updateQualScore(eventId, id, patch);
			if (row) updated.push(row);
		}
		return updated;
	}

	async listUnlinkedStationScores(
		eventId,
		{ sinceMinutes = 120, stationId = null } = {}
	) {
		const mins = Math.max(5, Math.min(24 * 60, Number(sinceMinutes) || 120));
		const params = [eventId, mins];
		let stationFilter = 's.player_id BETWEEN 1 AND 32';
		if (stationId) {
			params.push(Number(stationId));
			stationFilter = `s.player_id = $${params.length}`;
		}

		const res = await this.pool.query(
			`SELECT
				s.id AS score_id,
				s.player_id AS station_id,
				u.login AS station_login,
				s.datetime,
				s.score,
				s.start_level,
				s.end_level,
				s.lines,
				s.duration,
				s.frame_file
			FROM scores s
			JOIN users u ON u.id = s.player_id
			LEFT JOIN qual_scores qs ON qs.score_id = s.id AND qs.event_id = $1
			WHERE ${stationFilter}
				AND s.manual = false
				AND qs.id IS NULL
				AND s.datetime >= NOW() - make_interval(mins => $2)
			ORDER BY s.datetime DESC
			LIMIT 200`,
			params
		);

		return res.rows.map(row => ({
			...row,
			score: Number(row.score || 0),
			replay_url: makeReplayUrl(row.score_id, row.frame_file),
		}));
	}
}

export default EventDAO;
