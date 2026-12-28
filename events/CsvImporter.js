import { parse } from 'csv-parse/sync';
import { ulid } from 'ulid';
import ScoreDAO from '../daos/ScoreDAO.js';

export const USERS_VARCHAR_LIMITS = {
	login: 40,
	external_id: 128,
	display_name: 255,
	full_name: 255,
	pronouns: 128,
	country_code: 2,
	city: 100,
	rival: 128,
	rival_reason: 300,
	interests: 300,
};

export function truncateUserField(field, value) {
	if (value === null || value === undefined) return '';
	const str = String(value).trim();
	const limit = USERS_VARCHAR_LIMITS[field];
	return limit ? str.slice(0, limit) : str;
}

export const POSITIONAL_CSV_FIELDS = [
	'seed',
	'display_name',
	'full_name',
	'twitch',
	'country',
	'state',
	'age',
	'job',
	'achievements',
	'num_maxouts',
	'style',
	'pb18',
	'pb19',
	'pb29',
	'rival',
	'interest1',
	'interest2',
	'interest3',
	'interest4',
	'pronouns',
	'controller',
];

const HEADER_ALIASES = {
	external_id: ['externalid', 'extid', 'registrationid', 'regid', 'playerid'],
	seed: ['seed'],
	display_name: ['displayname', 'shortname', 'tag', 'handle', 'name'],
	full_name: ['fullname', 'realname'],
	twitch: [
		'twitch',
		'twitchstream',
		'twitchchannel',
		'twitchhandle',
		'twitchid',
		'twitchurl',
		'twitchlogin',
		'twitchusername',
		'stream',
		'login',
		'username',
	],
	country: ['country', 'countrycode'],
	state: ['state', 'statecode', 'city', 'region'],
	age: ['age'],
	job: ['job', 'profession', 'occupation'],
	achievements: ['achievements', 'achievement'],
	num_maxouts: [
		'numofmaxouts',
		'nummaxouts',
		'numberofmaxouts',
		'ofmax',
		'ofmaxouts',
		'maxouts',
		'maxout',
		'maxes',
		'maxoutcount',
		'nummax',
	],
	style: ['style', 'playstyle'],
	pb18: ['18pb', 'pb18', 'level18pb', 'lvl18pb'],
	pb19: ['19pb', 'pb19', 'level19pb', 'lvl19pb'],
	pb29: ['29pb', 'pb29', 'level29pb', 'lvl29pb'],
	rival: ['rival'],
	interest1: ['interests1', 'interest1'],
	interest2: ['interests2', 'interest2'],
	interest3: ['interests3', 'interest3'],
	interest4: ['interests4', 'interest4'],
	pronouns: ['pronouns'],
	controller: ['controller'],
};

export const IMPORTABLE_FIELDS = Object.keys(HEADER_ALIASES);

function cleanTwitchLogin(raw) {
	return String(raw || '')
		.trim()
		.replace(/^https?:\/\/(?:www\.)?twitch\.tv\//i, '')
		.split('/')[0]
		.replace(/^@+/, '')
		.replace(/\s+/g, '')
		.slice(0, 40);
}

const NUMERIC_FIELDS = ['seed', 'pb18', 'pb19', 'pb29', 'num_maxouts', 'age'];

function normalizeHeader(value) {
	return String(value || '')
		.toLowerCase()
		.replace(/[^a-z0-9]/g, '');
}

function normalizeKeyPart(value) {
	return String(value || '')
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9_-]+/g, '_')
		.replace(/^_+/, '')
		.replace(/_+$/, '');
}

function getStyle(entry) {
	if (/hybrid/i.test(entry)) return 'hybrid';
	if (/das/i.test(entry)) return 'das';
	if (/tap/i.test(entry)) return 'tap';
	if (/roll/i.test(entry)) return 'roll';
	return 'das';
}

