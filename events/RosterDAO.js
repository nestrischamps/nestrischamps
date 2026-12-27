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

function formatPlayerRow(row) {
	return {
		...row,
		display_name: row.display_name?.replace(/^\d+\.\s+/, '') || '',
		dob: row.dob ? new Date(row.dob).toISOString().slice(0, 10) : '',
		pb18: row.pb18 ? Number(row.pb18) : null,
		pb19: row.pb19 ? Number(row.pb19) : null,
		pb29: row.pb29 ? Number(row.pb29) : null,
	};
}

export class RosterDAO {
	constructor(pool = dbPool) {
		this.pool = pool;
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

		return res.rows.map(formatPlayerRow);
	}

	async getPlayerById(id) {
		const playerId = parsePositiveInt(id, 'player id');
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
			[playerId]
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

	async createPlayer(data = {}) {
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

		let res;
		try {
			res = await this.pool.query(
				`INSERT INTO users
				(external_id, login, secret, seed, display_name, full_name, pronouns, profile_image_url, dob, country_code, city, description, interests, style, controller, rival, rival_reason, elo_rank, elo_rating, created_at, last_login_at)
				VALUES
				($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, NOW(), NOW())
				RETURNING id`,
				[
					externalId,
					login,
					ulid(),
					seed,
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
		} catch (err) {
			if (err?.code === '23505') {
				throw new HttpError(409, 'Login is already taken', { cause: err });
			}
			throw err;
		}

		const id = res.rows[0].id;
		for (const [level, score] of Object.entries(pbs)) {
			await ScoreDAO.setPB(
				{ id },
				{ start_level: Number(level), end_level: Number(level), score }
			);
		}

		return this.getPlayerById(id);
	}

	async updatePlayer(id, patch = {}) {
		const playerId = parsePositiveInt(id, 'player id');
		const existing = await this.getPlayerById(playerId);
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
			seed: nextSeed,
			elo_rank: nextEloRank === null ? 0 : nextEloRank,
			elo_rating: nextEloRating === null ? 0 : nextEloRating,
		};

		const setClauses = ['last_login_at = NOW()'];
		const values = [playerId];
		for (const [col, val] of Object.entries(allowed)) {
			if (val === undefined) continue;
			values.push(val);
			setClauses.push(`${col} = $${values.length}`);
		}

		let updatedRow;
		try {
			const res = await this.pool.query(
				`UPDATE users SET ${setClauses.join(', ')} WHERE id = $1 RETURNING *`,
				values
			);
			updatedRow = res.rows[0];
		} catch (err) {
			if (err?.code === '23505') {
				throw new HttpError(409, 'Login is already taken', { cause: err });
			}
			throw err;
		}

		for (const [levelStr, pb] of Object.entries(pbUpdates)) {
			const level = Number(levelStr);
			if (pb === null || pb === 0) {
				await ScoreDAO.clearManualPB({ id: playerId }, level);
			} else if (pb > 0) {
				await ScoreDAO.setPB(
					{ id: playerId },
					{ start_level: level, end_level: level, score: pb }
				);
			}
		}

		if (updatedRow) {
			UserDAO.syncCachedUser(updatedRow, existing.login);
		}

		return this.getPlayerById(playerId);
	}

	async applySeeds(seedAssignments = []) {
		const client = await this.pool.connect();
		const updatedIds = [];
		try {
			await client.query('BEGIN');
			for (const { player_id, seed } of seedAssignments) {
				if (!player_id) continue;
				const parsedId = parsePositiveInt(player_id, 'player_id');
				const parsedSeed = parseOptionalInt(seed, 'seed', { min: 1 }) ?? null;
				const res = await client.query(
					`UPDATE users SET seed = $2 WHERE id = $1 AND id > 32`,
					[parsedId, parsedSeed]
				);
				if (res.rowCount > 0) {
					updatedIds.push(parsedId);
				}
			}
			await client.query('COMMIT');
		} catch (err) {
			await client.query('ROLLBACK');
			throw err;
		} finally {
			client.release();
		}

		await this.syncUsersByIds(updatedIds);
		return { updated: updatedIds.length, updatedIds };
	}
}

export default RosterDAO;
