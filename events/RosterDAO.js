import { ulid } from 'ulid';
import dbPool from '../modules/db.js';
import ScoreDAO from '../daos/ScoreDAO.js';
import UserDAO from '../daos/UserDAO.js';
import { truncateUserField, USERS_VARCHAR_LIMITS } from './CsvImporter.js';
import {
	HttpError,
	parsePositiveInt,
	parseOptionalInt,
	parseOptionalFloat,
} from './httpError.js';

export const VALID_STYLES = ['das', 'tap', 'roll', 'hybrid'];
export const VALID_CONTROLLERS = [
	'nes',
	'goofy-foot',
	'hyperkin-cadet',
	'padless',
	'keyboard',
	'other',
];

const DEFAULT_EVENT_SLUG = 'default';
const DEFAULT_EVENT_NAME = 'Default Event';

function slugify(value) {
	return String(value || '')
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+/, '')
		.replace(/-+$/, '')
		.slice(0, 120);
}

function generatePlaceholderLogin(seedText = '') {
	const base = slugify(seedText).replace(/-/g, '_').slice(0, 18) || 'player';
	return `__user_${base}_${ulid().slice(-6).toLowerCase()}`.slice(
		0,
		USERS_VARCHAR_LIMITS.login
	);
}

function formatLocalDate(val) {
	if (!val) return '';
	if (val instanceof Date) {
		if (Number.isNaN(val.getTime())) return '';
		const y = String(val.getFullYear()).padStart(4, '0');
		const m = String(val.getMonth() + 1).padStart(2, '0');
		const d = String(val.getDate()).padStart(2, '0');
		return `${y}-${m}-${d}`;
	}
	const str = String(val).trim();
	const match = str.match(/^(\d{4}-\d{2}-\d{2})/);
	return match ? match[1] : str;
}

function formatPlayerRow(row) {
	return {
		...row,
		external_id: row.external_id ?? null,
		seed: row.seed ?? null,
		display_name: row.display_name?.replace(/^\d+\.\s+/, '') || '',
		dob: formatLocalDate(row.dob),
		pb18: row.pb18 ? Number(row.pb18) : null,
		pb19: row.pb19 ? Number(row.pb19) : null,
		pb29: row.pb29 ? Number(row.pb29) : null,
	};
}

function mapUniqueViolation(err) {
	const constraint = String(err?.constraint || '');
	if (constraint === 'idx_event_players_external_id') {
		return new HttpError(409, 'External ID is already used in this event', {
			cause: err,
		});
	}
	if (constraint.includes('slug')) {
		return new HttpError(409, 'Event slug is already taken', { cause: err });
	}
	return new HttpError(409, 'Login is already taken', { cause: err });
}

async function safeRollback(client) {
	try {
		await client.query('ROLLBACK');
	} catch (_rbErr) {
		// ignore rollback failure so original error propagates
	}
}

export class RosterDAO {
	constructor(pool = dbPool) {
		this.pool = pool;
	}

	async listEvents(dbClient = this.pool) {
		const res = await dbClient.query(
			`SELECT id, slug, name, status, config, created_at, updated_at
			FROM events
			ORDER BY (status = 'active') DESC, updated_at DESC, id DESC`
		);
		return res.rows;
	}

	async createEvent({ name, slug, activate = true } = {}) {
		const cleanName = String(name || '')
			.trim()
			.slice(0, 255);
		if (!cleanName) {
			throw new HttpError(400, 'Event name is required');
		}
		const cleanSlug =
			slugify(slug || cleanName) || `event-${ulid().slice(-6).toLowerCase()}`;
		const client =
			typeof this.pool.connect === 'function'
				? await this.pool.connect()
				: this.pool;
		const manageClient = client !== this.pool;
		try {
			await client.query('BEGIN');
			if (activate) {
				await client.query(
					`UPDATE events SET status = 'paused', updated_at = NOW() WHERE status = 'active'`
				);
			}
			const res = await client.query(
				`INSERT INTO events (slug, name, status, config, created_at, updated_at)
				VALUES ($1, $2, $3, '{}'::jsonb, NOW(), NOW())
				RETURNING id, slug, name, status, config, created_at, updated_at`,
				[cleanSlug, cleanName, activate ? 'active' : 'draft']
			);
			await client.query('COMMIT');
			return res.rows[0];
		} catch (err) {
			await safeRollback(client);
			if (err?.code === '23505') {
				throw mapUniqueViolation(err);
			}
			throw err;
		} finally {
			if (manageClient && typeof client.release === 'function') {
				client.release();
			}
		}
	}

