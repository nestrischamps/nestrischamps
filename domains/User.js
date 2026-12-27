import { EventEmitter } from 'node:events';
import PrivateRoom from './PrivateRoom.js';
import MatchRoom from './MatchRoom.js';
import Producer from './Producer.js';

import twitchChat from '../modules/TwitchChat.js';
import config from '../modules/config.js';

const USER_SESSION_TIMEOUT = 30 * 60 * 1000; // 30 minutes before we destroy user! TODO: Make tunable
const LEAVE_ROOM_TIMEOUT = 30 * 1000; // allow 30s to reconnect
const CHAT_DISCONNECT_GRACE_MS = 30 * 1000; // avoid flapping chat on OBS reloads

class User extends EventEmitter {
	constructor(user_object) {
		super();

		this.updateUserFields(user_object);

		this.producer = new Producer(this);

		// TODO: can rooms be setup lazily?
		this.private_room = new PrivateRoom(this);
		this.host_room = new MatchRoom(this);

		// match room links this user to the host room of another user
		this.match_room = null;
		this.match_room_join_ts = -1;
		this.leave_room_to = null;

		// keep track of all socket for the user
		// dangerous, could lead to memory leak if not managed well
		this.destroy_to = null;
		this.chat_channel = null;
		this.chat_disconnect_to = null;
		this.connections = new Set();

		this._handleProducerMessage = this._handleProducerMessage.bind(this);
		this._handleProducerClose = this._handleProducerClose.bind(this);
		this._handleMatchRoomClose = this._handleMatchRoomClose.bind(this);

		this.producer.on('message', this._handleProducerMessage);
		this.producer.on('close', this._handleProducerClose);

		this.checkScheduleDestroy();
	}

	updateUserFields(user_object) {
		this.id = user_object.id;
		this.login = user_object.login;
		this.secret = user_object.secret;

		this.email = user_object.email;
		this.seed = user_object.seed ?? null;
		this.display_name = user_object.display_name;
		this.full_name = user_object.full_name;
		this.pronouns = user_object.pronouns;
		this.description = user_object.description;
		this.profile_image_url = user_object.profile_image_url;
		this.dob = user_object.dob;

		this.elo_rank = user_object.elo_rank || 0;
		this.elo_rating = user_object.elo_rating || 0;

		this.country_code = user_object.country_code || this.country_code || 'US';
		this.city = user_object.city ?? this.city ?? '';
		this.timezone = user_object.timezone || this.timezone || 'UTC';
		this.style = user_object.style || this.style || 'das';
		this.controller = user_object.controller || this.controller || 'nes';
		this.rival = user_object.rival ?? this.rival ?? '';
		this.rival_reason = user_object.rival_reason ?? this.rival_reason ?? '';
		this.interests = user_object.interests ?? this.interests ?? '';

		const prev_twitch_login = this.twitch_login;
		this.twitch_login = user_object.twitch_login || null;

		if (this.twitch_login !== prev_twitch_login) {
			if (this.chat_channel) {
				this._disconnectFromTwitchChat();
			}
			if (this.twitch_login && this._needsTwitchChat()) {
				this._connectToTwitchChat();
			}
		} else if (
			!this.chat_channel &&
			this.twitch_login &&
			this._needsTwitchChat()
		) {
			this._connectToTwitchChat();
		}
	}

	setProducerConnection(
		conn,
		{
			match = false,
			competition = false,
			target_user = null,
			remote_calibration = false,
			tts = false,
		}
	) {
		this.addConnection(conn);
		this.producer.setConnection(conn, {
			match,
			competition,
			remote_calibration,
			tts,
		});

		if (this.producer.wantsTts()) {
			this.chat_disconnect_to = clearTimeout(this.chat_disconnect_to);
			this._connectToTwitchChat();
		} else {
			this._scheduleTwitchChatDisconnect();
		}

		if (match) {
			this.joinMatchRoom(target_user);
		} else {
			this.leaveMatchRoom();
			this.makePlayer();
		}
	}

	getProducer() {
		return this.producer;
	}

	getPrivateRoom() {
		return this.private_room;
	}

	getHostRoom() {
		return this.host_room;
	}

	joinMatchRoom(host_user) {
		const new_room = host_user.getHostRoom();

		if (new_room === this.match_room) {
			this.leave_room_to = clearTimeout(this.leave_room_to); // just in case
			new_room.addProducer(this); // this forces a redispatch of the peer ids
			return;
		}

		if (this.match_room) {
			this.leaveMatchRoom();
		}

		this.match_room_join_ts = Date.now();
		this.match_room = new_room;
		this.match_room.addProducer(this);
		this.match_room.once('close', this._handleMatchRoomClose);
	}

	leaveMatchRoom() {
		this.leave_room_to = clearTimeout(this.leave_room_to);

		if (this.match_room) {
			this.match_room.off('close', this._handleMatchRoomClose);
			this.match_room.removeProducer(this);
			this.match_room = null;
			this.match_room_join_ts = -1;
		}
	}

