import { EventEmitter } from 'node:events';
import { jest, describe, it, expect, afterEach } from '@jest/globals';
import User from '../domains/User.js';
import UserDAO from '../daos/UserDAO.js';
import MatchRoom from '../domains/MatchRoom.js';
import { EventBus } from '../events/EventBus.js';
import {
	createRosterRouter,
	sanitizeGoogleSheetsCsvUrl,
} from '../events/rosterRoutes.js';

function findRouteHandler(router, method, path) {
	const layer = router.stack.find(
		s => s.route && s.route.path === path && s.route.methods[method]
	);
	return layer.route.stack.map(s => s.handle);
}

describe('Roster routes, cache sync, and EventBus safety', () => {
	afterEach(() => {
		jest.restoreAllMocks();
	});

	it('restricts CSV URLs to HTTPS Google Sheets CSV exports', () => {
		const pubUrl =
			'https://docs.google.com/spreadsheets/d/e/2PACX-1vTest/pub?gid=0&single=true&output=csv';
		expect(sanitizeGoogleSheetsCsvUrl(pubUrl)).toBe(pubUrl);

		const exportUrl =
			'https://docs.google.com/spreadsheets/d/1ABC_123/export?format=csv&gid=0';
		expect(sanitizeGoogleSheetsCsvUrl(exportUrl)).toBe(exportUrl);

		expect(() =>
			sanitizeGoogleSheetsCsvUrl(
				'http://docs.google.com/spreadsheets/d/e/x/pub?output=csv'
			)
		).toThrow();
		expect(() =>
			sanitizeGoogleSheetsCsvUrl(
				'https://evil.example/spreadsheets/d/e/x/pub?output=csv'
			)
		).toThrow();
		expect(() =>
			sanitizeGoogleSheetsCsvUrl(
				'https://docs.google.com/spreadsheets/d/../pub?output=csv'
			)
		).toThrow();
		expect(() =>
			sanitizeGoogleSheetsCsvUrl(
				'https://docs.google.com/spreadsheets/d/e/x/pubhtml'
			)
		).toThrow();
	});

	it('enforces optional PIN middleware on mutating routes', async () => {
		const router = createRosterRouter({
			rosterDAO: {},
			rosterBus: new EventBus(),
			adminPin: '2468',
		});
		const [requirePin] = findRouteHandler(
			router,
			'post',
			'/events/api/players'
		);

		const next = jest.fn();
		const res = {
			status: jest.fn().mockReturnThis(),
			json: jest.fn(),
		};

		requirePin({ headers: {}, query: { pin: '2468' } }, res, next);
		expect(res.status).toHaveBeenCalledWith(401);
		expect(next).not.toHaveBeenCalled();

		requirePin({ headers: { 'x-event-pin': '2468' }, query: {} }, res, next);
		expect(next).toHaveBeenCalledTimes(1);
	});

	it('renders profile card preview with is_public set to false', async () => {
		const router = createRosterRouter({
			rosterDAO: {},
			rosterBus: new EventBus(),
		});
		const handlers = findRouteHandler(
			router,
			'post',
			'/events/api/profile-card/preview'
		);
		const handler = handlers[handlers.length - 1];

		const res = {
			render: jest.fn(),
			status: jest.fn().mockReturnThis(),
			json: jest.fn(),
		};

		await handler({ body: { display_name: 'Alice', city: '' } }, res);

		expect(res.render).toHaveBeenCalledWith(
			'profile_card',
			expect.objectContaining({
				is_public: false,
				user: expect.objectContaining({
					country_code: 'US',
					login: '__user_preview',
					display_name: 'Alice',
					city: '',
				}),
				pbs: {},
			})
		);
	});

	it('does not leak SSE client if disconnected while snapshot query is pending', async () => {
		let resolvePlayers;
		const rosterDAO = {
			listPlayers: jest.fn(
				() =>
					new Promise(resolve => {
						resolvePlayers = resolve;
					})
			),
		};
		const rosterBus = new EventBus();
		const router = createRosterRouter({
			rosterDAO,
			rosterBus,
			getActiveEventId: async () => 1,
		});
		const [handler] = findRouteHandler(
			router,
			'get',
			'/events/api/roster/stream'
		);

		const req = new EventEmitter();
		const res = new EventEmitter();
		res.writeHead = jest.fn();
		res.flushHeaders = jest.fn();
		res.write = jest.fn();
		res.writableEnded = false;
		res.destroyed = false;

		handler(req, res);
		await new Promise(resolve => setImmediate(resolve));
		res.emit('close');
		resolvePlayers([]);
		await new Promise(resolve => setImmediate(resolve));

		expect(rosterBus.clientCount).toBe(0);
		expect(res.writeHead).not.toHaveBeenCalled();
		expect(res.write).not.toHaveBeenCalled();
	});

	it('returns 500 cleanly if initial SSE snapshot query throws', async () => {
		jest.spyOn(console, 'error').mockImplementation(() => {});
		const rosterDAO = {
			listPlayers: jest.fn(async () => {
				throw new Error('db offline');
			}),
		};
		const rosterBus = new EventBus();
		const router = createRosterRouter({
			rosterDAO,
			rosterBus,
			getActiveEventId: async () => 1,
		});
		const [handler] = findRouteHandler(
			router,
			'get',
			'/events/api/roster/stream'
		);

		let resolveDone;
		const done = new Promise(resolve => {
			resolveDone = resolve;
		});
		const req = new EventEmitter();
		const res = new EventEmitter();
		res.headersSent = false;
		res.writeHead = jest.fn(() => {
			res.headersSent = true;
		});
		res.status = jest.fn().mockReturnThis();
		res.json = jest.fn(() => resolveDone());

		handler(req, res);
		await done;

		expect(res.writeHead).not.toHaveBeenCalled();
		expect(res.status).toHaveBeenCalledWith(500);
		expect(rosterBus.clientCount).toBe(0);
	});

	it('skips destroyed responses in EventBus', () => {
		const bus = new EventBus();
		const liveRes = new EventEmitter();
		liveRes.write = jest.fn();
		liveRes.writableEnded = false;
		liveRes.destroyed = false;

		const deadRes = new EventEmitter();
		deadRes.write = jest.fn();
		deadRes.writableEnded = true;
		deadRes.destroyed = false;

		bus.addClient(liveRes);
		bus.addClient(deadRes);
		expect(bus.clientCount).toBe(1);

		liveRes.destroyed = true;
		bus.broadcast('players:updated', { players: [] });
		expect(bus.clientCount).toBe(0);
		expect(liveRes.write).not.toHaveBeenCalled();
	});

	it('clears cached User fields when updated to empty strings', () => {
		const user = new User({
			id: 1001,
			login: 'alice',
			secret: 'sec-1',
			country_code: 'SG',
			city: 'Central',
			rival: 'Bob',
			rival_reason: 'Fast',
			interests: 'Tetris',
		});

		user.updateUserFields({
			id: 1001,
			login: 'alice',
			secret: 'sec-1',
			country_code: '',
			city: '',
			rival: '',
			rival_reason: '',
			interests: '',
		});

		expect(user.city).toBe('');
		expect(user.rival).toBe('');
		expect(user.rival_reason).toBe('');
		expect(user.interests).toBe('');
		// Empty DB country_code preserves existing/default US so flag SVG stays valid
		expect(user.country_code).toBe('SG');

		user._onExpired();
	});

	it('updates UserDAO login index and applies event seed via MatchRoom.setSeedResolver', async () => {
		const user = new User({
			id: 1055,
			login: 'old_login',
			secret: 'sec-1055',
			display_name: 'Alice',
			country_code: 'US',
			twitch_login: 'alice_tv',
		});
		UserDAO.addUser(user);

		UserDAO.syncCachedUser(
			{
				id: 1055,
				login: 'new_login',
				secret: 'sec-1055',
				display_name: 'Alice',
				country_code: 'JP',
				city: '',
			},
			'old_login'
		);

		expect(UserDAO.users_by_login.get('old_login')).toBeUndefined();
		expect(UserDAO.users_by_login.get('new_login')).toBe(user);
		expect(user.twitch_login).toBe('alice_tv');
		expect(user.seed).toBeUndefined();

		jest.spyOn(UserDAO, 'getUserById').mockResolvedValue(user);
		MatchRoom.setSeedResolver(id => (String(id) === '1055' ? 3 : null));

		const owner = { id: '1', login: 'player1' };
		const room = new MatchRoom(owner, 'room-refresh-test');
		await room.setPlayerOnBehalfOfUser(0, '1055');
		expect(room.state.players[0].display_name).toBe('3. Alice');
		expect(room.state.players[0].login).toBe('new_login');

		const changed = room.refreshParticipantSlots({
			id: 1055,
			login: 'new_login',
			display_name: 'Alice',
			seed: 4,
			country_code: 'SG',
		});

		expect(changed).toBe(true);
		expect(room.state.players[0].display_name).toBe('4. Alice');
		expect(room.state.players[0].country_code).toBe('SG');

		// Omitting seed falls back to MatchRoom._seedResolver instead of stripping it
		room.refreshParticipantSlots({
			id: 1055,
			login: 'new_login',
			display_name: 'Alice',
			country_code: 'SG',
		});
		expect(room.state.players[0].display_name).toBe('3. Alice');

		// Explicit null clears the seed
		room.refreshParticipantSlots({
			id: 1055,
			login: 'new_login',
			display_name: 'Alice',
			seed: null,
			country_code: 'SG',
		});
		expect(room.state.players[0].display_name).toBe('Alice');

		MatchRoom.setSeedResolver(null);
		room.close('test');
		UserDAO.removeUser(user);
		user._onExpired();
	});
});