	async activateEvent(id) {
		const eventId = parsePositiveInt(id, 'event id');
		const client =
			typeof this.pool.connect === 'function'
				? await this.pool.connect()
				: this.pool;
		const manageClient = client !== this.pool;
		try {
			await client.query('BEGIN');
			const exists = await client.query(
				`SELECT id FROM events WHERE id = $1 LIMIT 1`,
				[eventId]
			);
			if (!exists.rows[0]) {
				await client.query('COMMIT');
				return null;
			}
			await client.query(
				`UPDATE events SET status = 'paused', updated_at = NOW()
				WHERE status = 'active' AND id <> $1`,
				[eventId]
			);
			const res = await client.query(
				`UPDATE events SET status = 'active', updated_at = NOW()
				WHERE id = $1
				RETURNING id, slug, name, status, config, created_at, updated_at`,
				[eventId]
			);
			await client.query('COMMIT');
			return res.rows[0] || null;
		} catch (err) {
			await safeRollback(client);
			throw err;
		} finally {
			if (manageClient && typeof client.release === 'function') {
				client.release();
			}
		}
	}

	async ensureDefaultEvent(dbClient = this.pool) {
		const activeRes = await dbClient.query(
			`SELECT id, slug, name, status, config, created_at, updated_at
			FROM events
			WHERE status = 'active'
			LIMIT 1`
		);
		if (activeRes.rows[0]) {
			return activeRes.rows[0];
		}

		const anyRes = await dbClient.query(
			`SELECT id, slug, name, status, config, created_at, updated_at
			FROM events
			ORDER BY created_at ASC
			LIMIT 1`
		);
		if (anyRes.rows[0]) {
			return anyRes.rows[0];
		}

		const inserted = await dbClient.query(
			`INSERT INTO events (slug, name, status, config, created_at, updated_at)
			VALUES ($1, $2, 'active', '{}'::jsonb, NOW(), NOW())
			ON CONFLICT DO NOTHING
			RETURNING id, slug, name, status, config, created_at, updated_at`,
			[DEFAULT_EVENT_SLUG, DEFAULT_EVENT_NAME]
		);
		if (inserted.rows[0]) {
			return inserted.rows[0];
		}

		const retryActive = await dbClient.query(
			`SELECT id, slug, name, status, config, created_at, updated_at
			FROM events
			WHERE status = 'active'
			LIMIT 1`
		);
		if (retryActive.rows[0]) {
			return retryActive.rows[0];
		}

		const retry = await dbClient.query(
			`SELECT id, slug, name, status, config, created_at, updated_at
			FROM events
			WHERE slug = $1
			LIMIT 1`,
			[DEFAULT_EVENT_SLUG]
		);
		return retry.rows[0];
	}

	async listGlobalUserMatchKeys() {
		const res = await this.pool.query(
			`SELECT id, login, full_name FROM users WHERE id > 32`
		);
		return res.rows;
	}

	async _resolveEventId(eventId, dbClient = this.pool) {
		if (eventId !== null && eventId !== undefined && eventId !== '') {
			return parsePositiveInt(eventId, 'event id');
		}
		const ev = await this.ensureDefaultEvent(dbClient);
		return parsePositiveInt(ev.id, 'event id');
	}

	async listPlayers(search = '', eventId = null) {
		let resolvedEventId;
		if (eventId !== null && eventId !== undefined && eventId !== '') {
			resolvedEventId = parsePositiveInt(eventId, 'event id');
		} else {
			const ev = await this.ensureDefaultEvent();
			if (!ev) return [];
			resolvedEventId = parsePositiveInt(ev.id, 'event id');
		}

		const q = String(search || '').trim();
		const params = [resolvedEventId];
		let where = 'ep.event_id = $1 AND u.id > 32';
		if (q) {
			params.push(`%${q}%`);
			where += ` AND (u.display_name ILIKE $2 OR u.full_name ILIKE $2 OR u.login ILIKE $2 OR u.country_code ILIKE $2)`;
		}

		const res = await this.pool.query(
			`SELECT
				u.id, ep.external_id, u.login, ep.seed, u.display_name, u.full_name,
				u.pronouns, u.profile_image_url, u.dob, u.country_code, u.city,
				u.description, u.interests, u.style, u.controller,
				u.rival, u.rival_reason, u.elo_rank, u.elo_rating,
				MAX(CASE WHEN s.start_level = 18 THEN s.score END) AS pb18,
				MAX(CASE WHEN s.start_level = 19 THEN s.score END) AS pb19,
				MAX(CASE WHEN s.start_level = 29 THEN s.score END) AS pb29
			FROM event_players ep
			JOIN users u ON u.id = ep.user_id
			LEFT JOIN scores s ON s.player_id = u.id AND s.start_level IN (18, 19, 29)
			WHERE ${where}
			GROUP BY u.id, ep.external_id, ep.seed
			ORDER BY LOWER(COALESCE(NULLIF(u.display_name, ''), u.login)) ASC`,
			params
		);

		return res.rows.map(formatPlayerRow);
	}