function getController(entry) {
	if (/goof/i.test(entry)) return 'goofy-foot';
	if (/hyperkin|cadet/i.test(entry)) return 'hyperkin-cadet';
	if (/padless/i.test(entry)) return 'padless';
	if (/keyb/i.test(entry)) return 'keyboard';
	if (/nes|original|standard|oem|stock/i.test(entry)) return 'nes';
	return 'other';
}

function getUsefulEntry(entry) {
	const trimmed = String(entry || '').trim();
	if (!trimmed) return '';
	if (/^(no|n\/?a)$/i.test(trimmed)) return '';
	return trimmed;
}

function getMaxouts(num) {
	const trimmed = String(num || '').trim();
	if (!trimmed || trimmed === '0') return '';
	if (trimmed === '1') return '1 maxout';
	return `${trimmed} maxouts`;
}

export function getRivalAndReason(entry) {
	const trimmed = String(entry || '').trim();
	if (!trimmed) return { rival: '', reason: '' };

	const regex = /^(.+?)(?:\s*([,;(.!\r\n\t]|because|cause|but)\s*)(.+)$/is;
	const match = trimmed.match(regex);
	if (!match) return { rival: trimmed, reason: '' };

	const rival = match[1].trim();
	const delimiter = match[2];
	const reason = /^[a-z]/i.test(delimiter)
		? `${delimiter} ${match[3].trim()}`
		: match[3].trim();

	return { rival, reason };
}

function buildHeaderMap(headerRow) {
	const map = {};
	const normalizedHeaders = headerRow.map(normalizeHeader);
	let matched = 0;

	for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
		const idx = normalizedHeaders.findIndex(h => aliases.includes(h));
		if (idx !== -1) {
			map[field] = idx;
			matched++;
		}
	}

	if (matched >= 3) {
		return { map, mode: 'header' };
	}

	const positional = {};
	POSITIONAL_CSV_FIELDS.forEach((field, idx) => {
		positional[field] = idx;
	});
	return { map: positional, mode: 'positional' };
}

export function deriveNameKey(csv) {
	const full = normalizeKeyPart(csv.full_name);
	const display = normalizeKeyPart(csv.display_name);
	if (full || display) {
		return `name:${[full, display].filter(Boolean).join(':')}`;
	}
	return '';
}

export function deriveExternalId(csv) {
	const explicit = normalizeKeyPart(csv.external_id);
	if (explicit) return `ext:${explicit}`;

	const twitch = normalizeKeyPart(cleanTwitchLogin(csv.twitch));
	if (twitch) return `twitch:${twitch}`;

	return deriveNameKey(csv);
}

function parseOptionalInt(raw) {
	const trimmed = String(raw ?? '').trim();
	if (!trimmed) return null;
	const normalized = /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(trimmed)
		? trimmed.replace(/,/g, '')
		: trimmed;
	const num = Number(normalized);
	if (!Number.isFinite(num)) return null;
	return Math.trunc(num);
}

