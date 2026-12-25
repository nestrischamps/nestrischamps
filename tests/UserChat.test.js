import EventEmitter from 'node:events';
import { jest } from '@jest/globals';
import User from '../domains/User.js';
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

function createFakeChatClient(channel) {
	const emitter = new EventEmitter();
	const client = {
		channel,
		connect: jest.fn(),
		quit: jest.fn(),
		emitEvent(name, ...args) {
			emitter.emit(name, ...args);
		},
	};
	for (const evt of [
		'onConnect',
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

describe('User anonymous Twitch chat', () => {
	let prevEnabled;
	const createdUsers = [];

	beforeEach(() => {
		prevEnabled = config.get('auth.twitch.chat_enabled');
		config.set('auth.twitch.chat_enabled', true);
		jest.spyOn(console, 'log').mockImplementation(() => {});
		jest.spyOn(console, 'warn').mockImplementation(() => {});
	});

	afterEach(() => {
		while (createdUsers.length) {
			const user = createdUsers.pop();
			user._onExpired();
		}
		config.set('auth.twitch.chat_enabled', prevEnabled);
		jest.restoreAllMocks();
	});

	function track(user) {
		createdUsers.push(user);
		const clients = [];
		user._createChatClient = jest.fn(channel => {
			const client = createFakeChatClient(channel);
			clients.push(client);
			return client;
		});
		return { user, clients };
	}

	it('does not connect when chat is disabled, twitch_login is missing, or no 1p view is present', () => {
		config.set('auth.twitch.chat_enabled', false);
		const disabled = track(makeUser());
		disabled.user.getPrivateRoom().addView(createFakeConn('v1'));
		expect(disabled.user._createChatClient).not.toHaveBeenCalled();

		config.set('auth.twitch.chat_enabled', true);
		const unlinked = track(makeUser({ twitch_login: null }));
		unlinked.user.getPrivateRoom().addView(createFakeConn('v2'));
		expect(unlinked.user._createChatClient).not.toHaveBeenCalled();

		const producerOnly = track(makeUser());
		producerOnly.user.addConnection(createFakeConn('p1'));
		expect(producerOnly.user._createChatClient).not.toHaveBeenCalled();
	});

	it('connects anonymously when a private room view joins and routes chat only to private room views', () => {
		const { user, clients } = track(makeUser());
		const producerConn = createFakeConn('producer');
		const viewConn = createFakeConn('view');
		user.addConnection(producerConn);
		user.getPrivateRoom().addView(viewConn);

		expect(user._createChatClient).toHaveBeenCalledTimes(1);
		expect(user._createChatClient).toHaveBeenCalledWith('twitch_player');
		expect(clients[0].connect).toHaveBeenCalledTimes(1);

		viewConn.sent.length = 0;
		producerConn.sent.length = 0;

		// Spam is ignored
		clients[0].emitEvent(
			'onMessage',
			'#twitch_player',
			'bot',
			'visit bigfollows.com today',
			{ id: 'spam-1', userInfo: { displayName: 'Bot', color: '#00ff00' } }
		);
		expect(viewConn.sent).toHaveLength(0);

		// Normal message preserves id, displayName, color, and does not reach producerConn
		clients[0].emitEvent('onMessage', '#twitch_player', 'alice', 'GG!', {
			id: 'msg-1',
			userInfo: { displayName: 'AliceTV', color: '#38bdf8' },
		});
		expect(viewConn.sent).toEqual([
			[
				'message',
				{
					id: 'msg-1',
					user: 'alice',
					username: 'alice',
					display_name: 'AliceTV',
					color: '#38bdf8',
					message: 'GG!',
				},
			],
		]);
		expect(producerConn.sent).toHaveLength(0);
	});

	it('forwards actions, subs, resubs, community subs, raids, and moderation events', () => {
		const { user, clients } = track(makeUser());
		const viewConn = createFakeConn('view');
		user.getPrivateRoom().addView(viewConn);
		viewConn.sent.length = 0;

		const client = clients[0];
		client.emitEvent('onAction', '#twitch_player', 'bob', 'waves', {
			id: 'act-1',
			userInfo: { displayName: 'Bob', color: '#f472b6' },
		});
		client.emitEvent('onSub', '#twitch_player', 'charlie', {
			displayName: 'Charlie',
		});
		client.emitEvent('onResub', '#twitch_player', 'dana', {
			displayName: 'Dana',
			months: 6,
		});
		client.emitEvent('onCommunitySub', '#twitch_player', 'eve', {
			gifterDisplayName: 'Eve',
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
					message: 'Thanks to Dana for resubscribing (6 months)!',
				},
			],
			[
				'message',
				{
					user: 'twitch_player',
					username: 'twitch_player',
					display_name: 'NTC Player',
					message: 'Eve gifted 5 subs to the community!',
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

	it('reconnects on Twitch login rename, disconnects on unlink, and quits on expiry', () => {
		const { user, clients } = track(makeUser());
		const viewConn = createFakeConn('view');
		user.getPrivateRoom().addView(viewConn);
		expect(clients).toHaveLength(1);

		// Rename reconnects to new channel
		user.updateUserFields({
			id: 42,
			login: 'ntc_player',
			secret: 'sec-42',
			display_name: 'NTC Player',
			twitch_login: 'renamed_player',
		});
		expect(clients[0].quit).toHaveBeenCalledTimes(1);
		expect(clients).toHaveLength(2);
		expect(clients[1].channel).toBe('renamed_player');
		expect(clients[1].connect).toHaveBeenCalledTimes(1);

		// Unlink disconnects cleanly without reconnecting
		user.updateUserFields({
			id: 42,
			login: 'ntc_player',
			secret: 'sec-42',
			display_name: 'NTC Player',
			twitch_login: null,
		});
		expect(clients[1].quit).toHaveBeenCalledTimes(1);
		expect(user.chat_client).toBeNull();
		expect(clients).toHaveLength(2);

		// Re-link reconnects because the private room view is still present
		user.updateUserFields({
			id: 42,
			login: 'ntc_player',
			secret: 'sec-42',
			display_name: 'NTC Player',
			twitch_login: 'twitch_player',
		});
		expect(clients).toHaveLength(3);
		expect(clients[2].channel).toBe('twitch_player');

		// Expiry quits the active client
		user._onExpired();
		expect(clients[2].quit).toHaveBeenCalledTimes(1);
		expect(user.chat_client).toBeNull();
	});
});