	async getPlayerById(id, eventId = null, { requireMembership = false } = {}) {
		const playerId = parsePositiveInt(id, 'player id');
		let resolvedEventId;
		if (eventId !== null && eventId !== undefined && eventId !== '') {
			resolvedEventId = parsePositiveInt(eventId, 'event id');
		} else {
			const ev = await this.ensureDefaultEvent();
			resolvedEventId = ev ? parsePositiveInt(ev.id, 'event id') : null;
		}

		const joinClause = requireMembership
			? 'JOIN event_players ep ON ep.user_id = u.id AND ep.event_id = $2'
			: 'LEFT JOIN event_players ep ON ep.user_id = u.id AND ep.event_id = $2';

		const res = await this.pool.query(
			`SELECT
				u.id, ep.external_id, u.login, ep.seed, u.display_name, u.full_name,
				u.pronouns, u.profile_image_url, u.dob, u.country_code, u.city,
				u.description, u.interests, u.style, u.controller,
				u.rival, u.rival_reason, u.elo_rank, u.elo_rating,
				MAX(CASE WHEN s.start_level = 18 THEN s.score END) AS pb18,
				MAX(CASE WHEN s.start_level = 19 THEN s.score END) AS pb19,
				MAX(CASE WHEN s.start_level = 29 THEN s.score END) AS pb29
			FROM users u
			${joinClause}
			LEFT JOIN scores s ON s.player_id = u.id AND s.start_level IN (18, 19, 29)
			WHERE u.id = $1
			GROUP BY u.id, ep.external_id, ep.seed`,
			[playerId, resolvedEventId]
		);
		const row = res.rows[0];
		return row ? formatPlayerRow(row) : null;
	}

	async syncUsersByIds(ids = []) {
		const cleanIds = [
			...new Set(
				ids
					.map(id => Number(id))
					.filter(id => Number.isSafeInteger(id) && id > 0)
			),
		];
		if (!cleanIds.length) return;
		const res = await this.pool.query(
			`SELECT u.*, (
				SELECT ui.login
				FROM user_identities ui
				WHERE ui.user_id = u.id AND ui.provider = 'twitch'
				ORDER BY ui.last_login_at DESC
				LIMIT 1
			) AS twitch_login
			FROM users u
			WHERE u.id = ANY($1::bigint[])`,
			[cleanIds]
		);
		for (const row of res.rows) {
			UserDAO.syncCachedUser(row);
		}
	}