export function parseCsvPlayers(csvText, { columnMap = null } = {}) {
	const records = parse(String(csvText || ''), {
		skip_empty_lines: true,
		relax_column_count: true,
	});

	if (records.length === 0) {
		return {
			players: [],
			errors: [],
			headers: [],
			map_mode: 'empty',
			column_map: {},
			mapped_headers: [],
			unmapped_headers: [],
		};
	}

	const headers = records[0].map(h => String(h || '').trim());
	const detected = columnMap
		? { map: columnMap, mode: 'custom' }
		: buildHeaderMap(headers);
	const mappedIndices = new Set();
	const mapped_headers = [];
	for (const [field, idx] of Object.entries(detected.map)) {
		if (idx === undefined || idx === null || idx < 0 || idx >= headers.length) {
			continue;
		}
		mappedIndices.add(Number(idx));
		mapped_headers.push({ field, index: Number(idx), header: headers[idx] });
	}
	const unmapped_headers = headers
		.map((header, index) => ({ index, header }))
		.filter(h => h.header && !mappedIndices.has(h.index));
	const dataRows = records.slice(1);
	const seenExternalIds = new Map();
	const errors = [];
	const players = [];

	dataRows.forEach((record, index) => {
		const rowNumber = index + 2;
		const csv = {};
		for (const field of Object.keys(HEADER_ALIASES)) {
			const idx = detected.map[field];
			csv[field] =
				idx !== undefined && idx !== null && idx >= 0
					? String(record[idx] ?? '').trim()
					: '';
		}

		// Skip rows that have neither display_name nor full_name nor twitch
		if (!csv.display_name && !csv.full_name && !csv.twitch) {
			return;
		}

		const rowErrors = [];
		for (const field of NUMERIC_FIELDS) {
			const val = csv[field];
			const normalized = /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(val)
				? val.replace(/,/g, '')
				: val;
			if (val && !/^(0|[1-9]\d*(\.\d+)?(E\+\d+)?)$/i.test(normalized)) {
				rowErrors.push(`${field} is not a valid number: [${val}]`);
			}
		}

		if (csv.display_name.length > 11) {
			rowErrors.push(
				`display_name longer than 10 chars (${csv.display_name.length}): [${csv.display_name}]`
			);
		}

		const numMaxouts = parseOptionalInt(csv.num_maxouts);
		if (numMaxouts !== null && numMaxouts > 10000) {
			rowErrors.push(`num_maxouts > 10,000: [${csv.num_maxouts}]`);
		}

		const external_id = deriveExternalId(csv);
		const fallback_external_id = deriveNameKey(csv);
		if (!external_id) {
			rowErrors.push('missing stable key (external_id, twitch, or name)');
		} else if (seenExternalIds.has(external_id)) {
			rowErrors.push(
				`duplicate key "${external_id}" (also on row ${seenExternalIds.get(external_id)})`
			);
		} else {
			seenExternalIds.set(external_id, rowNumber);
		}

		const { rival, reason: rival_reason } = getRivalAndReason(
			getUsefulEntry(csv.rival)
		);
		const age = parseOptionalInt(csv.age);
		let dob = null;
		if (age !== null && age >= 5 && age <= 120) {
			const d = new Date();
			d.setFullYear(d.getFullYear() - age);
			d.setDate(d.getDate() - 1);
			dob = d.toISOString().slice(0, 10);
		}

		const description = [
			getUsefulEntry(csv.job),
			getUsefulEntry(csv.achievements),
			getMaxouts(csv.num_maxouts),
		]
			.filter(Boolean)
			.join('\n');

		const interests = [
			getUsefulEntry(csv.interest1),
			getUsefulEntry(csv.interest2),
			getUsefulEntry(csv.interest3),
			getUsefulEntry(csv.interest4),
		]
			.filter(Boolean)
			.join('\n');

		const ntc = {
			external_id: truncateUserField('external_id', external_id),
			login: truncateUserField('login', cleanTwitchLogin(csv.twitch)),
			seed: parseOptionalInt(csv.seed),
			display_name: truncateUserField(
				'display_name',
				csv.display_name.replace(/^\d+\.\s+/, '') || csv.full_name
			),
			full_name: truncateUserField('full_name', csv.full_name),
			pronouns: truncateUserField('pronouns', csv.pronouns),
			country_code: truncateUserField(
				'country_code',
				(csv.country || '').toUpperCase()
			),
			city: truncateUserField('city', csv.state),
			dob,
			description,
			interests: truncateUserField('interests', interests),
			style: csv.style ? getStyle(csv.style) : '',
			controller: csv.controller ? getController(csv.controller) : '',
			rival: truncateUserField('rival', rival),
			rival_reason: truncateUserField('rival_reason', rival_reason),
			pb18: parseOptionalInt(csv.pb18),
			pb19: parseOptionalInt(csv.pb19),
			pb29: parseOptionalInt(csv.pb29),
		};

		for (const err of rowErrors) {
			errors.push({ row: rowNumber, display_name: ntc.display_name, err });
		}

		players.push({
			row: rowNumber,
			external_id: ntc.external_id,
			fallback_external_id: truncateUserField(
				'external_id',
				fallback_external_id
			),
			csv,
			ntc,
			errors: rowErrors,
		});
	});

	return {
		players,
		errors,
		headers,
		map_mode: detected.mode,
		column_map: detected.map,
		mapped_headers,
		unmapped_headers,
	};
}

