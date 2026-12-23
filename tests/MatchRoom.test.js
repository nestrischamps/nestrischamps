import EventEmitter from 'events';
import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import MatchRoom from '../domains/MatchRoom.js';
import Producer from '../domains/Producer.js';
import Connection from '../modules/Connection.js';
import BinaryFrame from '../public/js/BinaryFrame.js';
import UserDAO from '../daos/UserDAO.js';
import { getLayoutCapabilities } from '../modules/layout_capabilities.js';

class MockConnection extends EventEmitter {
	constructor(id = 'conn1', user = null, meta = {}) {
		super();
		this.id = id;
		this.user = user;
		this.meta = meta;
		this.sent = [];
		this.kicked = [];
	}

	send(msg) {
		this.sent.push(msg);
	}

	kick(reason) {
		this.kicked.push(reason);
	}
}

function makeMockUser(id, login, opts = {}) {
	const user = {
		id,
		login,
		display_name: opts.display_name ?? login,
		country_code: opts.country_code ?? 'US',
		profile_image_url: opts.profile_image_url ?? '',
		vdo_ninja_url: opts.vdo_ninja_url ?? '',
		match_room_join_ts: opts.match_room_join_ts ?? Date.now(),
	};
	const producer = new Producer(user);
	const conn = new MockConnection(`peer_${id}`, user);
	producer.setConnection(conn, {
		match: true,
		competition: true,
		remote_calibration: !!opts.remote_calibration,
	});
	user.getProducer = () => producer;
	return { user, producer, conn };
}

function makeV5BinaryFrame({
	is_ready = false,
	gameMode = 3,
	gameModeState = 0,
	playState = 0,
	gameid = 1,
	field = null,
} = {}) {
	return BinaryFrame.encode({
		version: 5,
		subtype: 0,
		player_num: 0,
		gameid,
		ctime: 100,
		memory: {
			is_ready,
			gameMode,
			gameModeState,
			playState,
			frameCounter: 1,
			score: 0,
			lines: 0,
			level: 18,
			field: field || Array(200).fill(0),
		},
	});
}

function makeV4BinaryFrame({ gameid = 1, field = null, score = 0 } = {}) {
	return BinaryFrame.encode({
		version: 4,
		game_type: BinaryFrame.GAME_TYPE.CLASSIC,
		player_num: 0,
		gameid,
		ctime: 100,
		lines: 0,
		level: 18,
		score,
		instant_das: 0,
		preview: 'T',
		cur_piece_das: 0,
		cur_piece: 'T',
		field: field || Array(200).fill(0),
	});
}

describe('getLayoutCapabilities', () => {
	it('classifies dual_match, single_match, and group layouts with accurate feature flags', () => {
		expect(getLayoutCapabilities('ctwc23')).toEqual({
			layout: 'ctwc23',
			topology: 'dual_match',
			players: 4,
			concurrent_2_matches: true,
			supports_runways: true,
			supports_focus: false,
			supports_hearts: true,
			custom_curtain: true,
		});

		expect(getLayoutCapabilities('ctm_1080')).toEqual({
			layout: 'ctm_1080',
			topology: 'single_match',
			players: 2,
			concurrent_2_matches: false,
			supports_runways: false,
			supports_focus: false,
			supports_hearts: true,
			custom_curtain: false,
		});

		expect(getLayoutCapabilities('battleroyale')).toEqual({
			layout: 'battleroyale',
			topology: 'group',
			players: 8,
			concurrent_2_matches: false,
			supports_runways: false,
			supports_focus: false,
			supports_hearts: false,
			custom_curtain: false,
		});

		expect(getLayoutCapabilities('compact2to4', { _players: 4 })).toEqual({
			layout: 'compact2to4',
			topology: 'group',
			players: 4,
			concurrent_2_matches: false,
			supports_runways: false,
			supports_focus: false,
			supports_hearts: true,
			custom_curtain: false,
		});

		expect(getLayoutCapabilities('league')).toEqual({
			layout: 'league',
			topology: 'single_match',
			players: 2,
			concurrent_2_matches: false,
			supports_runways: false,
			supports_focus: true,
			supports_hearts: true,
			custom_curtain: true,
		});

		expect(getLayoutCapabilities('league25')).toEqual({
			layout: 'league25',
			topology: 'single_match',
			players: 2,
			concurrent_2_matches: false,
			supports_runways: false,
			supports_focus: false,
			supports_hearts: true,
			custom_curtain: true,
		});

		expect(getLayoutCapabilities('vdocams')).toEqual({
			layout: 'vdocams',
			topology: 'group',
			players: 8,
			concurrent_2_matches: false,
			supports_runways: false,
			supports_focus: true,
			supports_hearts: false,
			custom_curtain: false,
		});

		expect(getLayoutCapabilities(null)).toEqual({
			layout: null,
			topology: 'single_match',
			players: 2,
			concurrent_2_matches: false,
			supports_runways: false,
			supports_focus: false,
			supports_hearts: true,
			custom_curtain: false,
		});
	});
});