	async createPlayer(data = {}, eventId = null) {
		const displayName = truncateUserField('display_name', data.display_name);
		if (!displayName) {
			throw new HttpError(400, 'Display name is required');
		}
		const rawLogin = truncateUserField('login', data.login);
		const login = rawLogin || generatePlaceholderLogin(displayName);
		const externalId = truncateUserField(
			'external_id',
			data.external_id ||
				`manual:${slugify(login || displayName)}:${ulid().slice(-6).toLowerCase()}`
		);
		const seed = parseOptionalInt(data.seed, 'seed', { min: 1 }) ?? null;
		const eloRank =
			parseOptionalInt(data.elo_rank, 'elo_rank', { min: 0 }) ?? 0;
		const eloRating = parseOptionalFloat(data.elo_rating, 'elo_rating') ?? 0;
		const pbs = {};
		for (const level of [18, 19, 29]) {
			const val = parseOptionalInt(data[`pb${level}`], `pb${level}`, {
				min: 0,
			});
			if (val !== undefined && val !== null && val > 0) {
				pbs[level] = val;
			}
		}

		const client =
			typeof this.pool.connect === 'function'
				? await this.pool.connect()
				: this.pool;
		const manageClient = client !== this.pool;
		let resolvedEventId;
		let userId;

		try {
			await client.query('BEGIN');
			resolvedEventId = await this._resolveEventId(eventId, client);

			const res = await client.query(
				`INSERT INTO users
				(login, secret, display_name, full_name, pronouns, profile_image_url, dob, country_code, city, description, interests, style, controller, rival, rival_reason, elo_rank, elo_rating, created_at, last_login_at)
				VALUES
				($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, NOW(), NOW())
				RETURNING id`,
				[
					login,
					ulid(),
					displayName,
					truncateUserField('full_name', data.full_name),
					truncateUserField('pronouns', data.pronouns),
					String(data.profile_image_url || '')
						.trim()
						.slice(0, 255),
					data.dob || null,
					truncateUserField('country_code', data.country_code).toUpperCase() ||
						'US',
					truncateUserField('city', data.city),
					String(data.description || '').trim(),
					truncateUserField('interests', data.interests),
					VALID_STYLES.includes(data.style) ? data.style : 'das',
					VALID_CONTROLLERS.includes(data.controller)
						? data.controller
						: 'other',
					truncateUserField('rival', data.rival),
					truncateUserField('rival_reason', data.rival_reason),
					eloRank,
					eloRating,
				]
			);

			userId = res.rows[0].id;

			await client.query(
				`INSERT INTO event_players (event_id, user_id, seed, external_id, created_at, updated_at)
				VALUES ($1, $2, $3, $4, NOW(), NOW())`,
				[resolvedEventId, userId, seed, externalId]
			);

			for (const [level, score] of Object.entries(pbs)) {
				await ScoreDAO.setPB(
					{ id: userId },
					{ start_level: Number(level), end_level: Number(level), score },
					client
				);
			}

			await client.query('COMMIT');
		} catch (err) {
			await safeRollback(client);
			if (err?.code === '23505') {
				throw mapUniqueViolation(err);
			}
			throw err;
		} finally {
			if (manageClient && typeof client.release === 'function') {
				client.release();
			}
		}

		return this.getPlayerById(userId, resolvedEventId);
	}