const DIFF_FIELDS = [
	'login',
	'display_name',
	'full_name',
	'pronouns',
	'country_code',
	'city',
	'dob',
	'description',
	'interests',
	'style',
	'controller',
	'rival',
	'rival_reason',
	'seed',
	'pb18',
	'pb19',
	'pb29',
];

function formatDobValue(val) {
	if (!val) return '';
	if (val instanceof Date) {
		if (Number.isNaN(val.getTime())) return '';
		const y = String(val.getFullYear()).padStart(4, '0');
		const m = String(val.getMonth() + 1).padStart(2, '0');
		const d = String(val.getDate()).padStart(2, '0');
		return `${y}-${m}-${d}`;
	}
	const str = String(val).trim();
	const m = str.match(/^(\d{4}-\d{2}-\d{2})/);
	return m ? m[1] : str;
}

function matchExistingUser(row, byExternalId, byLogin, byUniqueFullName) {
	if (row.external_id && byExternalId.has(row.external_id)) {
		return byExternalId.get(row.external_id);
	}
	if (
		row.fallback_external_id &&
		row.fallback_external_id !== row.external_id &&
		byExternalId.has(row.fallback_external_id)
	) {
		return byExternalId.get(row.fallback_external_id);
	}
	if (row.ntc.login && byLogin.has(row.ntc.login.toLowerCase())) {
		return byLogin.get(row.ntc.login.toLowerCase());
	}
	const fullKey = String(row.ntc.full_name || '')
		.trim()
		.toLowerCase();
	if (fullKey && byUniqueFullName?.has(fullKey)) {
		return byUniqueFullName.get(fullKey);
	}
	return null;
}

