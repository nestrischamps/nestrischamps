import express from 'express';
import got from 'got';
import { createPinMiddleware } from './rosterRoutes.js';
import {
	HttpError,
	asyncHandler,
	sanitizeAppsScriptWebhookUrl,
} from './httpError.js';

export { sanitizeAppsScriptWebhookUrl };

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

function sanitizePublicEvent(event) {
	if (!event) return event;
	const config = event.config ? { ...event.config } : {};
	if (config.webhook) {
		config.webhook = {
			url: config.webhook.url || '',
			has_secret: Boolean(config.webhook.secret),
		};
	}
	return { ...event, config };
}

function isAllowedAppsScriptRedirect(urlStr) {
	const parsed = new URL(urlStr);
	if (parsed.protocol !== 'https:') return false;
	const host = parsed.hostname.toLowerCase();
	return (
		host === 'script.google.com' || host === 'script.googleusercontent.com'
	);
}

export function createQualifierRouter({
	eventDAO,
	rosterDAO,
	eventBus,
	rosterBus,
	registry,
	onSeedsApplied = () => {},
	adminPin = process.env.LOCAL_EVENTS_ADMIN_PIN || '',
	httpPost = got.post,
}) {
	const router = express.Router();
	const jsonParser = express.json({ limit: '5mb' });
	const requirePin = createPinMiddleware(adminPin);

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

	// ---- Venue Board View ----
	router.get(
		'/view/qual/:slug',
		asyncHandler(async (req, res) => {
			const event = await eventDAO.getEventBySlug(req.params.slug);
			if (!event) {
				res.status(404).send('Event not found');
				return;
			}
			res.render('qual_board', { event: sanitizePublicEvent(event) });
		})
	);

	// ---- Full Event Console SSE Stream ----
	router.get(
		'/events/api/stream',
		asyncHandler(async (_req, res) => {
			let closed = false;
			res.on('close', () => {
				closed = true;
				eventBus.removeClient(res);
			});

			const activeEvent = registry.activeEvent;
			const events = await eventDAO.listEvents();
			const players = await rosterDAO.listPlayers('', activeEvent?.id ?? null);
			const snapshot = {
				events: events.map(sanitizePublicEvent),
				activeEvent: sanitizePublicEvent(activeEvent),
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

			if (closed || res.writableEnded || res.destroyed) return;

			res.writeHead(200, {
				'Content-Type': 'text/event-stream',
				'Cache-Control': 'no-cache, no-transform',
				'Connection': 'keep-alive',
				'X-Accel-Buffering': 'no',
			});
			res.flushHeaders?.();

			if (eventBus.sendTo(res, 'snapshot', snapshot)) {
				eventBus.addClient(res);
			}
		})
	);

	// ---- Events CRUD ----
	router.get(
		'/events/api/events',
		asyncHandler(async (_req, res) => {
			const events = await eventDAO.listEvents();
			res.json({
				events: events.map(sanitizePublicEvent),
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
				res.status(201).json({ event: sanitizePublicEvent(activated) });
				return;
			}
			const safeEvent = sanitizePublicEvent(event);
			eventBus.broadcast('event:updated', { event: safeEvent });
			res.status(201).json({ event: safeEvent });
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
			if (
				event.status === 'active' &&
				String(registry.activeEvent?.id) !== String(event.id)
			) {
				await registry.setActiveEvent(event);
			} else {
				await registry.reloadActiveEventMeta(event);
			}
			res.json({ event: sanitizePublicEvent(event) });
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
			res.json({ event: sanitizePublicEvent(event) });
		})
	);

	// ---- Seeding & PB Approvals ----
	router.post(
		'/events/api/events/:id/apply-seeds',
		requirePin,
		jsonParser,
		asyncHandler(async (req, res) => {
			const standings = await registry.getStandings(req.params.id, {
				force: true,
			});
			const seedAssignments = standings.map(row => ({
				player_id: row.player_id,
				seed: row.rank,
			}));
			const result = await rosterDAO.applySeeds(
				seedAssignments,
				req.params.id,
				{ clearOthers: true }
			);
			const isActive =
				registry.activeEvent &&
				String(registry.activeEvent.id) === String(req.params.id);
			if (isActive) {
				const players = await registry.refreshPlayersCache();
				onSeedsApplied(players, result.updatedIds);
				rosterBus?.broadcast('players:updated', { players });
				eventBus.broadcast('players:updated', { players });
			}
			await broadcastStandings(req.params.id);
			res.json({ updated: result.updated, seeds: seedAssignments });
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
			const action = req.body?.action;
			if (action !== 'approve' && action !== 'ignore') {
				throw new HttpError(400, 'action must be "approve" or "ignore"');
			}
			const approved = action === 'approve';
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
			const player = await rosterDAO.getPlayerById(
				req.body?.player_id,
				event.id,
				{ requireMembership: true }
			);
			if (!player) {
				throw new HttpError(
					400,
					'Valid player_id enrolled in this event is required'
				);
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
				req.body?.reason,
				{ pbApproved: event.config?.pb_mode === 'auto' }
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
			const isActive =
				registry.activeEvent &&
				String(registry.activeEvent.id) === String(event.id);
			res.json({
				event: sanitizePublicEvent(event),
				standings,
				wave: isActive ? registry.getWaveSnapshot() : { status: 'idle' },
			});
		})
	);

	router.get(
		'/events/api/events/:id/export/:dataset',
		asyncHandler(async (req, res) => {
			const { dataset } = req.params;
			const format = String(req.query.format || 'csv').toLowerCase();
			if (!['standings', 'scores', 'roster', 'all'].includes(dataset)) {
				throw new HttpError(400, 'Invalid dataset');
			}

			const event = await eventDAO.getEventById(req.params.id);
			if (!event) {
				res.status(404).json({ error: 'Event not found' });
				return;
			}

			if (dataset === 'all' || format === 'json') {
				const payload = {
					event: sanitizePublicEvent(event),
					exported_at: new Date().toISOString(),
					standings: await registry.getStandings(event.id),
					scores: await eventDAO.listQualScores(event.id),
					roster: await rosterDAO.listPlayers('', event.id),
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
				rows = await rosterDAO.listPlayers('', event.id);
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
				throw new HttpError(400, 'Webhook URL is required');
			}
			const safeUrl = sanitizeAppsScriptWebhookUrl(url);
			const secret = String(
				req.body?.secret ?? event.config?.webhook?.secret ?? ''
			);
			const standings = await registry.getStandings(event.id);
			const scores = await eventDAO.listQualScores(event.id);
			const roster = await rosterDAO.listPlayers('', event.id);

			const payload = {
				action: req.body?.test ? 'test' : 'sync',
				...(secret ? { secret } : {}),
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

			const response = await httpPost(safeUrl, {
				json: payload,
				headers: { 'Content-Type': 'application/json' },
				timeout: { request: 15000 },
				followRedirect: true,
				throwHttpErrors: false,
				maxRedirects: 5,
				hooks: {
					beforeRedirect: [
						options => {
							if (!isAllowedAppsScriptRedirect(options.url.href)) {
								throw new HttpError(
									400,
									'Webhook redirected to disallowed host'
								);
							}
						},
					],
				},
			});

			const rawBody = String(response.body || '');
			let parsedBody;
			try {
				parsedBody = JSON.parse(rawBody);
			} catch (_err) {
				parsedBody = null;
			}

			const accepted =
				response.statusCode >= 200 &&
				response.statusCode < 300 &&
				parsedBody?.ok === true;

			if (!accepted) {
				res.status(502).json({
					ok: false,
					statusCode: response.statusCode,
					error:
						parsedBody?.error ||
						`Apps Script rejected push (${rawBody.slice(0, 120) || 'invalid response'})`,
					responseSnippet: rawBody.slice(0, 300),
				});
				return;
			}

			res.json({
				ok: true,
				statusCode: response.statusCode,
				counts: {
					standings: standings.length,
					scores: scores.length,
					roster: roster.length,
				},
				pushed_at: payload.pushed_at,
				responseSnippet: rawBody.slice(0, 300),
			});
		})
	);

	return router;
}
