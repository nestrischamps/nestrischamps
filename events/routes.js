import express from 'express';
import got from 'got';
import { countries } from '../modules/countries.js';
import dbPool from '../modules/db.js';
import {
	parseCsvPlayers,
	diffPlayers,
	upsertImportedPlayers,
} from './CsvImporter.js';
import { RANKING_PRESETS } from './RankingEngine.js';

const usNumFormatter = new Intl.NumberFormat('en-US', {
	maximumFractionDigits: 0,
});

function getAge(dob) {
	if (!dob) return 9;
	const parsed = dob instanceof Date ? dob : new Date(dob);
	if (Number.isNaN(parsed.getTime())) return 9;
	const now = new Date();
	const today = new Date(now.toISOString().slice(0, 10));
	let age = today.getFullYear() - parsed.getFullYear();
	const m = today.getMonth() - parsed.getMonth();
	if (m < 0 || (m === 0 && today.getDate() < parsed.getDate())) {
		age--;
	}
	return age;
}

function escapeCsvCell(value) {
	const str = value === null || value === undefined ? '' : String(value);
	if (/[",\r\n]/.test(str)) {
		return `"${str.replace(/"/g, '""')}"`;
	}
	return str;
}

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

function buildDatasetColumns(dataset) {
	if (dataset === 'standings') {
		return [
			{ label: 'Rank', key: 'rank' },
			{ label: 'Tied', get: r => (r.tied ? 'TIE' : '') },
			{ label: 'Player', key: 'display_name' },
			{ label: 'Country', key: 'country_code' },
			{ label: 'Seed', key: 'seed' },
			{ label: 'Primary', key: 'primary_value' },
			{ label: 'Kicker', key: 'kicker' },
			{ label: 'Highest Score', key: 'highest_score' },
			{ label: 'Games', key: 'valid_games' },
		];
	}
	if (dataset === 'scores') {
		return [
			{ label: 'Qual Score ID', key: 'id' },
			{ label: 'Score ID', key: 'score_id' },
			{ label: 'Timestamp', key: 'datetime' },
			{ label: 'Wave', key: 'round_name' },
			{ label: 'Station', key: 'station_id' },
			{ label: 'Player', key: 'display_name' },
			{ label: 'Status', key: 'status' },
			{ label: 'Source', key: 'source' },
			{ label: 'Start Level', key: 'start_level' },
			{ label: 'End Level', key: 'end_level' },
			{ label: 'Score', key: 'score' },
			{ label: 'Raw Score', key: 'raw_score' },
			{ label: 'Lines', key: 'lines' },
			{ label: 'Notes', key: 'notes' },
		];
	}
	return [
		{ label: 'ID', key: 'id' },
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
}

function asyncHandler(fn) {
	return (req, res, next) => {
		Promise.resolve(fn(req, res, next)).catch(err => {
			console.error('[events]', err);
			if (!res.headersSent) {
				res.status(500).json({ error: err.message || 'Internal error' });
			}
		});
	};
}

export function sanitizeGoogleSheetsCsvUrl(rawUrl) {
	const trimmed = String(rawUrl || '').trim();
	let parsed;
	try {
		parsed = new URL(trimmed);
	} catch (err) {
		throw new Error('Invalid CSV URL', { cause: err });
	}
	if (parsed.protocol !== 'https:' || parsed.hostname !== 'docs.google.com') {
		throw new Error(
			'CSV URL must be an https://docs.google.com Google Sheets URL'
		);
	}
	if (
		trimmed.includes('..') ||
		!/^\/spreadsheets\/d\/[A-Za-z0-9/_-]+$/.test(parsed.pathname)
	) {
		throw new Error(
			'CSV URL must point to a Google Sheets path (/spreadsheets/d/...)'
		);
	}
	const isCsv =
		parsed.searchParams.get('output') === 'csv' ||
		parsed.searchParams.get('format') === 'csv' ||
		/csv/i.test(parsed.searchParams.get('tqx') || '');
	if (!isCsv) {
		throw new Error(
			'Google Sheets URL must export CSV (output=csv or format=csv)'
		);
	}
	const qs = parsed.searchParams.toString();
	return `https://docs.google.com${parsed.pathname}${qs ? `?${qs}` : ''}`;
}

export function sanitizeAppsScriptWebhookUrl(rawUrl) {
	const trimmed = String(rawUrl || '').trim();
	let parsed;
	try {
		parsed = new URL(trimmed);
	} catch (err) {
		throw new Error('Invalid webhook URL', { cause: err });
	}
	if (parsed.protocol !== 'https:' || parsed.hostname !== 'script.google.com') {
		throw new Error(
			'Webhook URL must be an https://script.google.com Apps Script URL'
		);
	}
	if (
		!/^\/macros\/(?:u\/\d+\/)?s\/[A-Za-z0-9_-]+\/exec$/.test(parsed.pathname)
	) {
		throw new Error('Webhook URL must match /macros/s/<id>/exec');
	}
	const qs = parsed.searchParams.toString();
	return `https://script.google.com${parsed.pathname}${qs ? `?${qs}` : ''}`;
}

export function createLocalEventsRouter({ eventDAO, eventBus, registry }) {
	const router = express.Router();
	const jsonParser = express.json({ limit: '5mb' });

	// Optional shared PIN protection for mutating endpoints on open LANs
	const adminPin = process.env.LOCAL_EVENTS_ADMIN_PIN || '';
	function requirePin(req, res, next) {
		if (!adminPin) return next();
		const provided = req.headers['x-event-pin'] || req.query.pin || '';
		if (provided === adminPin) return next();
		return res.status(401).json({ error: 'Invalid or missing event PIN' });
	}

	async function broadcastStandings(eventId) {
		registry.invalidateStandings(eventId);
		const standings = await registry.getStandings(eventId, { force: true });
		eventBus.broadcast('standings:updated', { eventId, standings });
		return standings;
	}

	async function broadcastPendingPBs(eventId) {
		const pendingPBs = await eventDAO.getPendingPBs(eventId);
		eventBus.broadcast('pb:updated', { eventId, pendingPBs });
		return pendingPBs;
	}

	async function resolveCsvText(body = {}) {
		if (body.csv && String(body.csv).trim()) {
			return String(body.csv);
		}
		if (body.url && String(body.url).trim()) {
			const safeUrl = sanitizeGoogleSheetsCsvUrl(body.url);
			return got(safeUrl, { timeout: { request: 15000 } }).text();
		}
		throw new Error('Provide CSV content or a published CSV URL');
	}

	// ---- HTML Views ----
	router.get(
		'/events',
		asyncHandler(async (_req, res) => {
			res.render('events', {
				countries,
				presets: RANKING_PRESETS,
				hasPin: Boolean(adminPin),
			});
		})
	);

	router.get(
		'/view/qual/:slug',
		asyncHandler(async (req, res) => {
			const event = await eventDAO.getEventBySlug(req.params.slug);
			if (!event) {
				res.status(404).send('Event not found');
				return;
			}
			res.render('qual_board', { event });
		})
	);

	// ---- SSE Stream ----
	router.get(
		'/events/api/stream',
		asyncHandler(async (req, res) => {
			res.writeHead(200, {
				'Content-Type': 'text/event-stream',
				'Cache-Control': 'no-cache, no-transform',
				'Connection': 'keep-alive',
				'X-Accel-Buffering': 'no',
			});
			res.flushHeaders?.();

			const activeEvent = registry.activeEvent;
			const events = await eventDAO.listEvents();
			const players = await eventDAO.listPlayers('');
			const snapshot = {
				events,
				activeEvent,
				players,
				wave: registry.getWaveSnapshot(),
				stations: registry.getStationsSnapshot(),
				standings: activeEvent
					? await registry.getStandings(activeEvent.id)
					: [],
				recentScores: activeEvent
					? await eventDAO.listQualScores(activeEvent.id)
					: [],
				pendingPBs: activeEvent
					? await eventDAO.getPendingPBs(activeEvent.id)
					: [],
			};

			eventBus.sendTo(res, 'snapshot', snapshot);
			eventBus.addClient(res);

			req.on('close', () => {
				eventBus.removeClient(res);
			});
		})
	);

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
			});
		})
	);

	// ---- Events CRUD ----
	router.get(
		'/events/api/events',
		asyncHandler(async (_req, res) => {
			const events = await eventDAO.listEvents();
			res.json({
				events,
				activeEventId: registry.activeEvent?.id ?? null,
			});
		})
	);

	router.post(
		'/events/api/events',
		requirePin,
		jsonParser,
		asyncHandler(async (req, res) => {
			const event = await eventDAO.createEvent(req.body || {});
			if (req.body?.activate !== false) {
				const activated = await eventDAO.activateEvent(event.id);
				await registry.setActiveEvent(activated);
				res.status(201).json({ event: activated });
				return;
			}
			res.status(201).json({ event });
		})
	);

	router.patch(
		'/events/api/events/:id',
		requirePin,
		jsonParser,
		asyncHandler(async (req, res) => {
			const event = await eventDAO.updateEvent(req.params.id, req.body || {});
			if (!event) {
				res.status(404).json({ error: 'Event not found' });
				return;
			}
			await registry.reloadActiveEventMeta(event);
			res.json({ event });
		})
	);

	router.post(
		'/events/api/events/:id/activate',
		requirePin,
		asyncHandler(async (req, res) => {
			const event = await eventDAO.activateEvent(req.params.id);
			if (!event) {
				res.status(404).json({ error: 'Event not found' });
				return;
			}
			await registry.setActiveEvent(event);
			res.json({ event });
		})
	);

	// ---- Players / Roster ----
	router.get(
		'/events/api/players',
		asyncHandler(async (req, res) => {
			const players = await eventDAO.listPlayers(req.query.q || '');
			res.json({ players });
		})
	);

	router.post(
		'/events/api/players',
		requirePin,
		jsonParser,
		asyncHandler(async (req, res) => {
			const player = await eventDAO.createPlayer(req.body || {});
			const players = await registry.refreshPlayersCache();
			eventBus.broadcast('players:updated', { players });
			res.status(201).json({ player });
		})
	);

	router.patch(
		'/events/api/players/:id',
		requirePin,
		jsonParser,
		asyncHandler(async (req, res) => {
			const player = await eventDAO.updatePlayer(req.params.id, req.body || {});
			if (!player) {
				res.status(404).json({ error: 'Player not found' });
				return;
			}
			const players = await registry.refreshPlayersCache();
			eventBus.broadcast('players:updated', { players });
			if (registry.activeEvent) {
				await broadcastStandings(registry.activeEvent.id);
			}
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
				columnMap: req.body?.columnMap || null,
			});
			const existing = await eventDAO.listPlayers('');
			const diff = diffPlayers(parsed.players, existing, {
				allowBlankOverwrite: Boolean(req.body?.allowBlankOverwrite),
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
				columnMap: req.body?.columnMap || null,
			});
			const dbClient = await dbPool.connect();
			let result;
			try {
				result = await upsertImportedPlayers(dbClient, parsed.players, {
					allowBlankOverwrite: Boolean(req.body?.allowBlankOverwrite),
					selectedExternalIds: Array.isArray(req.body?.selectedExternalIds)
						? req.body.selectedExternalIds
						: null,
				});
			} finally {
				dbClient.release();
			}
			const players = await registry.refreshPlayersCache();
			eventBus.broadcast('players:updated', { players });
			if (registry.activeEvent) {
				await broadcastStandings(registry.activeEvent.id);
			}
			res.json({ result, players });
		})
	);

	router.post(
		'/events/api/events/:id/apply-seeds',
		requirePin,
		jsonParser,
		asyncHandler(async (req, res) => {
			const standings = await registry.getStandings(req.params.id, {
				force: true,
			});
			const seedAssignments = standings.map((row, idx) => ({
				player_id: row.player_id,
				seed: idx + 1,
			}));
			const result = await eventDAO.applySeeds(seedAssignments);
			const players = await registry.refreshPlayersCache();
			eventBus.broadcast('players:updated', { players });
			await broadcastStandings(req.params.id);
			res.json({ ...result, seeds: seedAssignments });
		})
	);

	router.post(
		'/events/api/events/:id/pb/approve-all',
		requirePin,
		asyncHandler(async (req, res) => {
			const result = await eventDAO.approveAllPendingPBs(req.params.id);
			const pendingPBs = await broadcastPendingPBs(req.params.id);
			res.json({ ...result, pendingPBs });
		})
	);

	router.post(
		'/events/api/events/:id/pb/:qualScoreId',
		requirePin,
		jsonParser,
		asyncHandler(async (req, res) => {
			const approved = req.body?.action !== 'ignore';
			const updated = await eventDAO.setPBApproval(
				req.params.id,
				req.params.qualScoreId,
				approved
			);
			if (!updated) {
				res.status(404).json({ error: 'Qual score not found' });
				return;
			}
			const pendingPBs = await broadcastPendingPBs(req.params.id);
			res.json({ updated, pendingPBs });
		})
	);

	// ---- Stations & Wave Controls ----
	router.get('/events/api/stations', (_req, res) => {
		res.json({
			wave: registry.getWaveSnapshot(),
			stations: registry.getStationsSnapshot(),
		});
	});

	router.put(
		'/events/api/stations/:stationId/assign',
		requirePin,
		jsonParser,
		asyncHandler(async (req, res) => {
			const station = await registry.assignStation(req.params.stationId, {
				playerId: req.body?.player_id || null,
				durationSec: req.body?.duration_sec || null,
				timerMode: req.body?.timer_mode || 'wave',
				moveFromOther: Boolean(req.body?.move_from_other),
			});
			res.json({ station });
		})
	);

	router.delete(
		'/events/api/stations/:stationId/assign',
		requirePin,
		asyncHandler(async (req, res) => {
			const station = await registry.clearStation(req.params.stationId);
			res.json({ station });
		})
	);

	router.post(
		'/events/api/stations/:stationId/timer',
		requirePin,
		jsonParser,
		asyncHandler(async (req, res) => {
			const station = await registry.controlStationTimer(req.params.stationId, {
				action: req.body?.action,
				deltaSec: req.body?.delta_sec,
			});
			res.json({ station });
		})
	);

	router.post(
		'/events/api/wave/start',
		requirePin,
		jsonParser,
		asyncHandler(async (req, res) => {
			const wave = await registry.startWave({
				name: req.body?.name,
				durationSec: req.body?.duration_sec,
			});
			res.json({ wave, stations: registry.getStationsSnapshot() });
		})
	);

	router.post(
		'/events/api/wave/pause',
		requirePin,
		asyncHandler(async (_req, res) => {
			const wave = await registry.pauseWave();
			res.json({ wave, stations: registry.getStationsSnapshot() });
		})
	);

	router.post(
		'/events/api/wave/resume',
		requirePin,
		asyncHandler(async (_req, res) => {
			const wave = await registry.resumeWave();
			res.json({ wave, stations: registry.getStationsSnapshot() });
		})
	);

	router.post(
		'/events/api/wave/end',
		requirePin,
		jsonParser,
		asyncHandler(async (req, res) => {
			const wave = await registry.endWave({
				mode: req.body?.mode === 'immediate' ? 'immediate' : 'grace',
			});
			res.json({ wave, stations: registry.getStationsSnapshot() });
		})
	);

	// ---- Qualification Scores & Audit ----
	router.get(
		'/events/api/events/:id/scores',
		asyncHandler(async (req, res) => {
			const scores = await eventDAO.listQualScores(req.params.id, {
				status: req.query.status || null,
				playerId: req.query.player_id || null,
				stationId: req.query.station_id || null,
				roundName: req.query.round_name || null,
				flagged: req.query.flagged === '1',
			});
			res.json({ scores });
		})
	);

	router.post(
		'/events/api/events/:id/scores',
		requirePin,
		jsonParser,
		asyncHandler(async (req, res) => {
			const event = await eventDAO.getEventById(req.params.id);
			if (!event) {
				res.status(404).json({ error: 'Event not found' });
				return;
			}
			const player = await eventDAO.getPlayerById(req.body?.player_id);
			if (!player) {
				res.status(400).json({ error: 'Valid player_id is required' });
				return;
			}
			const qualScore = await eventDAO.addManualQualScore({
				eventId: event.id,
				eventSlug: event.slug,
				roundName: req.body?.round_name || registry.state.wave.name || '',
				stationId: req.body?.station_id || null,
				playerId: player.id,
				displayName: player.display_name,
				score: req.body?.score,
				startLevel: req.body?.start_level ?? 18,
				endLevel: req.body?.end_level ?? req.body?.start_level ?? 18,
				lines: req.body?.lines ?? 0,
				notes: req.body?.notes || '',
				pbApproved: event.config.pb_mode === 'auto',
			});
			eventBus.broadcast('score:recorded', { qualScore });
			await broadcastStandings(event.id);
			await broadcastPendingPBs(event.id);
			res.status(201).json({ qualScore });
		})
	);

	router.patch(
		'/events/api/events/:id/scores/:qualScoreId',
		requirePin,
		jsonParser,
		asyncHandler(async (req, res) => {
			const qualScore = await eventDAO.updateQualScore(
				req.params.id,
				req.params.qualScoreId,
				req.body || {}
			);
			if (!qualScore) {
				res.status(404).json({ error: 'Qual score not found' });
				return;
			}
			eventBus.broadcast('score:updated', { qualScore });
			await broadcastStandings(req.params.id);
			await broadcastPendingPBs(req.params.id);
			res.json({ qualScore });
		})
	);

	router.post(
		'/events/api/events/:id/scores/bulk',
		requirePin,
		jsonParser,
		asyncHandler(async (req, res) => {
			const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
			const patch = req.body?.patch || {};
			const updated = await eventDAO.bulkUpdateQualScores(
				req.params.id,
				ids,
				patch
			);
			for (const qualScore of updated) {
				eventBus.broadcast('score:updated', { qualScore });
			}
			await broadcastStandings(req.params.id);
			await broadcastPendingPBs(req.params.id);
			res.json({ updated });
		})
	);

	router.get(
		'/events/api/events/:id/unlinked-scores',
		asyncHandler(async (req, res) => {
			const scores = await eventDAO.listUnlinkedStationScores(req.params.id, {
				sinceMinutes: req.query.since_minutes,
				stationId: req.query.station_id || null,
			});
			res.json({ scores });
		})
	);

	router.post(
		'/events/api/events/:id/attach-scores',
		requirePin,
		jsonParser,
		asyncHandler(async (req, res) => {
			const event = await eventDAO.getEventById(req.params.id);
			if (!event) {
				res.status(404).json({ error: 'Event not found' });
				return;
			}
			const items = Array.isArray(req.body?.items) ? req.body.items : [];
			const attached = await eventDAO.attachStationScores(
				event.id,
				event.slug,
				items,
				req.body?.reason
			);
			for (const qualScore of attached) {
				eventBus.broadcast('score:recorded', { qualScore });
			}
			await broadcastStandings(event.id);
			await broadcastPendingPBs(event.id);
			res.json({ attached });
		})
	);

	// ---- Standings, Export & Google Sheets Webhook Push ----
	router.get(
		'/events/api/events/:id/standings',
		asyncHandler(async (req, res) => {
			const event = await eventDAO.getEventById(req.params.id);
			if (!event) {
				res.status(404).json({ error: 'Event not found' });
				return;
			}
			const standings = await registry.getStandings(event.id);
			res.json({ event, standings, wave: registry.getWaveSnapshot() });
		})
	);

	router.get(
		'/events/api/events/:id/export/:dataset',
		asyncHandler(async (req, res) => {
			const { dataset } = req.params;
			const format = String(req.query.format || 'csv').toLowerCase();
			if (!['standings', 'scores', 'roster', 'all'].includes(dataset)) {
				res.status(400).json({ error: 'Invalid dataset' });
				return;
			}

			const event = await eventDAO.getEventById(req.params.id);
			if (!event) {
				res.status(404).json({ error: 'Event not found' });
				return;
			}

			if (dataset === 'all' || format === 'json') {
				const payload = {
					event,
					exported_at: new Date().toISOString(),
					standings: await registry.getStandings(event.id),
					scores: await eventDAO.listQualScores(event.id),
					roster: await eventDAO.listPlayers(''),
				};
				const data = dataset === 'all' ? payload : payload[dataset];
				res.setHeader(
					'Content-Disposition',
					`attachment; filename="${event.slug}-${dataset}.json"`
				);
				res.json(data);
				return;
			}

			let rows;
			if (dataset === 'standings') {
				rows = await registry.getStandings(event.id);
			} else if (dataset === 'scores') {
				rows = await eventDAO.listQualScores(event.id);
			} else {
				rows = await eventDAO.listPlayers('');
			}

			const cols = buildDatasetColumns(dataset);
			const delimiter = format === 'tsv' ? '\t' : ',';
			const text = toDelimited(rows, cols, delimiter);
			res.type(format === 'tsv' ? 'text/tab-separated-values' : 'text/csv');
			res.setHeader(
				'Content-Disposition',
				`attachment; filename="${event.slug}-${dataset}.${format === 'tsv' ? 'tsv' : 'csv'}"`
			);
			res.send(text);
		})
	);

	router.post(
		'/events/api/events/:id/push-sheet',
		requirePin,
		jsonParser,
		asyncHandler(async (req, res) => {
			const event = await eventDAO.getEventById(req.params.id);
			if (!event) {
				res.status(404).json({ error: 'Event not found' });
				return;
			}
			const url = String(
				req.body?.url || event.config?.webhook?.url || ''
			).trim();
			if (!url) {
				res.status(400).json({ error: 'Webhook URL is required' });
				return;
			}
			let safeUrl;
			try {
				safeUrl = sanitizeAppsScriptWebhookUrl(url);
			} catch (err) {
				res.status(400).json({ error: err.message });
				return;
			}
			const secret = String(
				req.body?.secret ?? event.config?.webhook?.secret ?? ''
			);
			const standings = await registry.getStandings(event.id);
			const scores = await eventDAO.listQualScores(event.id);
			const roster = await eventDAO.listPlayers('');

			const payload = {
				action: req.body?.test ? 'test' : 'sync',
				event: {
					id: event.id,
					slug: event.slug,
					name: event.name,
					status: event.status,
				},
				pushed_at: new Date().toISOString(),
				standings,
				scores,
				roster,
			};

			const headers = { 'Content-Type': 'application/json' };
			if (secret) headers['X-NTC-Webhook-Secret'] = secret;

			const response = await got.post(safeUrl, {
				json: payload,
				headers,
				timeout: { request: 15000 },
				followRedirect: true,
			});

			res.json({
				ok: response.statusCode >= 200 && response.statusCode < 300,
				statusCode: response.statusCode,
				counts: {
					standings: standings.length,
					scores: scores.length,
					roster: roster.length,
				},
				pushed_at: payload.pushed_at,
				responseSnippet: String(response.body || '').slice(0, 300),
			});
		})
	);

	return router;
}
