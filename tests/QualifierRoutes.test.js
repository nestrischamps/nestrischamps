import { EventEmitter } from 'node:events';
import { jest, describe, it, expect, afterEach } from '@jest/globals';
import MatchRoom from '../domains/MatchRoom.js';
import UserDAO from '../daos/UserDAO.js';
import ScoreDAO from '../daos/ScoreDAO.js';
import Game, { setGameRecordedHook } from '../modules/Game.js';
import { EventBus } from '../events/EventBus.js';
import {
	createQualifierRouter,
	sanitizeAppsScriptWebhookUrl,
} from '../events/qualifierRoutes.js';

function findRouteHandler(router, method, path) {
	const layer = router.stack.find(
		s => s.route && s.route.path === path && s.route.methods[method]
	);
	return layer.route.stack.map(s => s.handle);
}

describe('Qualifier routes, webhook verification, and MatchRoom station resolver', () => {
	afterEach(() => {
		MatchRoom.setStationResolver(null);
		setGameRecordedHook(null);
		delete global.__ntc_event_name;
		jest.restoreAllMocks();
	});

	it('restricts webhook URLs to HTTPS Google Apps Script web app endpoints', () => {
		const valid = 'https://script.google.com/macros/s/AKfycbxTest_123/exec';
		expect(sanitizeAppsScriptWebhookUrl(valid)).toBe(valid);

		expect(() =>
			sanitizeAppsScriptWebhookUrl(
				'http://script.google.com/macros/s/AKfycbx/exec'
			)
		).toThrow();
		expect(() =>
			sanitizeAppsScriptWebhookUrl('https://evil.example/macros/s/AKfycbx/exec')
		).toThrow();
		expect(() =>
			sanitizeAppsScriptWebhookUrl('https://script.google.com/other/path')
		).toThrow();
	});

	it('sends secret in JSON body and returns 502 when Apps Script rejects push', async () => {
		const httpPost = jest
			.fn()
			.mockResolvedValueOnce({ statusCode: 200, body: 'Unauthorized' })
			.mockResolvedValueOnce({
				statusCode: 200,
				body: JSON.stringify({ ok: true }),
			});

		const event = {
			id: 1,
			slug: 'sg-regional',
			name: 'SG Regional',
			status: 'active',
			config: {
				webhook: {
					url: 'https://script.google.com/macros/s/AKfycbxTest_123/exec',
					secret: 'top-secret',
				},
			},
		};
		const router = createQualifierRouter({
			eventDAO: {
				getEventById: jest.fn(async () => event),
				listQualScores: jest.fn(async () => []),
			},
			rosterDAO: {
				listPlayers: jest.fn(async () => []),
			},
			eventBus: new EventBus(),
			rosterBus: new EventBus(),
			registry: {
				getStandings: jest.fn(async () => []),
			},
			httpPost,
		});

		const handlers = findRouteHandler(
			router,
			'post',
			'/events/api/events/:id/push-sheet'
		);
		const handler = handlers[handlers.length - 1];

		const makeRes = () => {
			let resolveDone;
			const done = new Promise(resolve => {
				resolveDone = resolve;
			});
			const res = {
				status: jest.fn().mockReturnThis(),
				json: jest.fn(() => resolveDone()),
				headersSent: false,
				done,
			};
			return res;
		};

		const res1 = makeRes();
		handler({ params: { id: '1' }, body: { test: true } }, res1);
		await res1.done;
		expect(httpPost.mock.calls[0][1].json.secret).toBe('top-secret');
		expect(res1.status).toHaveBeenCalledWith(502);
		expect(res1.json).toHaveBeenCalledWith(
			expect.objectContaining({ ok: false })
		);

		const res2 = makeRes();
		handler({ params: { id: '1' }, body: { test: true } }, res2);
		await res2.done;
		expect(res2.json).toHaveBeenCalledWith(
			expect.objectContaining({ ok: true, statusCode: 200 })
		);
	});

	it('does not leak SSE client if disconnected while snapshot queries are pending', async () => {
		let resolveEvents;
		const eventBus = new EventBus();
		const router = createQualifierRouter({
			eventDAO: {
				listEvents: jest.fn(
					() =>
						new Promise(resolve => {
							resolveEvents = resolve;
						})
				),
				listQualScores: jest.fn(async () => []),
				getPendingPBs: jest.fn(async () => []),
			},
			rosterDAO: {
				listPlayers: jest.fn(async () => []),
			},
			eventBus,
			rosterBus: new EventBus(),
			registry: {
				activeEvent: null,
				getWaveSnapshot: () => ({ status: 'idle' }),
				getStationsSnapshot: () => [],
			},
		});
		const [handler] = findRouteHandler(router, 'get', '/events/api/stream');

		const req = new EventEmitter();
		const res = new EventEmitter();
		res.writeHead = jest.fn();
		res.flushHeaders = jest.fn();
		res.write = jest.fn();
		res.writableEnded = false;
		res.destroyed = false;

		handler(req, res);
		res.emit('close');
		resolveEvents([]);
		await new Promise(resolve => setImmediate(resolve));

		expect(eventBus.clientCount).toBe(0);
		expect(res.write).not.toHaveBeenCalled();
	});

	it('populates slot from station resolver and preserves manual override on refreshStationSlot', async () => {
		jest.spyOn(UserDAO, 'getUserById').mockResolvedValue({
			id: '1009',
			login: 'override_user',
			display_name: 'Override',
			country_code: 'JP',
			profile_image_url: '',
		});

		MatchRoom.setStationResolver(stationId =>
			String(stationId) === '1'
				? {
						id: 1001,
						seed: 2,
						login: 'alice_nes',
						display_name: 'Alice',
						country_code: 'US',
						profile_image_url: '',
					}
				: null
		);

		const owner = { id: '1', login: 'player1' };
		const room = new MatchRoom(owner, 'room-test');
		const prodSocket = {
			send: jest.fn(),
			getPeerId: () => 'peer-1',
			on: jest.fn(),
			off: jest.fn(),
		};
		const stationUser = {
			id: '1',
			login: 'player1',
			display_name: 'Player 1',
			country_code: '',
			profile_image_url: '',
			getProducer: () => prodSocket,
		};

		room.addProducer(stationUser);
		room.setPlayer(0, '1');

		expect(room.state.players[0].display_name).toBe('2. Alice');
		expect(room.state.players[0].on_behalf_of_user).toBe('1001');
		expect(stationUser.on_behalf_of_user).toBeUndefined();

		await room.setPlayerOnBehalfOfUser(0, '1009');
		expect(room.state.players[0].manual_override).toBe(true);

		const changed = room.refreshStationSlot('1', {
			id: '1002',
			login: 'bob',
			display_name: 'Bob',
			country_code: 'FR',
		});
		expect(changed).toBe(false);
		expect(room.state.players[0].display_name).toBe('Override');

		room.close('test');
	});

	it('leaves Game.recordGame on the no-hook path when hook is null', async () => {
		setGameRecordedHook(null);
		delete global.__ntc_event_name;

		jest.spyOn(ScoreDAO, 'recordGame').mockResolvedValue(777);
		const qualSpy = jest
			.spyOn(ScoreDAO, 'recordQualResult')
			.mockResolvedValue(true);

		const user = { id: '1', login: 'player1', send: jest.fn() };
		const game = new Game(user, { competition: false });
		await game.recordGame({ score: 500000, start_level: 18, lines: 100 });

		expect(qualSpy).not.toHaveBeenCalled();
	});

	it('strips webhook secret from public venue board and standings endpoints', async () => {
		const eventWithSecret = {
			id: 1,
			slug: 'sg-regional',
			name: 'SG Regional',
			status: 'active',
			config: {
				cutline: 32,
				webhook: {
					url: 'https://script.google.com/macros/s/AKfycbxTest/exec',
					secret: 'super-secret',
				},
			},
		};
		const router = createQualifierRouter({
			eventDAO: {
				getEventBySlug: jest.fn(async () => eventWithSecret),
				getEventById: jest.fn(async () => eventWithSecret),
			},
			rosterDAO: { listPlayers: jest.fn(async () => []) },
			eventBus: new EventBus(),
			rosterBus: new EventBus(),
			registry: {
				activeEvent: eventWithSecret,
				getStandings: jest.fn(async () => []),
				getWaveSnapshot: () => ({ status: 'running' }),
			},
		});

		const [boardHandler] = findRouteHandler(router, 'get', '/view/qual/:slug');
		const boardRes = { render: jest.fn(), status: jest.fn().mockReturnThis() };
		await new Promise(resolve => {
			boardRes.render.mockImplementation(() => resolve());
			boardHandler({ params: { slug: 'sg-regional' } }, boardRes);
		});
		expect(boardRes.render.mock.calls[0][1].event.config.webhook).toEqual({
			url: 'https://script.google.com/macros/s/AKfycbxTest/exec',
			has_secret: true,
		});

		const [standingsHandler] = findRouteHandler(
			router,
			'get',
			'/events/api/events/:id/standings'
		);
		const standRes = { json: jest.fn(), status: jest.fn().mockReturnThis() };
		await new Promise(resolve => {
			standRes.json.mockImplementation(() => resolve());
			standingsHandler({ params: { id: '1' } }, standRes);
		});
		expect(standRes.json.mock.calls[0][0].event.config.webhook).toEqual({
			url: 'https://script.google.com/macros/s/AKfycbxTest/exec',
			has_secret: true,
		});
	});

	it('redacts webhook secrets on GET /events/api/events and /events/api/stream', async () => {
		const eventWithSecret = {
			id: 1,
			slug: 'sg-regional',
			name: 'SG Regional',
			status: 'active',
			config: {
				webhook: {
					url: 'https://script.google.com/macros/s/AKfycbxTest/exec',
					secret: 'super-secret',
				},
			},
		};
		const router = createQualifierRouter({
			eventDAO: {
				listEvents: jest.fn(async () => [eventWithSecret]),
				listQualScores: jest.fn(async () => []),
				getPendingPBs: jest.fn(async () => []),
			},
			rosterDAO: { listPlayers: jest.fn(async () => []) },
			eventBus: new EventBus(),
			rosterBus: new EventBus(),
			registry: {
				activeEvent: eventWithSecret,
				getStandings: jest.fn(async () => []),
				getWaveSnapshot: () => ({ status: 'running' }),
				getStationsSnapshot: () => [],
			},
		});

		const [eventsHandler] = findRouteHandler(
			router,
			'get',
			'/events/api/events'
		);
		const evRes = { json: jest.fn(), status: jest.fn().mockReturnThis() };
		await new Promise(resolve => {
			evRes.json.mockImplementation(() => resolve());
			eventsHandler({}, evRes);
		});
		expect(
			evRes.json.mock.calls[0][0].events[0].config.webhook.secret
		).toBeUndefined();
		expect(
			evRes.json.mock.calls[0][0].events[0].config.webhook.has_secret
		).toBe(true);

		const [streamHandler] = findRouteHandler(
			router,
			'get',
			'/events/api/stream'
		);
		const req = new EventEmitter();
		const sseRes = new EventEmitter();
		let payloadText = '';
		sseRes.writeHead = jest.fn();
		sseRes.flushHeaders = jest.fn();
		sseRes.write = jest.fn(chunk => {
			payloadText += chunk;
		});
		sseRes.writableEnded = false;
		sseRes.destroyed = false;

		streamHandler(req, sseRes);
		await new Promise(resolve => setImmediate(resolve));
		expect(payloadText).not.toContain('super-secret');
		expect(payloadText).toContain('"has_secret":true');
		sseRes.emit('close');
	});

	it('uses tied ranks and clearOthers on apply-seeds, and rejects invalid PB action', async () => {
		const applySeeds = jest.fn(async () => ({
			updated: 2,
			updatedIds: [1, 2],
		}));
		const router = createQualifierRouter({
			eventDAO: {
				getPendingPBs: jest.fn(async () => []),
			},
			rosterDAO: {
				applySeeds,
			},
			eventBus: new EventBus(),
			rosterBus: new EventBus(),
			registry: {
				activeEvent: { id: 1 },
				getStandings: jest.fn(async () => [
					{ player_id: 1001, rank: 1 },
					{ player_id: 1002, rank: 1 },
					{ player_id: 1003, rank: 3 },
				]),
				refreshPlayersCache: jest.fn(async () => []),
				invalidateStandings: jest.fn(),
			},
		});

		const seedHandlers = findRouteHandler(
			router,
			'post',
			'/events/api/events/:id/apply-seeds'
		);
		const seedRes = { json: jest.fn(), status: jest.fn().mockReturnThis() };
		await new Promise(resolve => {
			seedRes.json.mockImplementation(() => resolve());
			seedHandlers[seedHandlers.length - 1](
				{ params: { id: '1' }, body: {} },
				seedRes
			);
		});
		expect(applySeeds).toHaveBeenCalledWith(
			[
				{ player_id: 1001, seed: 1 },
				{ player_id: 1002, seed: 1 },
				{ player_id: 1003, seed: 3 },
			],
			'1',
			{ clearOthers: true }
		);

		const pbHandlers = findRouteHandler(
			router,
			'post',
			'/events/api/events/:id/pb/:qualScoreId'
		);
		const pbRes = {
			status: jest.fn().mockReturnThis(),
			json: jest.fn(),
			headersSent: false,
		};
		await new Promise(resolve => {
			pbRes.json.mockImplementation(() => resolve());
			pbHandlers[pbHandlers.length - 1](
				{ params: { id: '1', qualScoreId: '5' }, body: { action: 'typo' } },
				pbRes
			);
		});
		expect(pbRes.status).toHaveBeenCalledWith(400);
	});

	it('clears prior player avatar and country when refreshStationSlot reassigns a seat', () => {
		const owner = { id: '1', login: 'player1' };
		const room = new MatchRoom(owner, 'room-avatar-clear');
		room.state.players[0].id = '1';
		room.state.players[0].profile_image_url = 'https://example.com/a.png';
		room.state.players[0].country_code = 'US';

		room.refreshStationSlot('1', {
			id: 1002,
			login: 'bob',
			display_name: 'Bob',
			country_code: '',
			profile_image_url: '',
		});

		expect(room.state.players[0].profile_image_url).toBe('');
		expect(room.state.players[0].country_code).toBe('');
		room.close('test');
	});

	it('returns 410 on legacy /system/qual routes when game hook is active', async () => {
		const { default: systemRouter } = await import('../routes/system.js');
		setGameRecordedHook(() => {});
		const [startHandler] = findRouteHandler(
			systemRouter,
			'get',
			'/qual/:name/start'
		);
		const res = {
			status: jest.fn().mockReturnThis(),
			json: jest.fn(),
			sendStatus: jest.fn(),
		};
		startHandler({ params: { name: 'old' } }, res);
		expect(res.status).toHaveBeenCalledWith(410);
	});
});