	async updatePlayer(id, patch = {}, eventId = null) {
		const playerId = parsePositiveInt(id, 'player id');
		if (playerId <= 32) {
			throw new HttpError(400, 'Cannot edit local station accounts');
		}
		const resolvedEventId = await this._resolveEventId(eventId);
		const existing = await this.getPlayerById(playerId, resolvedEventId, {
			requireMembership: true,
		});
		if (!existing) return null;

		let nextLogin;
		if (patch.login !== undefined) {
			const trimmed = truncateUserField('login', patch.login);
			nextLogin =
				trimmed ||
				(existing.login?.startsWith('__user_')
					? existing.login
					: generatePlaceholderLogin(
							patch.display_name || existing.display_name
						));
		}

		const nextSeed = parseOptionalInt(patch.seed, 'seed', { min: 1 });
		const nextEloRank = parseOptionalInt(patch.elo_rank, 'elo_rank', {
			min: 0,
		});
		const nextEloRating = parseOptionalFloat(patch.elo_rating, 'elo_rating');

		const pbUpdates = {};
		for (const level of [18, 19, 29]) {
			const key = `pb${level}`;
			if (Object.prototype.hasOwnProperty.call(patch, key)) {
				pbUpdates[level] = parseOptionalInt(patch[key], key, { min: 0 });
			}
		}

		let nextDisplayName;
		if (patch.display_name !== undefined) {
			nextDisplayName = truncateUserField('display_name', patch.display_name);
			if (!nextDisplayName) {
				throw new HttpError(400, 'Display name is required');
			}
		}

		const allowed = {
			display_name: nextDisplayName,
			full_name:
				patch.full_name !== undefined
					? truncateUserField('full_name', patch.full_name)
					: undefined,
			login: nextLogin,
			pronouns:
				patch.pronouns !== undefined
					? truncateUserField('pronouns', patch.pronouns)
					: undefined,
			profile_image_url:
				patch.profile_image_url !== undefined
					? String(patch.profile_image_url || '')
							.trim()
							.slice(0, 255)
					: undefined,
			country_code:
				patch.country_code !== undefined
					? truncateUserField('country_code', patch.country_code).toUpperCase()
					: undefined,
			city:
				patch.city !== undefined
					? truncateUserField('city', patch.city)
					: undefined,
			dob: patch.dob === '' ? null : patch.dob,
			description:
				patch.description !== undefined
					? String(patch.description || '').trim()
					: undefined,
			interests:
				patch.interests !== undefined
					? truncateUserField('interests', patch.interests)
					: undefined,
			style:
				patch.style !== undefined && VALID_STYLES.includes(patch.style)
					? patch.style
					: undefined,
			controller:
				patch.controller !== undefined &&
				VALID_CONTROLLERS.includes(patch.controller)
					? patch.controller
					: undefined,
			rival:
				patch.rival !== undefined
					? truncateUserField('rival', patch.rival)
					: undefined,
			rival_reason:
				patch.rival_reason !== undefined
					? truncateUserField('rival_reason', patch.rival_reason)
					: undefined,
			elo_rank: nextEloRank === null ? 0 : nextEloRank,
			elo_rating: nextEloRating === null ? 0 : nextEloRating,
		};

		const setClauses = [];
		const values = [playerId];
		for (const [col, val] of Object.entries(allowed)) {
			if (val === undefined) continue;
			values.push(val);
			setClauses.push(`${col} = $${values.length}`);
		}

		const client =
			typeof this.pool.connect === 'function'
				? await this.pool.connect()
				: this.pool;
		const manageClient = client !== this.pool;
		let updatedRow;

		try {
			await client.query('BEGIN');

			if (setClauses.length > 0) {
				const res = await client.query(
					`UPDATE users SET ${setClauses.join(', ')} WHERE id = $1 RETURNING *`,
					values
				);
				updatedRow = res.rows[0];
			}

			if (nextSeed !== undefined) {
				await client.query(
					`UPDATE event_players
					SET seed = $3, updated_at = NOW()
					WHERE event_id = $1 AND user_id = $2`,
					[resolvedEventId, playerId, nextSeed]
				);
			}

			for (const [levelStr, pb] of Object.entries(pbUpdates)) {
				const level = Number(levelStr);
				if (pb === null || pb === 0) {
					await ScoreDAO.clearManualPB({ id: playerId }, level, {}, client);
				} else if (pb > 0) {
					await ScoreDAO.setPB(
						{ id: playerId },
						{ start_level: level, end_level: level, score: pb },
						client
					);
				}
			}

			await client.query('COMMIT');
		} catch (err) {
			await safeRollback(client);
			if (err?.code === '23505') {
				throw mapUniqueViolation(err);
			}
			throw err;
		} finally {
			if (manageClient && typeof client.release === 'function') {
				client.release();
			}
		}

		if (updatedRow) {
			UserDAO.syncCachedUser(updatedRow, existing.login);
		}

		return this.getPlayerById(playerId, resolvedEventId);
	}

	async applySeeds(
		seedAssignments = [],
		eventId = null,
		{ clearOthers = false } = {}
	) {
		const client = await this.pool.connect();
		const updatedIds = [];
		try {
			await client.query('BEGIN');
			const resolvedEventId = await this._resolveEventId(eventId, client);
			for (const { player_id, seed } of seedAssignments) {
				if (!player_id) continue;
				const parsedId = parsePositiveInt(player_id, 'player_id');
				if (parsedId <= 32) continue;
				const parsedSeed = parseOptionalInt(seed, 'seed', { min: 1 }) ?? null;
				const res = await client.query(
					`UPDATE event_players
					SET seed = $3, updated_at = NOW()
					WHERE event_id = $1 AND user_id = $2`,
					[resolvedEventId, parsedId, parsedSeed]
				);
				if (res.rowCount > 0) {
					updatedIds.push(parsedId);
				}
			}
			if (clearOthers) {
				const cleared =
					updatedIds.length > 0
						? await client.query(
								`UPDATE event_players
								SET seed = NULL, updated_at = NOW()
								WHERE event_id = $1 AND seed IS NOT NULL AND NOT (user_id = ANY($2::bigint[]))
								RETURNING user_id`,
								[resolvedEventId, updatedIds]
							)
						: await client.query(
								`UPDATE event_players
								SET seed = NULL, updated_at = NOW()
								WHERE event_id = $1 AND seed IS NOT NULL
								RETURNING user_id`,
								[resolvedEventId]
							);
				for (const row of cleared.rows || []) {
					updatedIds.push(row.user_id);
				}
			}
			await client.query('COMMIT');
		} catch (err) {
			await safeRollback(client);
			throw err;
		} finally {
			client.release();
		}

		return { updated: updatedIds.length, updatedIds };
	}
}

export default RosterDAO;