describe('MatchRoom', () => {
	let owner;
	let room;
	let adminConn;

	beforeEach(() => {
		owner = { id: 'owner1', login: 'owner' };
		room = new MatchRoom(owner, 'room1');
		adminConn = new MockConnection('admin_conn', owner);
		room.setAdmin(adminConn);
		adminConn.sent.length = 0;
	});

	it('decouples player roster from connected view layout topology and supports grow-only ensurePlayerSlots', async () => {
		const ctwcView = new MockConnection('v1', owner, { _layout: 'ctwc23' });
		room.addView(ctwcView, true);

		expect(room.state.layout_capabilities.topology).toBe('dual_match');
		expect(room.state.concurrent_2_matches).toBe(true);
		// Roster remains at 2 until operator explicitly expands via addPlayer / ensurePlayerSlots
		expect(room.state.players).toHaveLength(2);

		await room.handleAdminMessage(['ensurePlayerSlots', 4]);
		expect(room.state.players).toHaveLength(4);

		const brView = new MockConnection('v2', owner, {
			_layout: 'battleroyale',
			_players: '8',
		});
		room.addView(brView, true);

		expect(room.state.layout_capabilities.topology).toBe('group');
		expect(room.state.concurrent_2_matches).toBe(false);
		expect(room.state.players).toHaveLength(4);

		await room.handleAdminMessage(['ensurePlayerSlots', 8]);
		expect(room.state.players).toHaveLength(8);

		// ensurePlayerSlots with smaller count or switching to 2p layout never shrinks existing slots
		await room.handleAdminMessage(['ensurePlayerSlots', 2]);
		const ctmView = new MockConnection('v3', owner, { _layout: 'ctm_1080' });
		room.addView(ctmView, true);
		expect(room.state.layout_capabilities.topology).toBe('single_match');
		expect(room.state.players).toHaveLength(8);
	});

	it('updates producer and player capabilities when setCapabilities arrives and clears on disconnect', () => {
		const { user, conn } = makeMockUser('u1', 'alice');
		room.addProducer(user);
		room.setPlayer(0, 'u1');
		adminConn.sent.length = 0;

		conn.emit('message', [
			'setCapabilities',
			{
				capture_type: 'everdrive',
				protocol: 'v5_slice',
				firmware_gen: 'gen2',
				remote_calibration: false,
				can_set_seed: true,
				can_set_player_tag: true,
				can_send_input: true,
			},
		]);

		expect(room.state.players[0].capabilities).toEqual({
			capture_type: 'everdrive',
			protocol: 'v5_slice',
			firmware_gen: 'gen2',
			remote_calibration: false,
			can_restart_ocr: false,
			can_set_seed: true,
			can_set_player_tag: true,
			can_send_input: true,
		});

		const lastStateMsg = adminConn.sent.findLast(m => m[0] === 'state');
		expect(lastStateMsg).toBeDefined();
		expect(lastStateMsg[1].producers[0].capabilities.can_set_seed).toBe(true);

		// Disconnect clears command capabilities
		conn.emit('close');
		expect(room.state.players[0].capabilities.can_set_seed).toBe(false);
		expect(room.state.players[0].capabilities.protocol).toBeNull();
	});

	it('extracts V5 is_ready bit and forwards setReady to admin only on transitions', () => {
		const view = new MockConnection('view1', owner, { _layout: 'ctm_1080' });
		room.addView(view, true);

		const { user } = makeMockUser('u1', 'alice');
		room.addProducer(user);
		room.setPlayer(0, 'u1');
		adminConn.sent.length = 0;

		const notReady = makeV5BinaryFrame({ is_ready: false });
		const ready = makeV5BinaryFrame({ is_ready: true });

		room.handleProducerMessage(user, notReady);
		expect(adminConn.sent).toEqual([]);

		room.handleProducerMessage(user, ready);
		room.handleProducerMessage(user, ready); // duplicate should not re-emit
		expect(room.state.players[0].ready).toBe(true);
		expect(adminConn.sent).toEqual([['setReady', 0, true]]);

		room.handleProducerMessage(user, notReady);
		expect(room.state.players[0].ready).toBe(false);
		expect(adminConn.sent).toEqual([
			['setReady', 0, true],
			['setReady', 0, false],
		]);
	});

	it('routes setSeed only to can_set_seed producers in target match and handles consoleAck', async () => {
		const view = new MockConnection('view1', owner, { _layout: 'ctwc23' });
		room.addView(view, true);
		await room.handleAdminMessage(['ensurePlayerSlots', 4]);

		const ed = makeMockUser('u1', 'ed_player');
		const ocr = makeMockUser('u2', 'ocr_player', { remote_calibration: true });
		const edMatch2 = makeMockUser('u3', 'ed_match2');

		room.addProducer(ed.user);
		room.addProducer(ocr.user);
		room.addProducer(edMatch2.user);

		ed.conn.emit('message', [
			'setCapabilities',
			{
				capture_type: 'everdrive',
				protocol: 'v5_slice',
				can_set_seed: true,
				can_set_player_tag: true,
				can_send_input: true,
			},
		]);
		ocr.conn.emit('message', [
			'setCapabilities',
			{
				capture_type: 'ocr',
				remote_calibration: true,
				can_set_seed: false,
			},
		]);
		edMatch2.conn.emit('message', [
			'setCapabilities',
			{
				capture_type: 'gymp2_usb',
				protocol: 'v5_slice',
				can_set_seed: true,
			},
		]);

		room.setPlayer(0, 'u1');
		room.setPlayer(1, 'u2');
		room.setPlayer(2, 'u3');

		ed.conn.sent.length = 0;
		ocr.conn.sent.length = 0;
		edMatch2.conn.sent.length = 0;
		view.sent.length = 0;
		adminConn.sent.length = 0;

		// Invalid seed is rejected without reaching producers
		adminConn.emit('message', ['setSeed', 'ZZZZZZ', 0]);
		expect(room.state.last_seed_status).toBe('error');
		expect(ed.conn.sent).toEqual([]);
		expect(adminConn.sent[0]).toEqual([
			'consoleAck',
			null,
			'setSeed',
			{ ok: false, seed: 'ZZZZZZ', reason: 'Invalid seed hex' },
		]);

		// Valid seed scoped to match 0 reaches ed (slot 0) but NOT ocr (slot 1) or edMatch2 (slot 2)
		adminConn.sent.length = 0;
		adminConn.emit('message', ['setSeed', 'a1b2c3', 0]);

		expect(ed.conn.sent).toEqual([['setSeed', 'A1B2C3']]);
		expect(ocr.conn.sent).toEqual([]);
		expect(edMatch2.conn.sent).toEqual([]);
		expect(room.state.last_seed).toBe('A1B2C3');
		expect(room.state.seeds.matches[0]).toBe('A1B2C3');
		expect(room.state.players[0].last_seed).toBe('A1B2C3');
		expect(room.state.players[0].last_seed_status).toBe('pending');
		expect(room.state.players[2].last_seed).toBeNull();
		expect(room.state.last_seed_status).toBe('pending');
		expect(view.sent).toEqual([]);

		// consoleAck from producer updates per-player & room last_seed_status and notifies admin (never views)
		adminConn.sent.length = 0;
		room.handleProducerMessage(ed.user, [
			'consoleAck',
			'setSeed',
			{ ok: true, seed: 'a1b2c3' },
		]);
		expect(room.state.last_seed_status).toBe('ok');
		expect(room.state.players[0].last_seed_status).toBe('ok');
		expect(adminConn.sent[0]).toEqual([
			'consoleAck',
			0,
			'setSeed',
			{ ok: true, seed: 'A1B2C3' },
		]);
		expect(view.sent).toEqual([]);

		// Single-player targeting via { player_idx: 2 } targets only Match 2's EverDrive
		adminConn.emit('message', ['setSeed', '0f1e2d', { player_idx: 2 }]);
		expect(edMatch2.conn.sent).toEqual([['setSeed', '0F1E2D']]);
		expect(ed.conn.sent).toHaveLength(1);
		expect(room.state.players[2].last_seed).toBe('0F1E2D');
	});

	it('tracks setCurtain, resetVictories per match, game_over, runways, profile cards, and replays on addView', async () => {
		const view = new MockConnection('view1', owner, { _layout: 'ctwc23' });
		room.addView(view, true);
		await room.handleAdminMessage(['ensurePlayerSlots', 4]);

		adminConn.emit('message', ['setVictories', 0, 2]);
		adminConn.emit('message', ['setVictories', 2, 1]);
		adminConn.emit('message', ['setCurtain', true, 1]);
		adminConn.emit('message', ['showRunways']);
		adminConn.emit('message', ['showProfileCard', true, 0]);
		adminConn.emit('message', ['setGameOver', 0]);

		expect(room.state.curtains).toEqual([false, true]);
		expect(room.state.runways_visible).toBe(true);
		expect(room.state.profile_cards).toEqual([true, false]);
		expect(room.state.players[0].game_over).toBe(true);

		// Reset victories for match 0 only
		adminConn.emit('message', ['resetVictories', 0]);
		expect(room.state.players[0].victories).toBe(0);
		expect(room.state.players[0].game_over).toBe(false);
		expect(room.state.players[2].victories).toBe(1);

		// Cancel game over & replay state on newly joined view
		adminConn.emit('message', ['setGameOver', 1]);
		adminConn.emit('message', ['cancelGameOver', 1]);
		expect(room.state.players[1].game_over).toBe(false);

		const view2 = new MockConnection('view2', owner, { _layout: 'ctwc23' });
		room.addView(view2, false);
		expect(view2.sent).toContainEqual(['showRunways']);
		expect(view2.sent).toContainEqual(['setCurtain', true, 1]);
		expect(view2.sent).toContainEqual(['showProfileCard', true, 0]);
	});

	it('swaps players cleanly with swapPlayers and notifies views and producers', () => {
		const view = new MockConnection('view1', owner, { _layout: 'ctm_1080' });
		room.addView(view, true);

		const p1 = makeMockUser('u1', 'alice');
		const p2 = makeMockUser('u2', 'bob');
		room.addProducer(p1.user);
		room.addProducer(p2.user);
		room.setPlayer(0, 'u1');
		room.setPlayer(1, 'u2');
		room.handleAdminMessage(['setVictories', 0, 2]);
		room.handleAdminMessage(['setVictories', 1, 1]);

		p1.conn.sent.length = 0;
		p2.conn.sent.length = 0;
		view.sent.length = 0;

		adminConn.emit('message', ['swapPlayers', 0, 1]);

		expect(room.state.players[0].id).toBe('u2');
		expect(room.state.players[0].victories).toBe(1);
		expect(room.state.players[1].id).toBe('u1');
		expect(room.state.players[1].victories).toBe(2);

		expect(p2.conn.sent).toContainEqual(['makePlayer', 0, view.meta]);
		expect(p1.conn.sent).toContainEqual(['makePlayer', 1, view.meta]);
		expect(view.sent).toContainEqual(['setId', 0, 'u2']);
		expect(view.sent).toContainEqual(['setId', 1, 'u1']);
		expect(view.sent).toContainEqual(['setCameraState', 0, { mirror: 0 }]);
		expect(view.sent).toContainEqual(['setReady', 0, false]);
	});

	it('hardens admin/producer inputs, clears last_seed on setPlayer, and cleans up removePlayer', async () => {
		const view = new MockConnection('view1', owner, { _layout: 'ctwc23' });
		room.addView(view, true);
		await room.handleAdminMessage(['ensurePlayerSlots', 4]);

		const p1 = makeMockUser('u1', 'alice');
		const p2 = makeMockUser('u2', 'bob');
		room.addProducer(p1.user);
		room.addProducer(p2.user);
		room.setPlayer(0, 'u1');
		room.setPlayer(1, 'u2');

		// Malformed non-array admin messages must never reject with unhandled error
		await expect(room.handleAdminMessage(null)).resolves.toBeUndefined();
		await expect(
			room.handleAdminMessage({ command: 'setBestOf' })
		).resolves.toBeUndefined();

		// Switching occupant clears prior last_seed / last_seed_status / mirror camera
		room.state.players[0].last_seed = 'AABBCC';
		room.state.players[0].last_seed_status = 'ok';
		room.state.players[0].camera = { mirror: true };
		room.setPlayer(0, 'u2');
		expect(room.state.players[0].last_seed).toBeNull();
		expect(room.state.players[0].last_seed_status).toBeNull();
		expect(room.state.players[0].camera).toEqual({ mirror: 0 });

		// Untrusted producer cannot inject privileged admin/view commands
		view.sent.length = 0;
		room.handleProducerMessage(p2.user, ['setWinner', 99]);
		room.handleProducerMessage(p2.user, ['setCurtain', false]);
		room.handleProducerMessage(p2.user, [
			'setVdoNinjaURL',
			"javascript:alert('xss')",
		]);
		expect(view.sent).not.toContainEqual(['setWinner', 0, 99]);
		expect(view.sent).not.toContainEqual(['setCurtain', 0, false]);
		expect(room.state.players[0].vdo_ninja_url).toBe('');

		// XSS URL blocked in setProfileImageURL
		adminConn.emit('message', [
			'setProfileImageURL',
			0,
			"javascript:alert('x')",
		]);
		expect(room.state.players[0].profile_image_url).toBe('');

		// removePlayer adjusts focused_player and only dropPlayers if user has no remaining slot
		room.handleAdminMessage(['focusPlayer', 2]);
		p2.conn.sent.length = 0;
		view.sent.length = 0;
		adminConn.emit('message', ['removePlayer', 0]);
		expect(p2.conn.sent).not.toContainEqual(['dropPlayer']);
		expect(room.state.focused_player).toBe(1);
		expect(view.sent).toContainEqual(['setPeerId', 3, '']);
	});

	it('supports setPlayerOnBehalfOfUser on unassigned slots and preserves pre-mapping on producer assignment', async () => {
		const view = new MockConnection('view1', owner, { _layout: 'ctm_1080' });
		room.addView(view, true);

		const p1 = makeMockUser('501', 'station1');
		room.addProducer(p1.user);

		const spy = jest
			.spyOn(UserDAO, 'getUserById')
			.mockImplementation(async id => {
				if (String(id) === '2001') {
					return {
						id: '2001',
						login: 'guest_pro',
						display_name: 'Guest Pro',
						country_code: 'JP',
						profile_image_url: 'https://example.com/guest.png',
					};
				}
				return null;
			});

		try {
			// Slot 0 has NO assigned producer (player.id === ''); must NOT call UserDAO.getUserById('')
			await expect(
				room.handleAdminMessage(['setPlayerOnBehalfOfUser', 0, '2001'])
			).resolves.toBeUndefined();

			expect(spy).toHaveBeenCalledTimes(1);
			expect(spy).toHaveBeenCalledWith('2001', true);
			expect(room.state.players[0].id).toBe('');
			expect(room.state.players[0].login).toBe('guest_pro');
			expect(room.state.players[0].display_name).toBe('Guest Pro');
			expect(room.state.players[0].country_code).toBe('JP');
			expect(room.state.players[0].on_behalf_of_user).toBe('2001');
			expect(view.sent).toContainEqual(['setDisplayName', 0, 'Guest Pro']);

			// Now assign station1 producer into slot 0 -> pre-mapped user metadata & qual mapping must stay attached!
			room.setPlayer(0, '501');
			expect(room.state.players[0].id).toBe('501');
			expect(room.state.players[0].login).toBe('guest_pro');
			expect(room.state.players[0].display_name).toBe('Guest Pro');
			expect(room.state.players[0].on_behalf_of_user).toBe('2001');
			expect(p1.user.on_behalf_of_user).toEqual({
				id: '2001',
				display_name: 'Guest Pro',
			});
		} finally {
			spy.mockRestore();
		}
	});

	it('tracks 3 OBS scenes + public commentator views and promotes surviving primary on close', () => {
		const sceneBoth = new MockConnection('obs_both', owner, {
			_layout: 'ctwc23',
			match: 'both',
		});
		const sceneM1 = new MockConnection('obs_m1', owner, {
			_layout: 'ctwc23',
			match: '0',
		});
		const sceneM2 = new MockConnection('obs_m2', owner, {
			_layout: 'ctwc23',
			match: '1',
		});
		const commentatorPublic = new MockConnection('comm1', null, {
			_layout: 'commentator',
		});

		room.addView(sceneBoth, true);
		room.addView(sceneM1, true);
		room.addView(sceneM2, true);
		room.addView(commentatorPublic, false);

		expect(room.last_view).toBe(sceneM2);
		expect(room.state.concurrent_2_matches).toBe(true);
		expect(room.state.layout_capabilities.layout).toBe('ctwc23');
		expect(room.state.connected_views).toHaveLength(4);
		expect(room.state.connected_views.map(v => v.match)).toEqual([
			'both',
			'0',
			'1',
			null,
		]);
		expect(room.state.connected_views.filter(v => v.is_primary).length).toBe(1);

		// Same-topology secret views (e.g. ctwc23 + league_2matches) union feature flags cleanly
		const leagueDualView = new MockConnection('league_2m', owner, {
			_layout: 'ctwc23',
			_concurrent_2_matches: 'true',
		});
		room.addView(leagueDualView, true);
		expect(room.state.layout_capabilities.topology).toBe('dual_match');
		expect(room.state.layout_capabilities.supports_runways).toBe(true);

		// Closing primary promotes previous secret view instead of nulling out last_view
		leagueDualView.emit('close');
		expect(room.last_view).toBe(sceneM2);
		sceneM2.emit('close');
		expect(room.last_view).toBe(sceneM1);
		expect(room.state.concurrent_2_matches).toBe(true);
		expect(room.state.connected_views).toHaveLength(3);

		// Closing remaining views leaves clean state
		sceneM1.emit('close');
		sceneBoth.emit('close');
		commentatorPublic.emit('close');
		expect(room.last_view).toBeNull();
		expect(room.state.layout_capabilities.layout).toBeNull();
		expect(room.state.connected_views).toEqual([]);
	});

	it('allows setTopologyOverride to pin Dual Match / 1v1 / Group across side layout connections', async () => {
		const ctmView = new MockConnection('ctm1', owner, { _layout: 'ctm_1080' });
		room.addView(ctmView, true);
		expect(room.state.concurrent_2_matches).toBe(false);
		expect(room.state.topology_override).toBeNull();

		// Operator pins Dual Match override even while a 1v1 layout is connected
		await room.handleAdminMessage(['setTopologyOverride', 'dual_match']);
		expect(room.state.topology_override).toBe('dual_match');
		expect(room.state.concurrent_2_matches).toBe(true);

		// Opening another 1v1 side layout must NOT clobber the Dual Match override
		const leagueSide = new MockConnection('league1', owner, {
			_layout: 'league',
		});
		room.addView(leagueSide, true);
		expect(room.state.topology_override).toBe('dual_match');
		expect(room.state.concurrent_2_matches).toBe(true);

		// Invalid override values are ignored safely
		await room.handleAdminMessage(['setTopologyOverride', 'bogus']);
		expect(room.state.topology_override).toBe('dual_match');

		// Clearing back to Auto restores the connected layout's topology
		await room.handleAdminMessage(['setTopologyOverride', null]);
		expect(room.state.topology_override).toBeNull();
		expect(room.state.concurrent_2_matches).toBe(false);
	});

	it('ignores already-closed view connections and evicts half-open views on ping timeout', () => {
		const deadConn = new MockConnection('dead1', owner, { _layout: 'ctwc23' });
		deadConn.socket = { readyState: 3 };
		room.addView(deadConn, true);
		expect(room.state.connected_views).toEqual([]);
		expect(room.last_view).toBeNull();

		const fakeSocket = new EventEmitter();
		fakeSocket.readyState = 1;
		fakeSocket.send = jest.fn();
		fakeSocket.ping = jest.fn();
		fakeSocket.terminate = jest.fn();
		fakeSocket.close = jest.fn();
		fakeSocket.removeAllListeners = jest.fn();

		const wsConn = new Connection(
			owner,
			fakeSocket,
			new URLSearchParams({ _layout: 'ctwc23', match: 'both' })
		);
		try {
			room.addView(wsConn, true);
			expect(room.state.connected_views).toHaveLength(1);
			expect(room.state.connected_views[0].layout).toBe('ctwc23');

			// First ping marks alive=false; missed pong causes second ping() to terminate & trigger removeView()
			wsConn.ping();
			expect(wsConn.is_alive).toBe(false);
			expect(room.state.connected_views).toHaveLength(1);

			wsConn.ping();
			expect(fakeSocket.terminate).toHaveBeenCalledTimes(1);
			expect(room.state.connected_views).toEqual([]);
			expect(room.last_view).toBeNull();
		} finally {
			wsConn.doClose();
		}
	});

	it('resolves compact2to4 unprefixed players query param cleanly', () => {
		expect(getLayoutCapabilities('compact2to4', { players: '4' })).toEqual({
			layout: 'compact2to4',
			topology: 'group',
			players: 4,
			concurrent_2_matches: false,
			supports_runways: false,
			supports_focus: false,
			supports_hearts: true,
			custom_curtain: false,
		});
	});

	it('restores WebRTC primary view and restarts makePlayer on primary close, ignores stale consoleAck, and cleans up on_behalf_of_user', async () => {
		const scene1 = new MockConnection('s1', owner, {
			_layout: 'ctwc23',
			match: 'both',
		});
		const scene2 = new MockConnection('s2', owner, {
			_layout: 'ctwc23',
			match: '0',
		});
		const p1 = makeMockUser('701', 'ed1');
		const p2 = makeMockUser('702', 'ed2');
		const unassigned = makeMockUser('799', 'spectator_prod');

		p1.conn.emit('message', [
			'setCapabilities',
			{ capture_type: 'everdrive', protocol: 'v5_slice', can_set_seed: true },
		]);
		p2.conn.emit('message', [
			'setCapabilities',
			{ capture_type: 'everdrive', protocol: 'v5_slice', can_set_seed: true },
		]);

		room.addView(scene1, true);
		room.addView(scene2, true);
		room.addProducer(p1.user);
		room.addProducer(p2.user);
		room.addProducer(unassigned.user);
		room.setPlayer(0, '701');
		room.setPlayer(1, '702');

		// Closing Scene 2 must promote Scene 1 with setPrimaryView, setPeerId, setViewPeerId, and makePlayer
		scene1.sent.length = 0;
		p1.conn.sent.length = 0;
		p2.conn.sent.length = 0;
		scene2.emit('close');
		expect(room.last_view).toBe(scene1);
		expect(scene1.sent).toContainEqual(['setPrimaryView']);
		expect(scene1.sent).toContainEqual(['setPeerId', 0, 'peer_701']);
		expect(p1.conn.sent).toContainEqual(['setViewPeerId', 's1']);
		expect(p1.conn.sent).toContainEqual(['makePlayer', 0, scene1.meta]);
		expect(p2.conn.sent).toContainEqual(['makePlayer', 1, scene1.meta]);

		// Stale & unassigned consoleAck handling + error priority across multiple players
		adminConn.sent.length = 0;
		adminConn.emit('message', ['setSeed', 'BBBBBB', 0]);
		expect(room.state.players[0].last_seed).toBe('BBBBBB');
		expect(room.state.players[0].last_seed_status).toBe('pending');
		expect(room.state.last_seed_status).toBe('pending');

		// Unassigned producer consoleAck must be completely ignored
		room.handleProducerMessage(unassigned.user, [
			'consoleAck',
			'setSeed',
			{ ok: false, seed: 'DEADBF' },
		]);
		expect(room.state.last_seed_status).toBe('pending');

		// Stale ack for older seed AAAAAA must not overwrite active pending BBBBBB
		room.handleProducerMessage(p1.user, [
			'consoleAck',
			'setSeed',
			{ ok: true, seed: 'AAAAAA' },
		]);
		expect(room.state.players[0].last_seed).toBe('BBBBBB');
		expect(room.state.players[0].last_seed_status).toBe('pending');

		// p1 ok + p2 error -> aggregate last_seed_status stays error
		room.handleProducerMessage(p1.user, [
			'consoleAck',
			'setSeed',
			{ ok: true, seed: 'BBBBBB' },
		]);
		expect(room.state.last_seed_status).toBe('pending');
		room.handleProducerMessage(p2.user, [
			'consoleAck',
			'setSeed',
			{ ok: false, seed: 'BBBBBB' },
		]);
		expect(room.state.last_seed_status).toBe('error');

		// Unassigning clears on_behalf_of_user; null avatar doesn't wipe existing avatar; concurrent removePlayer is safe
		p1.user.on_behalf_of_user = { id: '2001', display_name: 'Guest' };
		room.state.players[0].on_behalf_of_user = '2001';
		room.state.players[0].profile_image_url = 'https://example.com/keep.png';
		room.setPlayer(0, '');
		expect(p1.user.on_behalf_of_user).toBeUndefined();

		const spy = jest
			.spyOn(UserDAO, 'getUserById')
			.mockImplementation(async id => {
				if (String(id) === '2002') {
					return {
						id: '2002',
						login: 'null_avatar_user',
						display_name: 'No Avatar',
						country_code: 'US',
						profile_image_url: null,
					};
				}
				return null;
			});
		try {
			room.state.players[0].profile_image_url = 'https://example.com/keep.png';
			await room.handleAdminMessage(['setPlayerOnBehalfOfUser', 0, '2002']);
			expect(room.state.players[0].profile_image_url).toBe(
				'https://example.com/keep.png'
			);
		} finally {
			spy.mockRestore();
		}
	});

	it('forwards restartOcr only to can_restart_ocr producers, without admin/view broadcasts, and validates slot', async () => {
		const testOwner = { id: 'owner', login: 'owner' };
		const localRoom = new MatchRoom(testOwner, 'room_ocr');
		const ocr = makeMockUser('801', 'alice');
		const ed = makeMockUser('802', 'bob');
		const view = new MockConnection('view1', testOwner, {
			_layout: 'ctm_1080',
		});
		const localAdminConn = new MockConnection('admin1', testOwner);

		localRoom.addView(view, true);
		localRoom.setAdmin(localAdminConn);
		localRoom.addProducer(ocr.user);
		localRoom.addProducer(ed.user);
		localRoom.setPlayer(0, '801');
		localRoom.setPlayer(1, '802');

		ocr.conn.emit('message', [
			'setCapabilities',
			{
				capture_type: 'ocr',
				remote_calibration: false,
				can_restart_ocr: true,
			},
		]);
		ed.conn.emit('message', [
			'setCapabilities',
			{
				capture_type: 'everdrive',
				remote_calibration: true,
				can_restart_ocr: false,
			},
		]);

		ocr.conn.sent.length = 0;
		ed.conn.sent.length = 0;
		view.sent.length = 0;
		localAdminConn.sent.length = 0;

		// Forwards to OCR producer even when remote_calibration is false
		await localRoom.handleAdminMessage(['restartOcr', 0]);
		expect(ocr.conn.sent).toEqual([['restartOcr']]);
		expect(view.sent).toEqual([]);
		expect(localAdminConn.sent).toEqual([]);

		// Does not forward to non-can_restart_ocr producer (e.g. EverDrive)
		await localRoom.handleAdminMessage(['restartOcr', 1]);
		expect(ed.conn.sent).toEqual([]);

		// Out-of-range player index fails assertion (swallowed by handleAdminMessage error log)
		const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
		await localRoom.handleAdminMessage(['restartOcr', 99]);
		expect(errSpy).toHaveBeenCalled();
		errSpy.mockRestore();
	});

	describe('Lock After Top-Out', () => {
		function viewFramesForPlayer(view, pIdx) {
			return view.sent.filter(
				m => m instanceof Uint8Array && BinaryFrame.parse(m).player_num === pIdx
			);
		}

		it('defaults to OFF and passes new games freely (safe for Qualification)', () => {
			const view = new MockConnection('view1', owner, {
				_layout: 'iberiaqual',
			});
			room.addView(view, true);
			const p1 = makeMockUser('u1', 'alice');
			room.addProducer(p1.user);
			room.setPlayer(0, 'u1');
			view.sent.length = 0;

			expect(room.state.lock_after_game_over).toBe(false);

			const topOutField = Array(200).fill(0);
			topOutField.fill(1, 0, 10);
			p1.producer.game = { gameid: 10, over: true, top_out: true };
			room.handleProducerMessage(
				p1.user,
				makeV4BinaryFrame({ gameid: 10, field: topOutField })
			);

			expect(room.state.players[0].game_locked).toBe(false);

			p1.producer.game = { gameid: 11, over: false, top_out: false };
			room.handleProducerMessage(p1.user, makeV4BinaryFrame({ gameid: 11 }));
			expect(viewFramesForPlayer(view, 0)).toHaveLength(2);
			expect(room.state.players[0].ignoring_practice).toBe(false);
		});

		it('locks on natural top-out, keeps curtain frames, drops practice frames + menu 0 frames cleanly, and still updates V5 ready', async () => {
			const view = new MockConnection('view1', owner, { _layout: 'ctm_1080' });
			room.addView(view, true);
			const p1 = makeMockUser('u1', 'alice');
			room.addProducer(p1.user);
			room.setPlayer(0, 'u1');

			await room.handleAdminMessage(['setLockAfterGameOver', true]);
			expect(room.state.lock_after_game_over).toBe(true);
			view.sent.length = 0;
			adminConn.sent.length = 0;

			// Normal play frame (gameid=10)
			p1.producer.game = { gameid: 10, over: false, top_out: false };
			room.handleProducerMessage(p1.user, makeV4BinaryFrame({ gameid: 10 }));
			expect(room.state.players[0].game_locked).toBe(false);

			// First curtain frame of gameid=10 triggers top_out lock, AND still forwards
			const curtainRow0 = Array(200).fill(0);
			curtainRow0.fill(1, 0, 10);
			p1.producer.game = { gameid: 10, over: false, top_out: true };
			room.handleProducerMessage(
				p1.user,
				makeV4BinaryFrame({ gameid: 10, field: curtainRow0 })
			);
			expect(room.state.players[0].game_locked).toBe(true);
			expect(room.state.players[0].ignoring_practice).toBe(false);
			expect(viewFramesForPlayer(view, 0)).toHaveLength(2);

			// Subsequent curtain frame of same gameid=10 still forwards
			room.handleProducerMessage(
				p1.user,
				makeV4BinaryFrame({ gameid: 10, field: Array(200).fill(1) })
			);
			expect(viewFramesForPlayer(view, 0)).toHaveLength(3);

			// Idle V5 menu frame (gameid=0) is dropped WITHOUT setting ignoring_practice, while still syncing READY
			room.handleProducerMessage(
				p1.user,
				makeV5BinaryFrame({ gameid: 0, is_ready: true })
			);
			expect(viewFramesForPlayer(view, 0)).toHaveLength(3);
			expect(room.state.players[0].ignoring_practice).toBe(false);
			expect(room.state.players[0].ready).toBe(true);
			expect(view.sent).toContainEqual(['setReady', 0, true]);
			expect(adminConn.sent).toContainEqual(['setReady', 0, true]);

			// Practice game frame (gameid=11) is dropped and sets ignoring_practice
			p1.producer.game = { gameid: 11, over: false, top_out: false };
			room.handleProducerMessage(p1.user, makeV4BinaryFrame({ gameid: 11 }));
			expect(viewFramesForPlayer(view, 0)).toHaveLength(3);
			expect(room.state.players[0].ignoring_practice).toBe(true);
		});

		it('does NOT lock on pre-top-out false starts (new gameid while !over && !top_out)', async () => {
			const view = new MockConnection('view1', owner, { _layout: 'ctm_1080' });
			room.addView(view, true);
			const p1 = makeMockUser('u1', 'alice');
			room.addProducer(p1.user);
			room.setPlayer(0, 'u1');
			await room.handleAdminMessage(['setLockAfterGameOver', true]);
			view.sent.length = 0;

			p1.producer.game = { gameid: 10, over: false, top_out: false };
			room.handleProducerMessage(p1.user, makeV4BinaryFrame({ gameid: 10 }));

			// Player resets quickly before top-out -> new gameid 11 passes right through
			p1.producer.game = { gameid: 11, over: false, top_out: false };
			room.handleProducerMessage(p1.user, makeV4BinaryFrame({ gameid: 11 }));
			expect(room.state.players[0].game_locked).toBe(false);
			expect(room.state.players[0].ignoring_practice).toBe(false);
			expect(viewFramesForPlayer(view, 0)).toHaveLength(2);
		});

		it('startCountDown ignores locked & practice gameids until fresh gameid, while leaving other Dual Match and live unlocked players unaffected', async () => {
			const view = new MockConnection('view1', owner, { _layout: 'ctwc23' });
			room.addView(view, true);
			await room.handleAdminMessage(['ensurePlayerSlots', 4]);
			const p1 = makeMockUser('u1', 'alice');
			const p2 = makeMockUser('u2', 'bob');
			const p3 = makeMockUser('u3', 'carol');
			room.addProducer(p1.user);
			room.addProducer(p2.user);
			room.addProducer(p3.user);
			room.setPlayer(0, 'u1');
			room.setPlayer(1, 'u2');
			room.setPlayer(2, 'u3');

			await room.handleAdminMessage(['setLockAfterGameOver', true]);

			// P1 tops out on 10 and starts practice 11
			p1.producer.game = { gameid: 10, over: true, top_out: true };
			room.handleProducerMessage(p1.user, makeV4BinaryFrame({ gameid: 10 }));
			p1.producer.game = { gameid: 11, over: false, top_out: false };
			room.handleProducerMessage(p1.user, makeV4BinaryFrame({ gameid: 11 }));

			// P2 is alive mid-game on 20 (NOT over/locked)
			p2.producer.game = { gameid: 20, over: false, top_out: false };
			room.handleProducerMessage(p2.user, makeV4BinaryFrame({ gameid: 20 }));

			// P3 (Match 2) topped out on 30 and is practicing 31
			p3.producer.game = { gameid: 30, over: true, top_out: true };
			room.handleProducerMessage(p3.user, makeV4BinaryFrame({ gameid: 30 }));
			p3.producer.game = { gameid: 31, over: false, top_out: false };
			room.handleProducerMessage(p3.user, makeV4BinaryFrame({ gameid: 31 }));

			view.sent.length = 0;

			// Countdown on Match 0 ONLY
			await room.handleAdminMessage(['startCountDown', 5, 0]);
			expect(room.state.players[0].game_locked).toBe(false);
			expect(room.state.players[0].ignoring_practice).toBe(false);
			expect(room.state.players[2].game_locked).toBe(true); // Match 2 untouched!

			// P1 stale Game 10 and mid-practice Game 11 frames are still ignored
			room.handleProducerMessage(p1.user, makeV4BinaryFrame({ gameid: 10 }));
			room.handleProducerMessage(p1.user, makeV4BinaryFrame({ gameid: 11 }));
			expect(viewFramesForPlayer(view, 0)).toHaveLength(0);

			// P2 (unlocked mid-game) keeps streaming game 20 normally
			room.handleProducerMessage(p2.user, makeV4BinaryFrame({ gameid: 20 }));
			expect(viewFramesForPlayer(view, 1)).toHaveLength(1);

			// P3 (Match 2) still locked against practice 31
			room.handleProducerMessage(p3.user, makeV4BinaryFrame({ gameid: 31 }));
			expect(viewFramesForPlayer(view, 2)).toHaveLength(0);

			// P1 starts fresh Game 2 (gameid=12) -> accepted immediately!
			p1.producer.game = { gameid: 12, over: false, top_out: false };
			room.handleProducerMessage(p1.user, makeV4BinaryFrame({ gameid: 12 }));
			expect(viewFramesForPlayer(view, 0)).toHaveLength(1);
		});

		it('clearFieldOverlays preserves score lock while clearing countdown ignored_gameids', async () => {
			const view = new MockConnection('view1', owner, { _layout: 'ctm_1080' });
			room.addView(view, true);
			const p1 = makeMockUser('u1', 'alice');
			room.addProducer(p1.user);
			room.setPlayer(0, 'u1');
			await room.handleAdminMessage(['setLockAfterGameOver', true]);

			// P1 tops out on 10 and practices 11
			p1.producer.game = { gameid: 10, over: true, top_out: true };
			room.handleProducerMessage(p1.user, makeV4BinaryFrame({ gameid: 10 }));
			view.sent.length = 0;

			// clearFieldOverlays must NOT unlock locked_gameid=10
			await room.handleAdminMessage(['clearFieldOverlays', 0]);
			expect(room.state.players[0].game_locked).toBe(true);
			p1.producer.game = { gameid: 11, over: false, top_out: false };
			room.handleProducerMessage(p1.user, makeV4BinaryFrame({ gameid: 11 }));
			expect(viewFramesForPlayer(view, 0)).toHaveLength(0);

			// Now start countdown (adds 10 & 11 to ignored_gameids), then clearFieldOverlays cancels countdown -> 11 resumes!
			await room.handleAdminMessage(['startCountDown', 5, 0]);
			room.handleProducerMessage(p1.user, makeV4BinaryFrame({ gameid: 11 }));
			expect(viewFramesForPlayer(view, 0)).toHaveLength(0);

			await room.handleAdminMessage(['clearFieldOverlays', 0]);
			room.handleProducerMessage(p1.user, makeV4BinaryFrame({ gameid: 11 }));
			expect(viewFramesForPlayer(view, 0)).toHaveLength(1);
		});

		it('supports unlockMatch, unlockPlayer, cancelGameOver, restartOcr, resetVictories, and prevents re-lock on stale last_locked_gameid', async () => {
			const view = new MockConnection('view1', owner, { _layout: 'ctm_1080' });
			room.addView(view, true);
			const p1 = makeMockUser('u1', 'alice');
			const p2 = makeMockUser('u2', 'bob');
			room.addProducer(p1.user);
			room.addProducer(p2.user);
			room.setPlayer(0, 'u1');
			room.setPlayer(1, 'u2');
			await room.handleAdminMessage(['setLockAfterGameOver', true]);

			// 1. Both top out on 10 / 20; stale menu frame of 10 after unlockPlayer must NOT re-lock
			p1.producer.game = { gameid: 10, over: true, top_out: true };
			room.handleProducerMessage(p1.user, makeV4BinaryFrame({ gameid: 10 }));
			await room.handleAdminMessage(['unlockPlayer', 0]);
			expect(room.state.players[0].game_locked).toBe(false);
			room.handleProducerMessage(p1.user, makeV4BinaryFrame({ gameid: 10 }));
			expect(room.state.players[0].game_locked).toBe(false); // did NOT re-lock on 10

			// 2. setWinner locks when enabled; unlockMatch unlocks whole match and clears game_over
			p2.producer.game = { gameid: 20, over: false, top_out: false };
			room.handleProducerMessage(p2.user, makeV4BinaryFrame({ gameid: 20 }));
			await room.handleAdminMessage(['setWinner', 1]);
			expect(room.state.players[0].game_locked).toBe(true);
			expect(room.state.players[1].game_locked).toBe(true);

			await room.handleAdminMessage(['unlockMatch', 0]);
			expect(room.state.players[0].game_locked).toBe(false);
			expect(room.state.players[0].game_over).toBe(false);
			expect(room.state.players[1].game_locked).toBe(false);
			expect(room.state.players[1].game_over).toBe(false);

			// 3. setGameOver locks -> cancelGameOver unlocks -> next real top-out on 20 still auto-locks
			await room.handleAdminMessage(['setGameOver', 1]);
			expect(room.state.players[1].game_locked).toBe(true);
			await room.handleAdminMessage(['cancelGameOver', 1]);
			expect(room.state.players[1].game_locked).toBe(false);
			p2.producer.game = { gameid: 20, over: true, top_out: true };
			room.handleProducerMessage(p2.user, makeV4BinaryFrame({ gameid: 20 }));
			expect(room.state.players[1].game_locked).toBe(true);

			// 4. restartOcr unlocks false-topout slot so restarted OCR gameid renders
			p1.conn.emit('message', [
				'setCapabilities',
				{ capture_type: 'ocr', can_restart_ocr: true },
			]);
			p1.producer.game = { gameid: 12, over: true, top_out: true };
			room.handleProducerMessage(p1.user, makeV4BinaryFrame({ gameid: 12 }));
			expect(room.state.players[0].game_locked).toBe(true);
			await room.handleAdminMessage(['restartOcr', 0]);
			expect(room.state.players[0].game_locked).toBe(false);
			view.sent.length = 0;
			p1.producer.game = { gameid: 13, over: false, top_out: false };
			room.handleProducerMessage(p1.user, makeV4BinaryFrame({ gameid: 13 }));
			expect(viewFramesForPlayer(view, 0)).toHaveLength(1);

			// 5. resetVictories and disabling lock_after_game_over both unlock
			await room.handleAdminMessage(['resetVictories', 0]);
			expect(room.state.players[1].game_locked).toBe(false);

			await room.handleAdminMessage(['setGameOver', 0]);
			expect(room.state.players[0].game_locked).toBe(true);
			await room.handleAdminMessage(['setLockAfterGameOver', false]);
			expect(room.state.players[0].game_locked).toBe(false);
		});

		it('resets gate state cleanly on swapPlayers, removePlayer, and producer reconnect', async () => {
			const view = new MockConnection('view1', owner, { _layout: 'ctm_1080' });
			room.addView(view, true);
			await room.handleAdminMessage(['ensurePlayerSlots', 3]);
			const p1 = makeMockUser('u1', 'alice');
			room.addProducer(p1.user);
			room.setPlayer(0, 'u1');
			await room.handleAdminMessage(['setLockAfterGameOver', true]);

			p1.producer.game = { gameid: 10, over: true, top_out: true };
			room.handleProducerMessage(p1.user, makeV4BinaryFrame({ gameid: 10 }));
			expect(room.state.players[0].game_locked).toBe(true);

			// Swap clears both slots' lock state
			await room.handleAdminMessage(['swapPlayers', 0, 1]);
			expect(room.state.players[0].game_locked).toBe(false);
			expect(room.state.players[1].game_locked).toBe(false);

			// Re-lock P2 (index 1) and remove P1 (index 0) -> shifted slot resets cleanly
			room.handleProducerMessage(p1.user, makeV4BinaryFrame({ gameid: 10 }));
			expect(room.state.players[1].game_locked).toBe(true);
			await room.handleAdminMessage(['removePlayer', 0]);
			expect(room.state.players[0].game_locked).toBe(false);

			// Arm countdown ignored_gameids=[1], then reconnect same user -> gameid 1 is NOT blocked
			p1.producer.game = { gameid: 1, over: true, top_out: true };
			room.handleProducerMessage(p1.user, makeV4BinaryFrame({ gameid: 1 }));
			await room.handleAdminMessage(['startCountDown', 5, 0]);

			room.addProducer(p1.user);
			view.sent.length = 0;
			p1.producer.game = { gameid: 1, over: false, top_out: false };
			room.handleProducerMessage(p1.user, makeV4BinaryFrame({ gameid: 1 }));
			expect(viewFramesForPlayer(view, 0)).toHaveLength(1);
		});
	});
});
