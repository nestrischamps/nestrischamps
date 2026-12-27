import EventEmitter from 'node:events';
import { jest } from '@jest/globals';
import User from '../domains/User.js';
import twitchChat, { normalizeChatColor } from '../modules/TwitchChat.js';
import config from '../modules/config.js';

function createFakeConn(id) {
	const conn = new EventEmitter();
	conn.id = id;
	conn.meta = {};
	conn._closed = false;
	conn.socket = { readyState: 1 };
	conn.sent = [];
	conn.send = jest.fn(msg => {
		conn.sent.push(msg);
	});
	conn.kick = jest.fn(() => {
		conn._closed = true;
		conn.emit('close');
	});
	return conn;
}

function createFakeChatClient(channelsFn) {
	const emitter = new EventEmitter();
	const client = {
		channelsFn,
		connect: jest.fn(),
		quit: jest.fn(),
		join: jest.fn(() => Promise.resolve()),
		part: jest.fn(),
		emitEvent(name, ...args) {
			emitter.emit(name, ...args);
		},
	};
	for (const evt of [
		'onConnect',
		'onAuthenticationSuccess',
		'onDisconnect',
		'onJoinFailure',
		'onMessage',
		'onAction',
		'onSub',
		'onResub',
		'onCommunitySub',
		'onRaid',
		'onMessageRemove',
		'onTimeout',
		'onBan',
		'onChatClear',
	]) {
		client[evt] = fn => emitter.on(evt, fn);
	}
	return client;
}

function makeUser(overrides = {}) {
	return new User({
		id: 42,
		login: 'ntc_player',
		secret: 'sec-42',
		display_name: 'NTC Player',
		twitch_login: 'twitch_player',
		...overrides,
	});
}

