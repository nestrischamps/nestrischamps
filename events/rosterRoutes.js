import crypto from 'node:crypto';
import express from 'express';
import got from 'got';
import { countries } from '../modules/countries.js';
import dbPool from '../modules/db.js';
import {
	parseCsvPlayers,
	diffPlayers,
	upsertImportedPlayers,
} from './CsvImporter.js';
import {
	HttpError,
	asyncHandler,
	getAge,
	sanitizeGoogleSheetsCsvUrl,
} from './httpError.js';

export { sanitizeGoogleSheetsCsvUrl };

const usNumFormatter = new Intl.NumberFormat('en-US', {
	maximumFractionDigits: 0,
});

function escapeCsvCell(value) {
	let str = value === null || value === undefined ? '' : String(value);
	if (str && /^[=+\-@\t\r]/.test(str) && !/^-?\d+(\.\d+)?$/.test(str)) {
		str = `'${str}`;
	}
	if (/[",\r\n]/.test(str)) {
		return `"${str.replace(/"/g, '""')}"`;
	}
	return str;
}

const ROSTER_COLUMNS = [
	{ label: 'NTC User ID', key: 'id' },
	{ label: 'External ID', key: 'external_id' },
	{ label: 'Seed', key: 'seed' },
	{ label: 'Display Name', key: 'display_name' },
	{ label: 'Full Name', key: 'full_name' },
	{ label: 'Login', key: 'login' },
	{ label: 'Country', key: 'country_code' },
	{ label: 'State', key: 'city' },
	{ label: 'Style', key: 'style' },
	{ label: 'Controller', key: 'controller' },
	{ label: 'PB 18', key: 'pb18' },
	{ label: 'PB 19', key: 'pb19' },
	{ label: 'PB 29', key: 'pb29' },
	{ label: 'Pronouns', key: 'pronouns' },
];

function toDelimited(rows, columns, delimiter) {
	const header = columns.map(c => c.label).join(delimiter);
	const body = rows.map(row =>
		columns
			.map(c => {
				const raw = typeof c.get === 'function' ? c.get(row) : row[c.key];
				if (delimiter === ',') return escapeCsvCell(raw);
				return String(raw ?? '').replace(/[\t\r\n]+/g, ' ');
			})
			.join(delimiter)
	);
	return [header, ...body].join('\n');
}

const MAX_CSV_BYTES = 5 * 1024 * 1024;

function isAllowedGoogleRedirect(urlStr) {
	const parsed = new URL(urlStr);
	if (parsed.protocol !== 'https:') return false;
	const host = parsed.hostname.toLowerCase();
	return host === 'docs.google.com' || host.endsWith('.googleusercontent.com');
}

export function createPinMiddleware(adminPin = '') {
	const expectedBuf = adminPin
		? crypto.createHash('sha256').update(String(adminPin)).digest()
		: null;
	return function requirePin(req, res, next) {
		if (!expectedBuf) return next();
		const provided = String(req.headers['x-event-pin'] || '');
		if (!provided) {
			return res.status(401).json({ error: 'Invalid or missing event PIN' });
		}
		const providedBuf = crypto.createHash('sha256').update(provided).digest();
		if (crypto.timingSafeEqual(providedBuf, expectedBuf)) return next();
		return res.status(401).json({ error: 'Invalid or missing event PIN' });
	};
}

export function createRosterRouter({
	rosterDAO,
	rosterBus,
	getActiveEventId = async () => {
		const ev = await rosterDAO.ensureDefaultEvent();
		return ev?.id ?? null;
	},
	onPlayersMutated = async players => players,
	onActiveEventChanged = async () => {},
	enableEventRoutes = true,
	renderEventsOptions = () => ({}),
	adminPin = process.env.LOCAL_EVENTS_ADMIN_PIN || '',
	getCsvText = null,
}) {
	const router = express.Router();
	const jsonParser = express.json({ limit: '5mb' });
	const requirePin = createPinMiddleware(adminPin);

	function sanitizeColumnMap(raw) {
		if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
		return raw;
	}

	async function resolveCsvText(body = {}) {
		if (body.csv && String(body.csv).trim()) {
			return String(body.csv);
		}
		if (body.url && String(body.url).trim()) {
			const safeUrl = sanitizeGoogleSheetsCsvUrl(body.url);
			if (getCsvText) return getCsvText(safeUrl);
			const res = await got(safeUrl, {
				timeout: { request: 15000 },
				maxRedirects: 5,
				hooks: {
					beforeRedirect: [
						options => {
							if (!isAllowedGoogleRedirect(options.url.href)) {
								throw new HttpError(400, 'Redirected to disallowed host');
							}
						},
					],
				},
			});
			const text = String(res.body || '');
			if (Buffer.byteLength(text, 'utf8') > MAX_CSV_BYTES) {
				throw new HttpError(413, 'CSV exceeds 5 MB limit');
			}
			return text;
		}
		throw new HttpError(400, 'Provide CSV content or a published CSV URL');
	}

	async function resolveActiveEventId() {
		const id = await getActiveEventId();
		if (id !== null && id !== undefined && id !== '') return id;
		const ev = await rosterDAO.ensureDefaultEvent();
		return ev?.id ?? null;
	}

	async function notifyPlayersChanged(
		mutatedPlayerIds = null,
		eventId = null,
		{ skipSync = false } = {}
	) {
		if (
			!skipSync &&
			Array.isArray(mutatedPlayerIds) &&
			mutatedPlayerIds.length > 0
		) {
			await rosterDAO.syncUsersByIds(mutatedPlayerIds);
		}
		const activeEventId = eventId ?? (await resolveActiveEventId());
		const players = await rosterDAO.listPlayers('', activeEventId);
		await onPlayersMutated(players, mutatedPlayerIds);
		rosterBus.broadcast('players:updated', { players });
		return players;
	}

	// ---- HTML View ----
	router.get(
		'/events',
		asyncHandler(async (_req, res) => {
			res.render('events', {
				countries,
				hasPin: Boolean(adminPin),
				enableQualifierOps: false,
				presets: {},
				...renderEventsOptions(),
			});
		})
	);

	// ---- Lightweight Roster SSE Stream ----
	router.get(
		'/events/api/roster/stream',
		asyncHandler(async (_req, res) => {
			let closed = false;
			res.on('close', () => {
				closed = true;
				rosterBus.removeClient(res);
			});

			const activeEventId = await resolveActiveEventId();
			if (closed || res.writableEnded || res.destroyed) return;
			const players = await rosterDAO.listPlayers('', activeEventId);
			const events =
				enableEventRoutes && typeof rosterDAO.listEvents === 'function'
					? await rosterDAO.listEvents()
					: [];
			const activeEvent =
				events.find(e => String(e.id) === String(activeEventId)) || null;
			if (closed || res.writableEnded || res.destroyed) return;

			res.writeHead(200, {
				'Content-Type': 'text/event-stream',
				'Cache-Control': 'no-cache, no-transform',
				'Connection': 'keep-alive',
				'X-Accel-Buffering': 'no',
			});
			res.flushHeaders?.();

			if (rosterBus.sendTo(res, 'snapshot', { players, events, activeEvent })) {
				rosterBus.addClient(res);
			}
		})
	);

	if (enableEventRoutes) {
		router.get(
			'/events/api/events',
			asyncHandler(async (_req, res) => {
				const events = await rosterDAO.listEvents();
				const activeEvent =
					events.find(e => e.status === 'active') || events[0] || null;
				res.json({ events, activeEventId: activeEvent?.id ?? null });
			})
		);

		router.post(
			'/events/api/events',
			requirePin,
			jsonParser,
			asyncHandler(async (req, res) => {
				const activate = req.body?.activate !== false;
				const event = await rosterDAO.createEvent({
					name: req.body?.name,
					slug: req.body?.slug,
					activate,
				});
				const events = await rosterDAO.listEvents();
				if (activate) {
					await onActiveEventChanged(event);
					await notifyPlayersChanged(null, event.id, { skipSync: true });
				}
				rosterBus.broadcast('event:updated', { event, events });
				res.status(201).json({ event, events });
			})
		);

		router.post(
			'/events/api/events/:id/activate',
			requirePin,
			asyncHandler(async (req, res) => {
				const event = await rosterDAO.activateEvent(req.params.id);
				if (!event) {
					res.status(404).json({ error: 'Event not found' });
					return;
				}
				const events = await rosterDAO.listEvents();
				await onActiveEventChanged(event);
				await notifyPlayersChanged(null, event.id, { skipSync: true });
				rosterBus.broadcast('event:updated', { event, events });
				res.json({ event, events });
			})
		);
	}

	// ---- Profile Card Live Preview ----
	router.post(
		'/events/api/profile-card/preview',
		jsonParser,
		asyncHandler(async (req, res) => {
			const draft = req.body || {};
			const countryCode = String(draft.country_code || 'US')
				.trim()
				.toUpperCase()
				.slice(0, 2);
			const login = String(draft.login || '').trim() || '__user_preview';
			const pbs = {};
			for (const level of [18, 19, 29]) {
				const raw = Number.parseInt(draft[`pb${level}`], 10);
				if (Number.isFinite(raw) && raw > 0) {
					pbs[level] = usNumFormatter.format(raw);
				}
			}
			const user = {
				login,
				display_name: String(draft.display_name || ''),
				full_name: String(draft.full_name || ''),
				pronouns: String(draft.pronouns || ''),
				country_code: countryCode || 'US',
				city: String(draft.city || ''),
				description: String(draft.description || ''),
				interests: String(draft.interests || ''),
				style: String(draft.style || 'das'),
				controller: String(draft.controller || 'other'),
				rival: String(draft.rival || ''),
				rival_reason: String(draft.rival_reason || ''),
				elo_rank: Number.parseInt(draft.elo_rank, 10) || 0,
				elo_rating: Number.parseFloat(draft.elo_rating) || 0,
			};

			res.render('profile_card', {
				user,
				age: draft.dob ? getAge(draft.dob) : draft.age ? Number(draft.age) : 9,
				pbs,
				elo_rating: usNumFormatter.format(Math.floor(user.elo_rating)),
				is_public: false,
			});
		})
	);

	// ---- Players / Roster CRUD ----
	router.get(
		'/events/api/players',
		asyncHandler(async (req, res) => {
			const activeEventId = await resolveActiveEventId();
			const players = await rosterDAO.listPlayers(
				req.query.q || '',
				activeEventId
			);
			res.json({ players });
		})
	);

	router.post(
		'/events/api/players',
		requirePin,
		jsonParser,
		asyncHandler(async (req, res) => {
			const activeEventId = await resolveActiveEventId();
			const player = await rosterDAO.createPlayer(
				req.body || {},
				activeEventId
			);
			await notifyPlayersChanged([player.id], activeEventId);
			res.status(201).json({ player });
		})
	);

	router.patch(
		'/events/api/players/:id',
		requirePin,
		jsonParser,
		asyncHandler(async (req, res) => {
			const activeEventId = await resolveActiveEventId();
			const player = await rosterDAO.updatePlayer(
				req.params.id,
				req.body || {},
				activeEventId
			);
			if (!player) {
				res.status(404).json({ error: 'Player not found' });
				return;
			}
			await notifyPlayersChanged([player.id], activeEventId, {
				skipSync: true,
			});
			res.json({ player });
		})
	);

	router.post(
		'/events/api/players/import/preview',
		requirePin,
		jsonParser,
		asyncHandler(async (req, res) => {
			const csvText = await resolveCsvText(req.body);
			const parsed = parseCsvPlayers(csvText, {
				columnMap: sanitizeColumnMap(req.body?.columnMap),
			});
			const activeEventId = await resolveActiveEventId();
			const existing = await rosterDAO.listPlayers('', activeEventId);
			const globalUsers =
				typeof rosterDAO.listGlobalUserMatchKeys === 'function'
					? await rosterDAO.listGlobalUserMatchKeys()
					: [];
			const diff = diffPlayers(parsed.players, existing, {
				allowBlankOverwrite: Boolean(req.body?.allowBlankOverwrite),
				globalUsers,
			});
			res.json({
				headers: parsed.headers,
				map_mode: parsed.map_mode,
				column_map: parsed.column_map,
				mapped_headers: parsed.mapped_headers,
				unmapped_headers: parsed.unmapped_headers,
				parse_errors: parsed.errors,
				diff,
			});
		})
	);

	router.post(
		'/events/api/players/import/apply',
		requirePin,
		jsonParser,
		asyncHandler(async (req, res) => {
			const csvText = await resolveCsvText(req.body);
			const parsed = parseCsvPlayers(csvText, {
				columnMap: sanitizeColumnMap(req.body?.columnMap),
			});
			const activeEventId = await resolveActiveEventId();
			const pool = rosterDAO.pool || dbPool;
			const dbClient = await pool.connect();
			let result;
			try {
				result = await upsertImportedPlayers(dbClient, parsed.players, {
					eventId: activeEventId,
					allowBlankOverwrite: Boolean(req.body?.allowBlankOverwrite),
					selectedExternalIds: Array.isArray(req.body?.selectedExternalIds)
						? req.body.selectedExternalIds
						: null,
				});
			} finally {
				dbClient.release();
			}
			const players = await notifyPlayersChanged(
				[...(result.insertedIds || []), ...(result.updatedIds || [])],
				activeEventId
			);
			res.json({ result, players });
		})
	);

	router.get(
		'/events/api/roster/export',
		asyncHandler(async (req, res) => {
			const format = String(req.query.format || 'csv').toLowerCase();
			const activeEventId = await resolveActiveEventId();
			const rows = await rosterDAO.listPlayers('', activeEventId);
			if (format === 'json') {
				res.setHeader(
					'Content-Disposition',
					'attachment; filename="event-roster.json"'
				);
				res.json(rows);
				return;
			}
			const delimiter = format === 'tsv' ? '\t' : ',';
			const text = toDelimited(rows, ROSTER_COLUMNS, delimiter);
			res.type(format === 'tsv' ? 'text/tab-separated-values' : 'text/csv');
			res.setHeader(
				'Content-Disposition',
				`attachment; filename="event-roster.${format === 'tsv' ? 'tsv' : 'csv'}"`
			);
			res.send(text);
		})
	);

	return router;
}