export function diffPlayers(
	parsedPlayers,
	existingUsers = [],
	{ allowBlankOverwrite = false, globalUsers = [] } = {}
) {
	const byExternalId = new Map();
	const byLogin = new Map();
	const fullNameCounts = new Map();

	const globalByLogin = new Map();
	const globalFullCounts = new Map();
	for (const g of globalUsers) {
		if (g.login) globalByLogin.set(String(g.login).toLowerCase(), g);
		const fullKey = String(g.full_name || '')
			.trim()
			.toLowerCase();
		if (fullKey) {
			globalFullCounts.set(fullKey, (globalFullCounts.get(fullKey) || 0) + 1);
		}
	}
	const globalByUniqueFullName = new Map();
	for (const g of globalUsers) {
		const fullKey = String(g.full_name || '')
			.trim()
			.toLowerCase();
		if (fullKey && globalFullCounts.get(fullKey) === 1) {
			globalByUniqueFullName.set(fullKey, g);
		}
	}

	for (const user of existingUsers) {
		if (user.external_id) {
			byExternalId.set(user.external_id, user);
		}
		if (user.login) {
			byLogin.set(String(user.login).toLowerCase(), user);
		}
		const fullKey = String(user.full_name || '')
			.trim()
			.toLowerCase();
		if (fullKey) {
			fullNameCounts.set(fullKey, (fullNameCounts.get(fullKey) || 0) + 1);
		}
	}

	const byUniqueFullName = new Map();
	for (const user of existingUsers) {
		const fullKey = String(user.full_name || '')
			.trim()
			.toLowerCase();
		if (fullKey && fullNameCounts.get(fullKey) === 1) {
			byUniqueFullName.set(fullKey, user);
		}
	}

	const added = [];
	const updated = [];
	const unchanged = [];
	const errors = [];

	for (const row of parsedPlayers) {
		if (
			row.errors.some(
				e => e.startsWith('duplicate key') || e.startsWith('missing stable key')
			)
		) {
			errors.push({
				row: row.row,
				external_id: row.external_id,
				display_name: row.ntc.display_name,
				errors: row.errors,
			});
			continue;
		}

		const existing = matchExistingUser(
			row,
			byExternalId,
			byLogin,
			byUniqueFullName
		);
		if (!existing) {
			added.push({
				row: row.row,
				external_id: row.external_id,
				ntc: row.ntc,
				warnings: row.errors,
				...(() => {
					const loginKey = row.ntc.login?.toLowerCase();
					const fullKey = String(row.ntc.full_name || '')
						.trim()
						.toLowerCase();
					const reused =
						(loginKey && globalByLogin.get(loginKey)) ||
						(fullKey && globalByUniqueFullName.get(fullKey)) ||
						null;
					return reused
						? {
								reuses_user_id: reused.id,
								warnings: [
									...(row.errors || []),
									`Reuses existing user #${reused.id} (${reused.login}) and updates non-blank profile fields`,
								],
							}
						: {};
				})(),
			});
			continue;
		}

		const changes = [];
		for (const field of DIFF_FIELDS) {
			const incoming = row.ntc[field];
			const current = existing[field] ?? '';
			const isBlank =
				incoming === '' || incoming === null || incoming === undefined;

			if (
				isBlank &&
				(!allowBlankOverwrite ||
					field === 'login' ||
					field === 'pb18' ||
					field === 'pb19' ||
					field === 'pb29')
			) {
				continue;
			}

			const normIn = isBlank
				? ''
				: field === 'dob'
					? formatDobValue(incoming)
					: String(incoming).trim();
			const normCur =
				current === null || current === undefined
					? ''
					: field === 'dob'
						? formatDobValue(current)
						: String(current).trim();

			if (normIn !== normCur) {
				changes.push({ field, from: normCur, to: normIn });
			}
		}

		if (changes.length > 0) {
			updated.push({
				row: row.row,
				id: existing.id,
				external_id: row.external_id,
				display_name: existing.display_name,
				ntc: row.ntc,
				changes,
				warnings: row.errors,
			});
		} else {
			unchanged.push({
				row: row.row,
				id: existing.id,
				external_id: row.external_id,
				display_name: existing.display_name,
			});
		}
	}

	return { added, updated, unchanged, errors };
}

function buildGeneratedLogin(externalId) {
	const clean = normalizeKeyPart(externalId).replace(/[^a-z0-9_]/g, '_');
	return `__user_${clean.slice(0, 20)}_${ulid().slice(-6).toLowerCase()}`.slice(
		0,
		USERS_VARCHAR_LIMITS.login
	);
}