describe('normalizeChatColor', () => {
	function luminance(hex) {
		const r = parseInt(hex.slice(1, 3), 16) / 255;
		const g = parseInt(hex.slice(3, 5), 16) / 255;
		const b = parseInt(hex.slice(5, 7), 16) / 255;
		const lin = c =>
			c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
		return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
	}

	it('lifts dark Twitch colors to a readable luminance on dark overlays', () => {
		for (const dark of ['#000000', '#0000FF', '#111111', '#003300']) {
			const result = normalizeChatColor(dark);
			expect(result).toMatch(/^#[0-9a-f]{6}$/i);
			expect(luminance(result)).toBeGreaterThanOrEqual(0.22);
		}
	});

	it('preserves bright colors and returns null for invalid or missing values', () => {
		expect(normalizeChatColor('#38bdf8')).toBe('#38bdf8');
		expect(normalizeChatColor('#ff4500')).toBe('#ff4500');
		expect(normalizeChatColor('#ffd43b')).toBe('#ffd43b');
		expect(normalizeChatColor(undefined)).toBeNull();
		expect(normalizeChatColor('not-a-color')).toBeNull();
	});
});

describe('Shared anonymous TwitchChat', () => {
	let prevEnabled;
	let fakeClients;
	let origCreate;
	const createdUsers = [];

	beforeEach(() => {
		prevEnabled = config.get('auth.twitch.chat_enabled');
		config.set('auth.twitch.chat_enabled', true);
		fakeClients = [];
		origCreate = twitchChat._createChatClient;
		twitchChat._createChatClient = jest.fn(channelsFn => {
			const client = createFakeChatClient(channelsFn);
			fakeClients.push(client);
			return client;
		});
		jest.spyOn(console, 'log').mockImplementation(() => {});
		jest.spyOn(console, 'warn').mockImplementation(() => {});
	});

	afterEach(() => {
		while (createdUsers.length) {
			createdUsers.pop()._onExpired();
		}
		twitchChat.disconnect();
		twitchChat.channels.clear();
		twitchChat._createChatClient = origCreate;
		config.set('auth.twitch.chat_enabled', prevEnabled);
		jest.useRealTimers();
		jest.restoreAllMocks();
	});

	function track(user) {
		createdUsers.push(user);
		return user;
	}

	it('does not connect when chat is disabled, twitch_login is missing, or no 1p view is present', () => {
		config.set('auth.twitch.chat_enabled', false);
		track(makeUser()).getPrivateRoom().addView(createFakeConn('v1'));
		expect(twitchChat._createChatClient).not.toHaveBeenCalled();

		config.set('auth.twitch.chat_enabled', true);
		track(makeUser({ id: 43, login: 'u2', secret: 's2', twitch_login: null }))
			.getPrivateRoom()
			.addView(createFakeConn('v2'));
		expect(twitchChat._createChatClient).not.toHaveBeenCalled();

		track(makeUser({ id: 44, login: 'u3', secret: 's3' })).addConnection(
			createFakeConn('p1')
		);
		expect(twitchChat._createChatClient).not.toHaveBeenCalled();
	});

	it('shares one ChatClient across users, routes per channel, and parts/quits cleanly', () => {
		const u1 = track(makeUser({ id: 1, twitch_login: 'chan_one' }));
		const u2 = track(
			makeUser({
				id: 2,
				login: 'ntc_two',
				secret: 'sec-2',
				display_name: 'Two',
				twitch_login: 'chan_two',
			})
		);
		const producer1 = createFakeConn('p1');
		const view1 = createFakeConn('v1');
		const view2 = createFakeConn('v2');

		u1.addConnection(producer1);
		u1.getPrivateRoom().addView(view1);
		expect(twitchChat._createChatClient).toHaveBeenCalledTimes(1);
		const client = fakeClients[0];
		expect(client.connect).toHaveBeenCalledTimes(1);
		expect(client.channelsFn()).toEqual(['chan_one']);

		client.emitEvent('onAuthenticationSuccess');

		u2.getPrivateRoom().addView(view2);
		expect(twitchChat._createChatClient).toHaveBeenCalledTimes(1);
		expect(client.join).toHaveBeenCalledWith('chan_two');

		view1.sent.length = 0;
		view2.sent.length = 0;
		producer1.sent.length = 0;

		client.emitEvent('onMessage', '#chan_one', 'alice', 'GG!', {
			id: 'msg-1',
			userInfo: { displayName: 'AliceTV', color: '#0000FF' },
		});
		expect(view1.sent).toHaveLength(1);
		expect(view1.sent[0][0]).toBe('message');
		expect(view1.sent[0][1].display_name).toBe('AliceTV');
		expect(view1.sent[0][1].color).not.toBe('#0000FF');
		expect(view2.sent).toHaveLength(0);
		expect(producer1.sent).toHaveLength(0);

		u1._onExpired();
		expect(client.part).toHaveBeenCalledWith('chan_one');
		expect(client.quit).not.toHaveBeenCalled();

		u2._onExpired();
		expect(client.part).toHaveBeenCalledWith('chan_two');
		expect(client.quit).toHaveBeenCalledTimes(1);
	});

	it('forwards actions, subs, resubs, anonymous community subs, raids, spam filter, and moderation events', () => {
		const user = track(makeUser());
		const viewConn = createFakeConn('view');
		user.getPrivateRoom().addView(viewConn);
		viewConn.sent.length = 0;

		const client = fakeClients[0];
		client.emitEvent(
			'onMessage',
			'#twitch_player',
			'bot',
			'visit bigfollows.com today',
			{ id: 'spam-1', userInfo: { displayName: 'Bot', color: '#00ff00' } }
		);
		client.emitEvent('onAction', '#twitch_player', 'bob', 'waves', {
			id: 'act-1',
			userInfo: { displayName: 'Bob', color: '#f472b6' },
		});
		client.emitEvent('onSub', '#twitch_player', 'charlie', {
			displayName: 'Charlie',
		});
		client.emitEvent('onResub', '#twitch_player', 'dana', {
			displayName: 'Dana',
			months: 1,
		});
		client.emitEvent('onCommunitySub', '#twitch_player', 'ananonymousgifter', {
			gifterDisplayName: undefined,
			count: 1,
		});
		client.emitEvent('onCommunitySub', '#twitch_player', 'ananonymousgifter', {
			gifterDisplayName: undefined,
			count: 5,
		});
		client.emitEvent('onRaid', '#twitch_player', 'raider', {
			displayName: 'Raider',
			viewerCount: 42,
		});
		client.emitEvent('onMessageRemove', '#twitch_player', 'act-1');
		client.emitEvent('onTimeout', '#twitch_player', 'alice');
		client.emitEvent('onBan', '#twitch_player', 'troll');
		client.emitEvent('onChatClear', '#twitch_player');

		expect(viewConn.sent).toEqual([
			[
				'message',
				{
					id: 'act-1',
					user: 'bob',
					username: 'bob',
					display_name: 'Bob',
					color: '#f472b6',
					message: 'waves',
					action: true,
				},
			],
			[
				'message',
				{
					user: 'twitch_player',
					username: 'twitch_player',
					display_name: 'NTC Player',
					message: 'Thanks to Charlie for subscribing to the channel!',
				},
			],
			[
				'message',
				{
					user: 'twitch_player',
					username: 'twitch_player',
					display_name: 'NTC Player',
					message: 'Thanks to Dana for resubscribing (1 month)!',
				},
			],
			[
				'message',
				{
					user: 'twitch_player',
					username: 'twitch_player',
					display_name: 'NTC Player',
					message: 'An anonymous gifter gifted 1 sub to the community!',
				},
			],
			[
				'message',
				{
					user: 'twitch_player',
					username: 'twitch_player',
					display_name: 'NTC Player',
					message: 'An anonymous gifter gifted 5 subs to the community!',
				},
			],
			[
				'message',
				{
					user: 'raider',
					username: 'raider',
					display_name: 'Raider',
					message:
						'Woohoo! Raider is raiding with a party of 42. Thanks for the raid Raider!',
				},
			],
			['removeMessage', 'act-1'],
			['removeUserMessages', 'alice'],
			['removeUserMessages', 'troll'],
			['clearChat'],
		]);
	});

	it('disconnects after a 30s grace period when all 1p views close, and cancels on reconnect', () => {
		jest.useFakeTimers();
		const user = track(makeUser());
		const view1 = createFakeConn('v1');
		user.getPrivateRoom().addView(view1);
		const client = fakeClients[0];
		client.emitEvent('onAuthenticationSuccess');

		// Closing and reopening within 30s does not flap the connection
		view1.emit('close');
		jest.advanceTimersByTime(15000);
		expect(client.quit).not.toHaveBeenCalled();

		const view2 = createFakeConn('v2');
		user.getPrivateRoom().addView(view2);
		jest.advanceTimersByTime(30000);
		expect(client.quit).not.toHaveBeenCalled();
		expect(user.chat_channel).toBe('twitch_player');

		// Staying empty for 30s unsubscribes and disconnects
		view2.emit('close');
		jest.advanceTimersByTime(30000);
		expect(client.part).toHaveBeenCalledWith('twitch_player');
		expect(client.quit).toHaveBeenCalledTimes(1);
		expect(user.chat_channel).toBeNull();
	});

	it('reconnects on Twitch login rename, disconnects on unlink, and clears timers on expiry', () => {
		const user = track(makeUser());
		const viewConn = createFakeConn('view');
		user.getPrivateRoom().addView(viewConn);
		const firstClient = fakeClients[0];
		firstClient.emitEvent('onAuthenticationSuccess');

		user.updateUserFields({
			id: 42,
			login: 'ntc_player',
			secret: 'sec-42',
			display_name: 'NTC Player',
			twitch_login: 'renamed_player',
		});
		expect(firstClient.quit).toHaveBeenCalledTimes(1);
		expect(user.chat_channel).toBe('renamed_player');
		expect(fakeClients).toHaveLength(2);
		expect(fakeClients[1].channelsFn()).toEqual(['renamed_player']);

		user.updateUserFields({
			id: 42,
			login: 'ntc_player',
			secret: 'sec-42',
			display_name: 'NTC Player',
			twitch_login: null,
		});
		expect(fakeClients[1].quit).toHaveBeenCalledTimes(1);
		expect(user.chat_channel).toBeNull();

		user.updateUserFields({
			id: 42,
			login: 'ntc_player',
			secret: 'sec-42',
			display_name: 'NTC Player',
			twitch_login: 'twitch_player',
		});
		expect(fakeClients).toHaveLength(3);
		expect(user.chat_channel).toBe('twitch_player');

		user._onExpired();
		expect(fakeClients[2].quit).toHaveBeenCalledTimes(1);
		expect(user.chat_channel).toBeNull();
		expect(user.destroy_to).toBeUndefined();
		expect(user.leave_room_to).toBeUndefined();
	});

	it('subscribes and forwards only message payloads to producers opted in to tts', () => {
		const user = track(makeUser());
		const producer = createFakeConn('p-tts');
		user.setProducerConnection(producer, { tts: true });

		expect(twitchChat._createChatClient).toHaveBeenCalledTimes(1);
		const client = fakeClients[0];
		expect(client.channelsFn()).toEqual(['twitch_player']);
		producer.sent.length = 0;

		client.emitEvent('onMessage', '#twitch_player', 'alice', 'GLHF', {
			id: 'msg-1',
			userInfo: { displayName: 'Alice', color: '#38bdf8' },
		});
		client.emitEvent('onAction', '#twitch_player', 'bob', 'cheers', {
			id: 'act-1',
			userInfo: { displayName: 'Bob', color: '#f472b6' },
		});
		client.emitEvent('onSub', '#twitch_player', 'charlie', {
			displayName: 'Charlie',
		});
		client.emitEvent('onResub', '#twitch_player', 'dana', {
			displayName: 'Dana',
			months: 2,
		});
		client.emitEvent('onCommunitySub', '#twitch_player', 'gifter', {
			gifterDisplayName: 'Gifter',
			count: 3,
		});
		client.emitEvent('onRaid', '#twitch_player', 'raider', {
			displayName: 'Raider',
			viewerCount: 10,
		});
		client.emitEvent('onMessageRemove', '#twitch_player', 'act-1');
		client.emitEvent('onTimeout', '#twitch_player', 'alice');
		client.emitEvent('onBan', '#twitch_player', 'troll');
		client.emitEvent('onChatClear', '#twitch_player');

		expect(producer.sent).toEqual([
			[
				'message',
				{
					id: 'msg-1',
					user: 'alice',
					username: 'alice',
					display_name: 'Alice',
					color: '#38bdf8',
					message: 'GLHF',
				},
			],
			[
				'message',
				{
					id: 'act-1',
					user: 'bob',
					username: 'bob',
					display_name: 'Bob',
					color: '#f472b6',
					message: 'cheers',
					action: true,
				},
			],
			[
				'message',
				{
					user: 'twitch_player',
					username: 'twitch_player',
					display_name: 'NTC Player',
					message: 'Thanks to Charlie for subscribing to the channel!',
				},
			],
			[
				'message',
				{
					user: 'twitch_player',
					username: 'twitch_player',
					display_name: 'NTC Player',
					message: 'Thanks to Dana for resubscribing (2 months)!',
				},
			],
			[
				'message',
				{
					user: 'twitch_player',
					username: 'twitch_player',
					display_name: 'NTC Player',
					message: 'Gifter gifted 3 subs to the community!',
				},
			],
			[
				'message',
				{
					user: 'raider',
					username: 'raider',
					display_name: 'Raider',
					message:
						'Woohoo! Raider is raiding with a party of 10. Thanks for the raid Raider!',
				},
			],
		]);
	});

	it('ignores producers without tts when subscribing or forwarding chat', () => {
		const user = track(makeUser());
		const producer = createFakeConn('p-no-tts');
		user.setProducerConnection(producer, { tts: false });
		expect(twitchChat._createChatClient).not.toHaveBeenCalled();

		const view = createFakeConn('v1');
		user.getPrivateRoom().addView(view);
		producer.sent.length = 0;
		view.sent.length = 0;

		fakeClients[0].emitEvent('onMessage', '#twitch_player', 'alice', 'hi', {
			id: 'msg-1',
			userInfo: { displayName: 'Alice', color: '#38bdf8' },
		});
		expect(view.sent).toHaveLength(1);
		expect(producer.sent).toHaveLength(0);
	});

	it('keeps chat connected while either a 1p view or a tts producer is open', () => {
		jest.useFakeTimers();
		const user = track(makeUser());
		const producer = createFakeConn('p-tts');
		const view = createFakeConn('v1');

		user.setProducerConnection(producer, { tts: true });
		const client = fakeClients[0];
		client.emitEvent('onAuthenticationSuccess');

		user.getPrivateRoom().addView(view);

		// Closing the view keeps chat alive for the tts producer
		view.emit('close');
		jest.advanceTimersByTime(30000);
		expect(client.quit).not.toHaveBeenCalled();
		expect(user.chat_channel).toBe('twitch_player');

		// Closing the tts producer with no views disconnects after 30s
		producer.emit('close');
		jest.advanceTimersByTime(29999);
		expect(client.quit).not.toHaveBeenCalled();
		jest.advanceTimersByTime(1);
		expect(client.part).toHaveBeenCalledWith('twitch_player');
		expect(client.quit).toHaveBeenCalledTimes(1);
		expect(user.chat_channel).toBeNull();
	});

	it('schedules disconnect when a tts producer is replaced by a non-tts producer', () => {
		jest.useFakeTimers();
		const user = track(makeUser());
		const ttsProducer = createFakeConn('p-tts');
		const silentProducer = createFakeConn('p-silent');

		user.setProducerConnection(ttsProducer, { tts: true });
		const client = fakeClients[0];
		client.emitEvent('onAuthenticationSuccess');

		user.setProducerConnection(silentProducer, { tts: false });
		jest.advanceTimersByTime(30000);
		expect(client.part).toHaveBeenCalledWith('twitch_player');
		expect(client.quit).toHaveBeenCalledTimes(1);
		expect(user.chat_channel).toBeNull();
	});

	it('forwards trusted and is_first flags only when present', () => {
		const user = track(makeUser());
		const view = createFakeConn('v1');
		user.getPrivateRoom().addView(view);
		view.sent.length = 0;

		const client = fakeClients[0];
		client.emitEvent('onMessage', '#twitch_player', 'regular', 'hi', {
			id: 'm1',
			isFirst: false,
			userInfo: { displayName: 'Regular', color: '#38bdf8' },
		});
		client.emitEvent('onMessage', '#twitch_player', 'newbie', 'hello', {
			id: 'm2',
			isFirst: true,
			userInfo: { displayName: 'Newbie', color: '#38bdf8' },
		});
		client.emitEvent('onAction', '#twitch_player', 'mod_user', 'waves', {
			id: 'm3',
			isFirst: false,
			userInfo: { displayName: 'Mod', color: '#38bdf8', isMod: true },
		});

		expect(view.sent[0][1]).not.toHaveProperty('trusted');
		expect(view.sent[0][1]).not.toHaveProperty('is_first');
		expect(view.sent[1][1]).not.toHaveProperty('trusted');
		expect(view.sent[1][1].is_first).toBe(true);
		expect(view.sent[2][1].trusted).toBe(true);
		expect(view.sent[2][1]).not.toHaveProperty('is_first');
	});
});