	_handleMatchRoomClose() {
		this.leaveMatchRoom();

		if (this.producer.isMatchConnection()) {
			this.match_room_join_ts = -1;
			this.producer.kick('match_room_closed');
		}
	}

	closeRooms(reason) {
		// send message to all connections in all rooms that rooms are going away
		this.private_room.close(reason);
		this.host_room.close(reason);
	}

	setTwitchToken(token) {
		// in memory only, not in DB
		this.twitch_token = token;
	}

	hasTwitchToken() {
		return !!this.twitch_token;
	}

	setDiscordToken(token) {
		// in memory only, not in DB
		this.discord_token = token;
	}

	hasDiscordToken() {
		return !!this.discord_token;
	}

	setGoogleToken(token) {
		// in memory only, not in DB
		this.google_token = token;
	}

	hasGoogleToken() {
		return !!this.google_token;
	}

	addConnection(conn) {
		this.connections.add(conn);

		conn.once('close', () => {
			this.connections.delete(conn);
			this.checkScheduleDestroy();
		});

		this.checkScheduleDestroy();
	}

	onPrivateRoomViewAdded() {
		this.chat_disconnect_to = clearTimeout(this.chat_disconnect_to);
		this._connectToTwitchChat();
	}

	onPrivateRoomEmpty() {
		this._scheduleTwitchChatDisconnect();
	}

	_needsTwitchChat() {
		return !!(this.private_room?.hasViews() || this.producer?.wantsTts());
	}

	_scheduleTwitchChatDisconnect() {
		if (!this.chat_channel || this._needsTwitchChat()) return;

		this.chat_disconnect_to = clearTimeout(this.chat_disconnect_to);
		this.chat_disconnect_to = setTimeout(() => {
			this.chat_disconnect_to = null;
			if (!this._needsTwitchChat()) {
				this._disconnectFromTwitchChat();
			}
		}, CHAT_DISCONNECT_GRACE_MS);
	}

	makePlayer() {
		if (this.match_room) {
			// TODO refactor
			console.log("there's a match room!");
			// match room manages webcam feed itself
			return;
		}

		if (!this.getProducer().isMatchConnection()) {
			Array.from(this.private_room.views)
				.find(
					connection => connection.id === this.private_room.last_view_peer_id
				)
				?.send(['setPeerId', 0, this.getProducer().getPeerId()]);
			this.getProducer().send([
				'setViewPeerId',
				this.private_room.last_view_peer_id,
			]);
			this.getProducer().send([
				'makePlayer',
				0,
				this.private_room.last_view_meta,
			]);
		}
	}

	checkScheduleDestroy() {
		console.log(
			`checkScheduleDestroy() for user ${this.id}. Connections: ${this.connections.size}`
		);

		this.destroy_to = clearTimeout(this.destroy_to);

		if (this.connections.size > 0) return; // TODO: also check activity on the connections

		// User has no connection, we'll schedule his/her destruction
		this.destroy_to = setTimeout(() => this._onExpired(), USER_SESSION_TIMEOUT);
	}

	_handleProducerMessage(msg) {
		this.private_room.handleProducerMessage(this, msg);

		if (this.match_room) {
			this.match_room.handleProducerMessage(this, msg);
		}
	}

	_handleProducerClose() {
		if (this.match_room) {
			this._scheduleLeaveRoom();
		}
		this._scheduleTwitchChatDisconnect();
	}

	_scheduleLeaveRoom() {
		this.leave_room_to = clearTimeout(this.leave_room_to);
		this.leave_room_to = setTimeout(
			() => this.leaveMatchRoom(),
			LEAVE_ROOM_TIMEOUT
		);
	}

	send(msg) {
		const msg_str = JSON.stringify(msg);

		// TODO: maybe no need to send to producer and admin connections? 🤔
		for (const connection of this.connections) {
			connection.send(msg_str);
		}
	}

	_onExpired() {
		console.log(`User ${this.login} is expiring`);

		this.destroy_to = clearTimeout(this.destroy_to);
		this.leave_room_to = clearTimeout(this.leave_room_to);
		this.closeRooms('expired');
		this.emit('expired');
		this._disconnectFromTwitchChat();
	}

	_disconnectFromTwitchChat() {
		this.chat_disconnect_to = clearTimeout(this.chat_disconnect_to);
		if (!this.chat_channel) return;

		twitchChat.unsubscribe(this.chat_channel, this);
		this.chat_channel = null;
	}

	_connectToTwitchChat() {
		if (!config.get('auth.twitch.chat_enabled')) return;

		if (this.chat_channel || !this.twitch_login) {
			return;
		}

		this.chat_channel = this.twitch_login;
		twitchChat.subscribe(this.chat_channel, this);
	}
}

export default User;
