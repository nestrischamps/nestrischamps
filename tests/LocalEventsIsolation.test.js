import { jest, describe, it, expect, afterEach } from '@jest/globals';
import MatchRoom from '../domains/MatchRoom.js';
import UserDAO from '../daos/UserDAO.js';
import ScoreDAO from '../daos/ScoreDAO.js';
import Game, { setGameRecordedHook } from '../modules/Game.js';
import {
	createLocalEventsRouter,
	sanitizeGoogleSheetsCsvUrl,
	sanitizeAppsScriptWebhookUrl,
} from '../events/routes.js';

describe('MatchRoom station resolver isolation', () => {
	afterEach(() => {
		MatchRoom.setStationResolver(null);
		setGameRecordedHook(null);
		delete global.__ntc_event_name;
		jest.restoreAllMocks();
	});

	it('populates slot from station resolver without mutating global producer user', () => {
		MatchRoom.setStationResolver(stationId =>
			String(stationId) === '1'
				? {
						id: 1001,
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

		expect(room.state.players[0].display_name).toBe('Alice');
		expect(room.state.players[0].country_code).toBe('US');
		expect(room.state.players[0].on_behalf_of_user).toBe('1001');
		expect(stationUser.on_behalf_of_user).toBeUndefined();

		room.close('test');
	});

	it('preserves manual broadcast override when station assignment refreshes', async () => {
		jest.spyOn(UserDAO, 'getUserById').mockResolvedValue({
			id: '1009',
			login: 'override_user',
			display_name: 'Override',
			country_code: 'JP',
			profile_image_url: '',
		});

		MatchRoom.setStationResolver(() => null);
		const owner = { id: '1', login: 'player1' };
		const room = new MatchRoom(owner, 'room-override');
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

		await room.setPlayerOnBehalfOfUser(0, '1009');
		expect(room.state.players[0].manual_override).toBe(true);
		expect(stationUser.on_behalf_of_user).toBeUndefined();

		MatchRoom.refreshStationSlots('1', {
			id: '1002',
			login: 'bob',
			display_name: 'Bob',
			country_code: 'FR',
		});

		// Manual override stays intact
		expect(room.state.players[0].display_name).toBe('Override');
		expect(room.state.players[0].on_behalf_of_user).toBe('1009');

		room.close('test');
	});

	it('formats broadcast display_name with seed prefix when seed is set', async () => {
		MatchRoom.setStationResolver(stationId =>
			String(stationId) === '1'
				? {
						id: 1001,
						seed: 1,
						login: 'alice_nes',
						display_name: 'Alice',
						country_code: 'US',
						profile_image_url: '',
					}
				: String(stationId) === '2'
					? {
							id: 1002,
							seed: null,
							login: 'bob_nes',
							display_name: 'Bob',
							country_code: 'FR',
							profile_image_url: '',
						}
					: null
		);

		const owner = { id: '1', login: 'player1' };
		const room = new MatchRoom(owner, 'room-seeds');
		const mkSocket = id => ({
			send: jest.fn(),
			getPeerId: () => `peer-${id}`,
			on: jest.fn(),
			off: jest.fn(),
		});
		const p1 = {
			id: '1',
			login: 'player1',
			display_name: 'Player 1',
			country_code: '',
			profile_image_url: '',
			getProducer: () => mkSocket('1'),
		};
		const p2 = {
			id: '2',
			login: 'player2',
			display_name: 'Player 2',
			country_code: '',
			profile_image_url: '',
			getProducer: () => mkSocket('2'),
		};
		room.addProducer(p1);
		room.addProducer(p2);
		room.setPlayer(0, '1');
		room.setPlayer(1, '2');

		expect(room.state.players[0].display_name).toBe('1. Alice');
		expect(room.state.players[1].display_name).toBe('Bob');

		jest.spyOn(UserDAO, 'getUserById').mockResolvedValue({
			id: '1003',
			seed: 4,
			login: 'carol',
			display_name: 'Carol',
			country_code: 'SG',
			profile_image_url: '',
		});
		await room.setPlayerOnBehalfOfUser(1, '1003');
		expect(room.state.players[1].display_name).toBe('4. Carol');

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

	it('safely defaults missing country_code and login in profile-card preview route', async () => {
		const router = createLocalEventsRouter({
			eventDAO: {},
			eventBus: {},
			registry: {},
		});
		const layer = router.stack.find(
			s => s.route && s.route.path === '/events/api/profile-card/preview'
		);
		const handler = layer.route.stack[layer.route.stack.length - 1].handle;

		const res = {
			render: jest.fn(),
			status: jest.fn().mockReturnThis(),
			json: jest.fn(),
		};

		await handler({ body: { display_name: 'Alice' } }, res);

		expect(res.render).toHaveBeenCalledWith(
			'profile_card',
			expect.objectContaining({
				user: expect.objectContaining({
					country_code: 'US',
					login: '__user_preview',
					display_name: 'Alice',
				}),
				pbs: {},
			})
		);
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
				'https://docs.google.com/spreadsheets/../../evil?output=csv'
			)
		).toThrow();
		expect(() =>
			sanitizeGoogleSheetsCsvUrl(
				'https://docs.google.com/spreadsheets/d/e/x/pubhtml'
			)
		).toThrow();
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
});