export async function upsertImportedPlayers(
	dbClient,
	parsedPlayers,
	{
		eventId = null,
		allowBlankOverwrite = false,
		selectedExternalIds = null,
		inTransaction = false,
		setPB = (user, update, client) => ScoreDAO.setPB(user, update, client),
	} = {}
) {
	if (eventId === null || eventId === undefined || eventId === '') {
		throw new Error('eventId is required for upsertImportedPlayers');
	}

	const manageTx = !inTransaction;
	if (manageTx) {
		await dbClient.query('BEGIN');
	}

	try {
		const existingRes = await dbClient.query(
			`SELECT
				u.id, ep.external_id, u.login, ep.seed, u.display_name, u.full_name,
				u.pronouns, u.description, u.dob, u.country_code, u.city,
				u.interests, u.style, u.controller, u.rival, u.rival_reason,
				MAX(CASE WHEN s.start_level = 18 THEN s.score END) AS pb18,
				MAX(CASE WHEN s.start_level = 19 THEN s.score END) AS pb19,
				MAX(CASE WHEN s.start_level = 29 THEN s.score END) AS pb29
			FROM event_players ep
			JOIN users u ON u.id = ep.user_id
			LEFT JOIN scores s ON s.player_id = u.id AND s.start_level IN (18, 19, 29)
			WHERE ep.event_id = $1 AND u.id > 32
			GROUP BY u.id, ep.external_id, ep.seed`,
			[eventId]
		);

		const allUsersRes = await dbClient.query(
			`SELECT id, login, full_name FROM users WHERE id > 32`
		);
		const globalByLogin = new Map();
		const globalFullCounts = new Map();
		for (const row of allUsersRes.rows || []) {
			if (row.login) {
				globalByLogin.set(String(row.login).toLowerCase(), row);
			}
			const fullKey = String(row.full_name || '')
				.trim()
				.toLowerCase();
			if (fullKey) {
				globalFullCounts.set(fullKey, (globalFullCounts.get(fullKey) || 0) + 1);
			}
		}
		const globalByUniqueFullName = new Map();
		for (const row of allUsersRes.rows || []) {
			const fullKey = String(row.full_name || '')
				.trim()
				.toLowerCase();
			if (fullKey && globalFullCounts.get(fullKey) === 1) {
				globalByUniqueFullName.set(fullKey, row);
			}
		}

		const allLoginsRes = await dbClient.query(`SELECT id, login FROM users`);
		const usedLogins = new Map();
		const loginById = new Map();
		for (const row of allLoginsRes.rows || []) {
			if (row.login) {
				usedLogins.set(String(row.login).toLowerCase(), String(row.id));
				loginById.set(String(row.id), String(row.login).toLowerCase());
			}
		}

		const selectedSet = Array.isArray(selectedExternalIds)
			? new Set(selectedExternalIds)
			: null;
		const candidates = selectedSet
			? parsedPlayers.filter(r => selectedSet.has(r.external_id))
			: parsedPlayers;

		const diff = diffPlayers(candidates, existingRes.rows, {
			allowBlankOverwrite,
		});
		const insertedIds = [];
		const updatedIds = [];
		const matchedUserIds = new Set();
		const usedExternalIds = new Map();
		for (const row of existingRes.rows || []) {
			if (row.external_id) {
				usedExternalIds.set(String(row.external_id), String(row.id));
			}
		}

		for (const item of diff.added) {
			const ntc = item.ntc;
			const safeExternalId = truncateUserField('external_id', item.external_id);
			const desiredLogin = truncateUserField('login', ntc.login);

			// Reuse an existing global user when a returning player joins a new event
			const matchedGlobal =
				(desiredLogin && globalByLogin.get(desiredLogin.toLowerCase())) ||
				(() => {
					const fullKey = String(ntc.full_name || '')
						.trim()
						.toLowerCase();
					return fullKey ? globalByUniqueFullName.get(fullKey) : null;
				})();

			if (matchedGlobal && matchedUserIds.has(String(matchedGlobal.id))) {
				diff.errors.push({
					row: item.row,
					display_name: ntc.display_name,
					err: `duplicate returning player matched user #${matchedGlobal.id}; skipped`,
				});
				continue;
			}

			let userId;
			if (matchedGlobal) {
				userId = matchedGlobal.id;
				matchedUserIds.add(String(userId));
				const setClauses = ['last_login_at = NOW()'];
				const values = [userId];
				const profileFields = [
					'display_name',
					'full_name',
					'pronouns',
					'country_code',
					'city',
					'dob',
					'description',
					'interests',
					'style',
					'controller',
					'rival',
					'rival_reason',
				];
				for (const field of profileFields) {
					const val = ntc[field];
					if (val === '' || val === null || val === undefined) continue;
					if (field === 'country_code') {
						values.push(truncateUserField('country_code', val) || 'US');
					} else if (field in USERS_VARCHAR_LIMITS) {
						values.push(truncateUserField(field, val));
					} else {
						values.push(val);
					}
					setClauses.push(`${field} = $${values.length}`);
				}
				await dbClient.query(
					`UPDATE users SET ${setClauses.join(', ')} WHERE id = $1`,
					values
				);
				updatedIds.push(userId);
			} else {
				let login = desiredLogin;
				if (!login || usedLogins.has(login.toLowerCase())) {
					if (login) {
						diff.errors.push({
							row: item.row,
							display_name: ntc.display_name,
							err: `login "${login}" already in use; generated fallback login`,
						});
					}
					login = buildGeneratedLogin(safeExternalId);
					while (usedLogins.has(login.toLowerCase())) {
						login = buildGeneratedLogin(safeExternalId);
					}
				}

				const res = await dbClient.query(
					`INSERT INTO users
					(login, secret, description, display_name, full_name, pronouns, profile_image_url, dob, country_code, city, interests, style, controller, rival, rival_reason, elo_rank, elo_rating, created_at, last_login_at)
					VALUES
					($1, $2, $3, $4, $5, $6, '', $7, $8, $9, $10, $11, $12, $13, $14, 0, 0, NOW(), NOW())
					RETURNING id`,
					[
						login,
						ulid(),
						ntc.description || '',
						truncateUserField('display_name', ntc.display_name) || login,
						truncateUserField('full_name', ntc.full_name),
						truncateUserField('pronouns', ntc.pronouns),
						ntc.dob || null,
						truncateUserField('country_code', ntc.country_code) || 'US',
						truncateUserField('city', ntc.city),
						truncateUserField('interests', ntc.interests),
						ntc.style || 'das',
						ntc.controller || 'other',
						truncateUserField('rival', ntc.rival),
						truncateUserField('rival_reason', ntc.rival_reason),
					]
				);

				userId = res.rows[0]?.id;
				insertedIds.push(userId);
				usedLogins.set(login.toLowerCase(), String(userId));
				loginById.set(String(userId), login.toLowerCase());
			}

			const extOwner = safeExternalId
				? usedExternalIds.get(safeExternalId)
				: null;
			const extForInsert =
				safeExternalId && (!extOwner || extOwner === String(userId))
					? safeExternalId
					: null;
			if (safeExternalId && extOwner && extOwner !== String(userId)) {
				diff.errors.push({
					row: item.row,
					display_name: ntc.display_name,
					err: `external_id "${safeExternalId}" already used by user #${extOwner}; enrolled without external_id`,
				});
			}

			await dbClient.query(
				`INSERT INTO event_players (event_id, user_id, seed, external_id, created_at, updated_at)
				VALUES ($1, $2, $3, $4, NOW(), NOW())
				ON CONFLICT (event_id, user_id)
				DO UPDATE SET
					seed = COALESCE(EXCLUDED.seed, event_players.seed),
					external_id = COALESCE(EXCLUDED.external_id, event_players.external_id),
					updated_at = NOW()`,
				[eventId, userId, ntc.seed ?? null, extForInsert]
			);
			if (extForInsert) {
				usedExternalIds.set(extForInsert, String(userId));
			}

			for (const level of [18, 19, 29]) {
				const pb = ntc[`pb${level}`];
				if (pb !== null && pb > 0) {
					await setPB(
						{ id: userId },
						{ start_level: level, end_level: level, score: pb },
						dbClient
					);
				}
			}
		}

		for (const item of diff.updated) {
			const ntc = item.ntc;
			const safeExternalId = truncateUserField('external_id', item.external_id);
			const changedFields = new Map(item.changes.map(c => [c.field, c.to]));
			const setClauses = ['last_login_at = NOW()'];
			const values = [item.id];

			const updatable = [
				'login',
				'display_name',
				'full_name',
				'pronouns',
				'country_code',
				'city',
				'dob',
				'description',
				'interests',
				'style',
				'controller',
				'rival',
				'rival_reason',
			];

			let userChanged = false;
			for (const field of updatable) {
				if (!changedFields.has(field)) continue;
				if (field === 'login') {
					const nextLogin = truncateUserField(
						'login',
						changedFields.get(field)
					);
					if (!nextLogin) continue;
					const ownerId = usedLogins.get(nextLogin.toLowerCase());
					if (ownerId && ownerId !== String(item.id)) {
						diff.errors.push({
							row: item.row,
							display_name: ntc.display_name,
							err: `login "${nextLogin}" already in use; kept existing login`,
						});
						continue;
					}
					const prevLower = loginById.get(String(item.id));
					if (prevLower && usedLogins.get(prevLower) === String(item.id)) {
						usedLogins.delete(prevLower);
					}
					usedLogins.set(nextLogin.toLowerCase(), String(item.id));
					loginById.set(String(item.id), nextLogin.toLowerCase());
					values.push(nextLogin);
				} else if (field === 'dob') {
					values.push(changedFields.get(field) || null);
				} else if (field === 'style') {
					values.push(ntc.style || 'das');
				} else if (field === 'controller') {
					values.push(ntc.controller || 'other');
				} else if (field === 'country_code') {
					values.push(
						truncateUserField('country_code', changedFields.get(field)) || 'US'
					);
				} else if (field in USERS_VARCHAR_LIMITS) {
					values.push(truncateUserField(field, changedFields.get(field)));
				} else {
					values.push(changedFields.get(field));
				}
				setClauses.push(`${field} = $${values.length}`);
				userChanged = true;
			}

			if (userChanged) {
				await dbClient.query(
					`UPDATE users SET ${setClauses.join(', ')} WHERE id = $1`,
					values
				);
			}

			let eventPlayerChanged = false;
			const extOwner = safeExternalId
				? usedExternalIds.get(safeExternalId)
				: null;
			const canSetExt =
				safeExternalId && (!extOwner || extOwner === String(item.id));
			if (safeExternalId && extOwner && extOwner !== String(item.id)) {
				diff.errors.push({
					row: item.row,
					display_name: ntc.display_name,
					err: `external_id "${safeExternalId}" already used by user #${extOwner}; kept existing external_id`,
				});
			}

			if (changedFields.has('seed')) {
				await dbClient.query(
					`INSERT INTO event_players (event_id, user_id, seed, external_id, created_at, updated_at)
					VALUES ($1, $2, $3, $4, NOW(), NOW())
					ON CONFLICT (event_id, user_id)
					DO UPDATE SET
						seed = EXCLUDED.seed,
						external_id = CASE WHEN event_players.external_id IS NULL OR (event_players.external_id LIKE 'name:%' AND $4 NOT LIKE 'name:%') THEN $4 ELSE event_players.external_id END,
						updated_at = NOW()`,
					[
						eventId,
						item.id,
						ntc.seed ?? null,
						canSetExt ? safeExternalId : null,
					]
				);
				if (canSetExt) usedExternalIds.set(safeExternalId, String(item.id));
				eventPlayerChanged = true;
			} else if (canSetExt && !safeExternalId.startsWith('name:')) {
				await dbClient.query(
					`UPDATE event_players
					SET external_id = CASE WHEN external_id IS NULL OR external_id LIKE 'name:%' THEN $3 ELSE external_id END,
						updated_at = NOW()
					WHERE event_id = $1 AND user_id = $2`,
					[eventId, item.id, safeExternalId]
				);
				usedExternalIds.set(safeExternalId, String(item.id));
				eventPlayerChanged = true;
			}

			let pbChanged = false;
			for (const level of [18, 19, 29]) {
				const key = `pb${level}`;
				if (!changedFields.has(key)) continue;
				const pb = ntc[key];
				if (pb !== null && pb > 0) {
					await setPB(
						{ id: item.id },
						{ start_level: level, end_level: level, score: pb },
						dbClient
					);
					pbChanged = true;
				}
			}

			if (userChanged || eventPlayerChanged || pbChanged) {
				updatedIds.push(item.id);
			}
		}

		if (manageTx) {
			await dbClient.query('COMMIT');
		}

		return {
			inserted: insertedIds.length,
			updated: updatedIds.length,
			unchanged: diff.unchanged.length,
			errors: diff.errors,
			insertedIds,
			updatedIds,
		};
	} catch (err) {
		if (manageTx) {
			await dbClient.query('ROLLBACK');
		}
		throw err;
	}
}
