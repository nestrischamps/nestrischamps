import dbPool from '../modules/db.js';
import ScoreDAO from '../daos/ScoreDAO.js';
import { mergeEventConfig } from './RankingEngine.js';
import { HttpError, parsePositiveInt, parseOptionalInt } from './httpError.js';

const VALID_EVENT_STATUSES = ['draft', 'active', 'paused', 'completed'];

function slugify(input) {
	return String(input || '')
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+/, '')
		.replace(/-+$/, '')
		.slice(0, 80);
}

function makeReplayUrl(scoreId, frameFile) {
	if (!scoreId || !frameFile) return null;
	return `/replay/stats/${scoreId}?speed=2&das=0`;
}

function formatEventRow(row) {
	return {
		...row,
		config: mergeEventConfig(row.config),
		station_state: row.station_state || {},
	};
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
		return res.rows.map(formatEventRow);
	}

	async getEventById(id) {
		const eventId = parsePositiveInt(id, 'event id');
		const res = await this.pool.query(
			`SELECT id, slug, name, status, config, station_state, created_at, updated_at
			FROM events WHERE id = $1`,
			[eventId]
		);
		const row = res.rows[0];
		return row ? formatEventRow(row) : null;
	}

	async getEventBySlug(slug) {
		const res = await this.pool.query(
			`SELECT id, slug, name, status, config, station_state, created_at, updated_at
			FROM events WHERE slug = $1`,
			[String(slug || '').trim()]
		);
		const row = res.rows[0];
		return row ? formatEventRow(row) : null;
	}

	async getActiveEvent() {
		const res = await this.pool.query(
			`SELECT id, slug, name, status, config, station_state, created_at, updated_at
			FROM events WHERE status = 'active'
			LIMIT 1`
		);
		const row = res.rows[0];
		return row ? formatEventRow(row) : null;
	}

	async createEvent({ slug, name, config = {}, status = 'draft' }) {
		const cleanName = String(name || '').trim();
		if (!cleanName) throw new HttpError(400, 'Event name is required');
		if (!VALID_EVENT_STATUSES.includes(status)) {
			throw new HttpError(400, `Invalid event status: ${status}`);
		}
		const cleanSlug = slugify(slug || cleanName) || `event-${Date.now()}`;
		const mergedConfig = mergeEventConfig(config);

		try {
			const res = await this.pool.query(
				`INSERT INTO events (slug, name, status, config, station_state, created_at, updated_at)
				VALUES ($1, $2, $3, $4::jsonb, '{}'::jsonb, NOW(), NOW())
				RETURNING id, slug, name, status, config, station_state, created_at, updated_at`,
				[cleanSlug, cleanName, status, JSON.stringify(mergedConfig)]
			);
			return formatEventRow(res.rows[0]);
		} catch (err) {
			if (err?.code === '23505') {
				const msg =
					err?.constraint === 'idx_events_single_active'
						? 'Another event is already active'
						: 'An event with that slug already exists';
				throw new HttpError(409, msg, { cause: err });
			}
			throw err;
		}
	}

	async updateEvent(id, patch = {}) {
		const eventId = parsePositiveInt(id, 'event id');
		const existing = await this.getEventById(eventId);
		if (!existing) return null;

		const nextName =
			patch.name !== undefined ? String(patch.name).trim() : existing.name;
		if (!nextName) throw new HttpError(400, 'Event name is required');

		const nextStatus =
			patch.status !== undefined ? patch.status : existing.status;
		if (!VALID_EVENT_STATUSES.includes(nextStatus)) {
			throw new HttpError(400, `Invalid event status: ${nextStatus}`);
		}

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
						webhook: (() => {
							const prev = existing.config.webhook || {};
							const incoming = patch.config.webhook || {};
							const nextSecret = incoming.clear_secret
								? ''
								: incoming.secret
									? String(incoming.secret)
									: prev.secret || '';
							return {
								url:
									incoming.url !== undefined
										? String(incoming.url)
										: prev.url || '',
								secret: nextSecret,
							};
						})(),
					})
				: existing.config;

		if (nextStatus === 'active' && existing.status !== 'active') {
			const client = await this.pool.connect();
			try {
				await client.query('BEGIN');
				await client.query(
					`UPDATE events SET status = 'paused', updated_at = NOW()
					WHERE status = 'active' AND id <> $1`,
					[eventId]
				);
				const res = await client.query(
					`UPDATE events
					SET name = $2, status = $3, config = $4::jsonb, updated_at = NOW()
					WHERE id = $1
					RETURNING id, slug, name, status, config, station_state, created_at, updated_at`,
					[eventId, nextName, nextStatus, JSON.stringify(nextConfig)]
				);
				await client.query('COMMIT');
				return formatEventRow(res.rows[0]);
			} catch (err) {
				await client.query('ROLLBACK');
				throw err;
			} finally {
				client.release();
			}
		}

		const res = await this.pool.query(
			`UPDATE events
			SET name = $2, status = $3, config = $4::jsonb, updated_at = NOW()
			WHERE id = $1
			RETURNING id, slug, name, status, config, station_state, created_at, updated_at`,
			[eventId, nextName, nextStatus, JSON.stringify(nextConfig)]
		);
		return formatEventRow(res.rows[0]);
	}

	async activateEvent(id) {
		const eventId = parsePositiveInt(id, 'event id');
		const client = await this.pool.connect();
		try {
			await client.query('BEGIN');
			await client.query(
				`UPDATE events SET status = 'paused', updated_at = NOW()
				WHERE status = 'active' AND id <> $1`,
				[eventId]
			);
			const res = await client.query(
				`UPDATE events SET status = 'active', updated_at = NOW()
				WHERE id = $1
				RETURNING id, slug, name, status, config, station_state, created_at, updated_at`,
				[eventId]
			);
			await client.query('COMMIT');
			const row = res.rows[0];
			return row ? formatEventRow(row) : null;
		} catch (err) {
			await client.query('ROLLBACK');
			throw err;
		} finally {
			client.release();
		}
	}

	async saveStationState(eventId, stationState) {
		const id = parsePositiveInt(eventId, 'event id');
		await this.pool.query(
			`UPDATE events SET station_state = $2::jsonb, updated_at = NOW() WHERE id = $1`,
			[id, JSON.stringify(stationState || {})]
		);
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
		const id = parsePositiveInt(eventId, 'event id');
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
				AND qs.pb_approved IS NULL
				AND COALESCE(qs.start_level_override, s.start_level) IN (18, 19, 29)
				AND COALESCE(qs.score_override, s.score) > GREATEST(COALESCE(bp.base_pb, 0), COALESCE(aq.approved_pb, 0))
			ORDER BY qs.datetime DESC`,
			[id]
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
		const evId = parsePositiveInt(eventId, 'event id');
		const qsId = parsePositiveInt(qualScoreId, 'qual score id');
		const flag = Boolean(approved);
		const action = flag ? 'pb_approved' : 'pb_ignored';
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
			[evId, qsId, flag, action]
		);
		return res.rows[0] || null;
	}

	async approveAllPendingPBs(eventId) {
		const id = parsePositiveInt(eventId, 'event id');
		const pending = await this.getPendingPBs(id);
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
			[id, ids]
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
				parsePositiveInt(eventId, 'event id'),
				roundName,
				stationUserId,
				scoreId,
				participantId,
				displayName || '',
				pbApproved ? true : null,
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
		const evId = parsePositiveInt(eventId, 'event id');
		const pId = parsePositiveInt(playerId, 'player id');
		const stId =
			stationId === null || stationId === ''
				? null
				: parsePositiveInt(stationId, 'station id');
		if (stId !== null && (stId < 1 || stId > 32)) {
			throw new HttpError(400, 'Invalid station id');
		}
		const cleanScore = parseOptionalInt(score, 'score', { min: 0 });
		if (cleanScore === null || cleanScore === undefined) {
			throw new HttpError(400, 'Score is required');
		}
		const cleanStartLevel =
			parseOptionalInt(startLevel, 'start_level', { min: 0 }) ?? 18;
		const cleanEndLevel =
			parseOptionalInt(endLevel, 'end_level', { min: 0 }) ?? cleanStartLevel;
		const cleanLines = parseOptionalInt(lines, 'lines', { min: 0 }) ?? 0;

		const reason = String(notes || '').trim() || 'Manual entry';
		const audit = [
			{
				at: new Date().toISOString(),
				action: 'manual_create',
				next: {
					score: cleanScore,
					start_level: cleanStartLevel,
					end_level: cleanEndLevel,
					lines: cleanLines,
				},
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
				evId,
				roundName,
				stId,
				pId,
				displayName,
				cleanScore,
				cleanStartLevel,
				cleanEndLevel,
				cleanLines,
				pbApproved ? true : null,
				reason,
				JSON.stringify(audit),
			]
		);

		return this.getQualScoreById(evId, res.rows[0].id);
	}

	async attachStationScores(
		eventId,
		eventSlug,
		items = [],
		reason = 'Recovered unlinked station score',
		{ pbApproved = false } = {}
	) {
		const evId = parsePositiveInt(eventId, 'event id');
		const attached = [];
		for (const item of items) {
			const scoreId = parsePositiveInt(item.score_id, 'score_id');
			const playerId = parsePositiveInt(item.player_id, 'player_id');
			const scoreRes = await this.pool.query(
				`SELECT id, player_id, score, start_level, end_level, lines
				FROM scores WHERE id = $1`,
				[scoreId]
			);
			const s = scoreRes.rows[0];
			if (!s) continue;

			const playerRes = await this.pool.query(
				`SELECT u.id, u.display_name
				FROM users u
				JOIN event_players ep ON ep.user_id = u.id AND ep.event_id = $2
				WHERE u.id = $1 AND u.id > 32`,
				[playerId, evId]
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
				(event, event_id, round_name, player_id, score_id, on_behalf_of_user_id, display_name, status, source, pb_approved, notes, audit_log, updated_at)
				VALUES
				($1, $2, $3, $4, $5, $6, $7, 'valid', 'attached', $8, $9, $10::jsonb, NOW())
				ON CONFLICT (event_id, score_id) WHERE event_id IS NOT NULL AND score_id IS NOT NULL
				DO NOTHING
				RETURNING id`,
				[
					eventSlug,
					evId,
					item.round_name || '',
					s.player_id,
					s.id,
					p.id,
					p.display_name || '',
					pbApproved ? true : null,
					String(reason || '').trim(),
					JSON.stringify(audit),
				]
			);
			if (ins.rows[0]) {
				attached.push(await this.getQualScoreById(evId, ins.rows[0].id));
			}
		}
		return attached;
	}

	async getQualScoreById(eventId, qualScoreId) {
		const evId = parsePositiveInt(eventId, 'event id');
		const qsId = parsePositiveInt(qualScoreId, 'qual score id');
		const rows = await this.listQualScores(evId, { qualScoreId: qsId });
		return rows[0] || null;
	}

	async listQualScores(eventId, filters = {}) {
		const evId = parsePositiveInt(eventId, 'event id');
		const params = [evId];
		const conditions = ['qs.event_id = $1'];

		if (filters.qualScoreId) {
			params.push(parsePositiveInt(filters.qualScoreId, 'qual score id'));
			conditions.push(`qs.id = $${params.length}`);
		}
		if (filters.status) {
			params.push(filters.status);
			conditions.push(`qs.status = $${params.length}`);
		}
		if (filters.playerId) {
			params.push(parsePositiveInt(filters.playerId, 'player id'));
			conditions.push(`qs.on_behalf_of_user_id = $${params.length}`);
		}
		if (filters.stationId) {
			params.push(parsePositiveInt(filters.stationId, 'station id'));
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
		const evId = parsePositiveInt(eventId, 'event id');
		const qsId = parsePositiveInt(qualScoreId, 'qual score id');
		const existing = await this.getQualScoreById(evId, qsId);
		if (!existing) return null;

		const reason =
			String(patch.reason || patch.notes || '').trim() || 'Updated by operator';
		const prev = {};
		const next = {};
		const setClauses = ['updated_at = NOW()'];
		const values = [evId, qsId];

		const apply = (col, val, prevVal) => {
			if (val === undefined) return;
			prev[col] = prevVal;
			next[col] = val;
			values.push(val);
			setClauses.push(`${col} = $${values.length}`);
		};

		if (patch.status !== undefined) {
			if (!['valid', 'voided', 'practice'].includes(patch.status)) {
				throw new HttpError(400, `Invalid qual score status: ${patch.status}`);
			}
			apply('status', patch.status, existing.status);
		}
		if (patch.score_override !== undefined) {
			apply(
				'score_override',
				parseOptionalInt(patch.score_override, 'score_override', { min: 0 }),
				existing.score_override
			);
		}
		if (patch.start_level_override !== undefined) {
			apply(
				'start_level_override',
				parseOptionalInt(patch.start_level_override, 'start_level_override', {
					min: 0,
				}),
				existing.start_level_override
			);
		}
		if (patch.end_level_override !== undefined) {
			apply(
				'end_level_override',
				parseOptionalInt(patch.end_level_override, 'end_level_override', {
					min: 0,
				}),
				existing.end_level_override
			);
		}
		if (patch.lines_override !== undefined) {
			apply(
				'lines_override',
				parseOptionalInt(patch.lines_override, 'lines_override', { min: 0 }),
				existing.lines_override
			);
		}
		if (patch.on_behalf_of_user_id !== undefined) {
			const newPlayerId = parsePositiveInt(
				patch.on_behalf_of_user_id,
				'player id'
			);
			const playerRes = await this.pool.query(
				`SELECT u.id, u.display_name
				FROM users u
				JOIN event_players ep ON ep.user_id = u.id AND ep.event_id = $2
				WHERE u.id = $1 AND u.id > 32`,
				[newPlayerId, evId]
			);
			const newPlayer = playerRes.rows[0];
			if (!newPlayer) {
				throw new HttpError(400, 'Player is not enrolled in this event');
			}
			apply(
				'on_behalf_of_user_id',
				newPlayer.id,
				existing.on_behalf_of_user_id
			);
			apply('display_name', newPlayer.display_name, existing.display_name);
		}
		if (
			existing.pb_approved === false &&
			(patch.score_override !== undefined ||
				patch.start_level_override !== undefined)
		) {
			apply('pb_approved', null, existing.pb_approved);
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

		return this.getQualScoreById(evId, qsId);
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
		const evId = parsePositiveInt(eventId, 'event id');
		const mins = Math.max(5, Math.min(24 * 60, Number(sinceMinutes) || 120));
		const params = [evId, mins];
		let stationFilter = 's.player_id BETWEEN 1 AND 32';
		if (stationId) {
			params.push(parsePositiveInt(stationId, 'station id'));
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
