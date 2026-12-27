import _ from 'lodash';
import UserDAO from '../daos/UserDAO.js';
import Room from './Room.js';
import BinaryFrame from '../public/js/BinaryFrame.js';
import { getLayoutCapabilities } from '../modules/layout_capabilities.js';
import { getDefaultCapabilities } from './Producer.js';

const PRODUCER_FIELDS = [
	'id',
	'login',
	'display_name',
	'profile_image_url',
	'country_code',
	'vdo_ninja_url',
];
const MAX_PLAYERS = 16;

const ALLOWED_PRODUCER_VIEW_COMMANDS = new Set(['setVdoNinjaURL', 'frame']);

function sanitizeAssetUrl(raw) {
	if (typeof raw !== 'string') return '';
	const trimmed = raw.trim();
	if (!trimmed) return '';
	if (/['"();\r\n\\<>]/.test(trimmed)) return '';
	if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
		return trimmed;
	}
	try {
		const u = new URL(trimmed);
		if (u.protocol === 'http:' || u.protocol === 'https:') {
			return u.toString();
		}
	} catch (_err) {
		return '';
	}
	return '';
}

function getBasePlayerData() {
	return {
		id: '',
		login: '',
		display_name: '',
		country_code: '',
		profile_image_url: '',
		vdo_ninja_url: '',
		victories: 0,
		ready: false,
		game_over: false,
		game_locked: false,
		ignoring_practice: false,
		camera: {
			mirror: 0, // horizontal mirror only (for now)
			// can potentially add more here in term of xshift, yshift, zoomin, zoomout, etc...
		},
		remote_calibration: false,
		capabilities: getDefaultCapabilities(),
		last_seed: null,
		last_seed_status: null,
	};
}

function formatBroadcastDisplayName(user, seedOverride = null) {
	const rawName = user?.display_name || '';
	const seed = Number.parseInt(seedOverride ?? user?.seed, 10);
	if (Number.isInteger(seed) && seed > 0) {
		const cleanName = rawName.replace(/^\d+\.\s+/, '');
		return `${seed}. ${cleanName}`;
	}
	return rawName;
}

class MatchRoom extends Room {
	static _seedResolver = null;
	static _stationResolver = null;

	static setSeedResolver(fn) {
		MatchRoom._seedResolver = typeof fn === 'function' ? fn : null;
	}

	static setStationResolver(fn) {
		MatchRoom._stationResolver = typeof fn === 'function' ? fn : null;
	}

	constructor(owner, roomid) {
		super(owner);

		this.producers = new Set(); // users
		this.secret_views = new Set(); // secret view connections
		this.admin = null;
		this.roomid = roomid || '_default';
		this.last_view = null;
		this._producerCapListeners = new Map();
		this._onBehalfProducerUsers = new Map();
		this._slotGates = new WeakMap();
		this.state = {
			bestof: 5,
			lock_after_game_over: false,
			concurrent_2_matches: undefined, // undefined|true|false
			topology_override: null, // null|'single_match'|'dual_match'|'group'
			layout_capabilities: getLayoutCapabilities(null),
			connected_views: [],
			selected_match: null, // 0|1|null
			curtain_logo: null, // url to image or null
			curtains: [false, false],
			profile_cards: [false, false],
			runways_visible: false,
			focused_player: null,
			hide_profile_card_on_next_game: false,
			last_seed: null,
			last_seed_status: null,
			seeds: { all: '', matches: ['', ''] },
			autojoin: false,
			players: [
				// flat user objects - starts with 2 players
				getBasePlayerData(),
				getBasePlayerData(),
			],
		};

		this.handleAdminMessage = this.handleAdminMessage.bind(this);
	}

	setAdmin(connection) {
		// Only owner can be admin
		if (connection.user.id != this.owner.id) {
			connection.kick('forbidden');
			return;
		}

		if (this.admin) {
			this.admin.kick('concurrency_limit');
		}
		this.admin = connection;

		connection.on('message', this.handleAdminMessage);
		connection.once('close', () => {
			if (this.admin == connection) {
				// only overwrite self (for potential race conditions)
				this.admin = null;
			}
		});

		this.admin.send([
			'setOwner',
			{
				id: this.owner.id,
				login: this.owner.login,
			},
		]);
		this.sendStateToAdmin();
	}

	getProducerFields(user) {
		const fields = _.pick(user, PRODUCER_FIELDS);
		const producer = user.getProducer();
		const capabilities = producer?.capabilities
			? { ...producer.capabilities }
			: getDefaultCapabilities();
		fields.remote_calibration = !!(
			producer?.remote_calibration || capabilities.remote_calibration
		);
		fields.capabilities = capabilities;
		return fields;
	}

	hasProducer(user) {
		return this.producers.has(user);
	}

	_attachProducerCapListener(user) {
		const producer = user.getProducer();
		if (!producer || this._producerCapListeners.has(user)) return;

		const onCapabilities = caps => {
			let updated = false;
			this.state.players.forEach(player => {
				if (player.id !== user.id) return;
				player.capabilities = { ...caps };
				player.remote_calibration = !!(
					producer.remote_calibration || caps.remote_calibration
				);
				updated = true;
			});
			if (updated || this.hasProducer(user)) {
				this.sendStateToAdmin();
			}
		};

		this._producerCapListeners.set(user, onCapabilities);
		producer.on('capabilities', onCapabilities);
	}

	_detachProducerCapListener(user) {
		const listener = this._producerCapListeners.get(user);
		if (!listener) return;
		user.getProducer()?.off('capabilities', listener);
		this._producerCapListeners.delete(user);
	}

	addProducer(user) {
		console.log('addProducer', user.id, typeof user.id);
		const is_new_user = !this.hasProducer(user);

		this._attachProducerCapListener(user);

		// Clear any countdown ignored_gameids on reconnect in case a producer restart resets gameid to 1
		this.state.players.forEach(player => {
			if (player.id === user.id) {
				this._getSlotGate(player).ignored_gameids.clear();
			}
		});

		if (is_new_user) {
			this.producers.add(user);

			if (this.state.autojoin) {
				this.autoJoinUser(user);
			}

			this.sendStateToAdmin();
		} else {
			// Sync any refreshed capabilities into existing slots
			const producer = user.getProducer();
			if (producer?.capabilities) {
				this.state.players.forEach(player => {
					if (player.id !== user.id) return;
					player.capabilities = { ...producer.capabilities };
					player.remote_calibration = !!(
						producer.remote_calibration ||
						producer.capabilities.remote_calibration
					);
				});
			}
		}

		// whether or not the user was new, its peer id changed
		// so we need to inform the view
		if (this.last_view) {
			user.getProducer().send(['setViewPeerId', this.last_view.id]);

			this.state.players.forEach((player, pidx) => {
				if (player.id !== user.id) return;

				this.last_view.send([
					'setPeerId',
					pidx,
					user.getProducer().getPeerId(),
				]);
				user.getProducer().send(['makePlayer', pidx, this.getViewMeta()]);
			});
		}
	}

	_getSlotGate(player) {
		let gate = this._slotGates.get(player);
		if (!gate) {
			gate = {
				locked_gameid: null,
				last_locked_gameid: null,
				last_seen_gameid: null,
				ignored_gameids: new Set(),
			};
			this._slotGates.set(player, gate);
		}
		return gate;
	}

	_lockSlot(player, gameid, { isNaturalTopOut = false } = {}) {
		const gate = this._getSlotGate(player);
		gate.locked_gameid = gameid || 0;
		if (isNaturalTopOut && gameid) {
			gate.last_locked_gameid = gameid;
		}
		player.game_locked = true;
	}

	_unlockSlot(player, { ignoreCurrent = false } = {}) {
		const gate = this._getSlotGate(player);
		const wasLocked = gate.locked_gameid !== null;
		const producerGame = player.id
			? this.getProducer(player.id)?.getProducer()?.game
			: null;
		const isCurrentlyOver =
			wasLocked ||
			Boolean(player.game_over || producerGame?.over || producerGame?.top_out);

		if (ignoreCurrent && this.state.lock_after_game_over && isCurrentlyOver) {
			if (gate.locked_gameid) {
				gate.ignored_gameids.add(gate.locked_gameid);
			}
			if (gate.last_seen_gameid) {
				gate.ignored_gameids.add(gate.last_seen_gameid);
			}
		} else {
			gate.ignored_gameids.clear();
		}

		gate.locked_gameid = null;
		player.game_locked = false;
		player.ignoring_practice = false;
	}

	_resetSlotGate(player) {
		const gate = this._getSlotGate(player);
		gate.locked_gameid = null;
		gate.last_locked_gameid = null;
		gate.last_seen_gameid = null;
		gate.ignored_gameids.clear();
		player.game_locked = false;
		player.ignoring_practice = false;
	}

	getProducer(user_id) {
		const iter = this.producers.values();
		let next;

		while ((next = iter.next())) {
			const user = next.value;

			if (!user) return;

			if (user.id === user_id) {
				return user;
			}
		}
	}

	getPlayer(user_id) {
		const data = this.state.players.find(player => player.id === user_id);

		if (data) {
			return this.getProducer(user_id);
		}
	}

	removeProducer(user) {
		const was_present =
			this.hasProducer(user) ||
			this.state.players.some(player => player.id === user.id);

		if (was_present) {
			// drop the producer
			this._detachProducerCapListener(user);
			this.producers.delete(user);

			// remove all players associated to that producer
			let removed_players = 0;
			this.state.players.forEach((player, p_idx) => {
				if (player.id === user.id) {
					removed_players++;
					this.setPlayer(p_idx, null);
				}
			});

			this._clearOrphanedOnBehalfOfUser(user.id);

			if (removed_players && this.state.autojoin) {
				this.doAutoJoin();
			}

			this.sendStateToAdmin();
		}

		// TODO: anything to send to the views?
	}

	_clearOrphanedOnBehalfOfUser(userId) {
		if (!userId) return;
		const stillAssigned = this.state.players.some(
			p => p.id === userId && p.on_behalf_of_user
		);
		if (stillAssigned) return;

		const prodUser = this.getProducer(userId);
		if (prodUser) {
			delete prodUser.on_behalf_of_user;
		}
		const cachedUser = this._onBehalfProducerUsers.get(userId);
		if (cachedUser) {
			delete cachedUser.on_behalf_of_user;
			this._onBehalfProducerUsers.delete(userId);
		}
	}

	_promotePrimaryView() {
		this.last_view = [...this.secret_views].at(-1) || null;

		this.producers.forEach(user => {
			user
				.getProducer()
				.send(['setViewPeerId', this.last_view ? this.last_view.id : null]);
		});

		if (!this.last_view) return;

		this.last_view.send(['setPrimaryView']);
		const viewMeta = this.getViewMeta();

		this.state.players.forEach((player, pidx) => {
			if (!player.id) return;
			const user = this.getProducer(player.id);
			if (!user) return;
			this.last_view.send(['setPeerId', pidx, user.getProducer().getPeerId()]);
			user.getProducer().send(['makePlayer', pidx, viewMeta]);
		});
	}

	_parseConnectionViewMeta(connection) {
		const meta = { ...(connection?.meta || {}) };
		if ('_concurrent_2_matches' in meta) {
			meta._concurrent_2_matches =
				meta._concurrent_2_matches === true ||
				meta._concurrent_2_matches === 'true';
		}
		if ('_players' in meta) {
			meta._players = parseInt(meta._players, 10);
		}
		return meta;
	}

	_recomputeViewsState() {
		const prevViewsJson = JSON.stringify(this.state.connected_views);
		const prevLayoutJson = JSON.stringify(this.state.layout_capabilities);
		const prevConcurrent = this.state.concurrent_2_matches;

		const connectedViews = [];
		const secretCaps = [];

		let lostPrimary = false;
		for (const conn of [...this.views]) {
			if (
				conn._closed ||
				(conn.socket &&
					conn.socket.readyState !== undefined &&
					conn.socket.readyState >= 2)
			) {
				this.views.delete(conn);
				this.secret_views.delete(conn);
				if (conn === this.last_view) {
					lostPrimary = true;
				}
				continue;
			}
			const meta = this._parseConnectionViewMeta(conn);
			const caps = getLayoutCapabilities(meta._layout, meta);
			const isSecret = this.secret_views.has(conn);
			connectedViews.push({
				layout: caps.layout,
				topology: caps.topology,
				players: caps.players,
				match: meta.match ?? null,
				is_primary: conn === this.last_view,
				is_secret: isSecret,
			});
			if (isSecret) {
				secretCaps.push(caps);
			}
		}

		if (lostPrimary) {
			this._promotePrimaryView();
			// Refresh is_primary flag on surviving connected_views entries after promotion
			const surviving = [...this.views];
			let idx = 0;
			for (const conn of surviving) {
				if (connectedViews[idx]) {
					connectedViews[idx].is_primary = conn === this.last_view;
				}
				idx++;
			}
		}

		let nextCaps;
		if (!this.last_view || secretCaps.length === 0) {
			nextCaps = getLayoutCapabilities(null);
		} else {
			const lastCaps = getLayoutCapabilities(
				this.last_view.meta?._layout,
				this._parseConnectionViewMeta(this.last_view)
			);
			const compatibleCaps = secretCaps.filter(
				c => c.topology === lastCaps.topology
			);
			const featureSources =
				compatibleCaps.length > 0 ? compatibleCaps : [lastCaps];
			nextCaps = {
				...lastCaps,
				supports_runways: featureSources.some(c => c.supports_runways),
				supports_focus: featureSources.some(c => c.supports_focus),
				supports_hearts: featureSources.some(c => c.supports_hearts !== false),
				custom_curtain: featureSources.some(c => c.custom_curtain),
			};
		}

		this.state.connected_views = connectedViews;
		this.state.layout_capabilities = nextCaps;

		let nextConcurrent2Matches;
		if (this.state.topology_override === 'dual_match') {
			nextConcurrent2Matches = true;
		} else if (
			this.state.topology_override === 'single_match' ||
			this.state.topology_override === 'group'
		) {
			nextConcurrent2Matches = false;
		} else if (secretCaps.length > 0) {
			nextConcurrent2Matches = nextCaps.concurrent_2_matches;
		} else {
			nextConcurrent2Matches = undefined;
		}

		if (this.state.concurrent_2_matches !== nextConcurrent2Matches) {
			this.state.concurrent_2_matches = nextConcurrent2Matches;
			this.state.selected_match = null;
		}

		return (
			JSON.stringify(connectedViews) !== prevViewsJson ||
			JSON.stringify(nextCaps) !== prevLayoutJson ||
			this.state.concurrent_2_matches !== prevConcurrent
		);
	}

	addView(connection, is_secret_view = true) {
		if (super.addView(connection) === false) return;

		if (is_secret_view) {
			this.secret_views.add(connection);

			if (this.last_view) {
				this.last_view.send(['setSecondaryView']);
			}

			this.last_view = connection;

			this.producers.forEach(user => {
				user.getProducer().send(['setViewPeerId', this.last_view.id]);
			});
		}

		if (this._recomputeViewsState()) {
			this.sendStateToAdmin();
		}

		if (this.state.concurrent_2_matches) {
			connection.send(['setMatch', this.state.selected_match]);
		}

		// do a room state dump for this new view
		connection.send(['setBestOf', this.state.bestof]);
		connection.send(['setCurtainLogo', this.state.curtain_logo]);

		this.state.players.forEach((player, pidx) => {
			connection.send(['setId', pidx, player.id]);
			connection.send(['setLogin', pidx, player.login]);
			connection.send(['setDisplayName', pidx, player.display_name]);
			connection.send(['setCountryCode', pidx, player.country_code]);
			connection.send(['setProfileImageURL', pidx, player.profile_image_url]);
			connection.send(['setVictories', pidx, player.victories]);
			connection.send(['setVdoNinjaURL', pidx, player.vdo_ninja_url]);

			if (player.camera?.mirror) {
				connection.send(['setCameraState', pidx, player.camera]);
			}
			if (player.ready) {
				connection.send(['setReady', pidx, true]);
			}

			if (player.id) {
				const user = this.getProducer(player.id);

				if (!user) return; // how is this happening? 🤔😞

				connection.send(['setPeerId', pidx, user.getProducer().getPeerId()]);

				if (!is_secret_view) return;

				user.getProducer().send(['makePlayer', pidx, this.getViewMeta()]); // could be too fast for call to work ??
			}
		});

		if (this.state.runways_visible) {
			connection.send(['showRunways']);
		}

		if (this.state.concurrent_2_matches) {
			this.state.curtains.forEach((visible, matchIdx) => {
				if (visible) {
					connection.send(['setCurtain', true, matchIdx]);
				}
			});
			this.state.profile_cards.forEach((visible, matchIdx) => {
				if (visible) {
					connection.send(['showProfileCard', true, matchIdx]);
				}
			});
		} else {
			if (this.state.curtains[0]) {
				connection.send(['setCurtain', true]);
			}
			if (this.state.profile_cards[0]) {
				connection.send(['showProfileCard', true, 0]);
			}
		}

		if (this.state.focused_player !== null) {
			connection.send(['focusPlayer', this.state.focused_player]);
		}

		if (this.state.hide_profile_card_on_next_game) {
			connection.send(['setHideProfileCardOnNextGame', true]);
		}
	}

	removeView(connection) {
		super.removeView(connection);
		this.secret_views.delete(connection);

		if (connection === this.last_view) {
			this._promotePrimaryView();
		}

		if (this._recomputeViewsState()) {
			this.sendStateToAdmin();
		}
	}

	getViewMeta() {
		if (!this.last_view) return {};

		return this.last_view.meta;
	}

	// get state of the room:
	// list all connected producers
	// get current best of N count
	// list current victory point
	// list customization on avatars and names
	getState() {
		return {
			producers: [...this.producers].map(user => this.getProducerFields(user)),
			...this.state,
		};
	}

	sendStateToAdmin() {
		this.tellAdmin(['state', this.getState()]);
	}

	tellAdmin(message) {
		if (!this.admin) return;

		this.admin.send(message);
	}

	assertValidPlayer(p_num) {
		if (
			typeof p_num === 'number' &&
			Number.isInteger(p_num) &&
			p_num >= 0 &&
			p_num < MAX_PLAYERS &&
			p_num < this.state.players.length
		) {
			return true;
		}

		throw new RangeError(`Player number is invalid (${p_num})`);
	}

	getPlayerData(player_id) {
		return this.state.players.find(player => player.id === player_id);
	}

	getMaxPossiblePlayers() {
		return Math.min(
			this.getViewMeta()._players ||
				this.state.layout_capabilities?.players ||
				this.state.players.length,
			MAX_PLAYERS
		);
	}

	getMatchPlayerIndices(matchIdx = null) {
		if (matchIdx === 0 || matchIdx === 1) {
			return [matchIdx * 2, matchIdx * 2 + 1].filter(
				idx => idx < this.state.players.length
			);
		}
		if (matchIdx == null) {
			return this.state.players.map((_, idx) => idx);
		}
		return [];
	}

	doAutoJoin() {
		// 1. sort all producers not currently assigned
		const player_user_ids = new Set(
			this.state.players.map(player => player.id)
		);
		const unassigned_producers = [...this.producers]
			.filter(user => !player_user_ids.has(user.id))
			.sort(
				(u1, u2) => u1.match_room_join_ts - u2.match_room_join_ts // breaks encapsulation -_-
			);

		// 2. assign as many of the "dangling" producers as possible
		// not the most computationally efficient way to do it, but nicely readable
		let did_assign = false;
		for (const user of unassigned_producers) {
			did_assign ||= this.autoJoinUser(user);
		}

		return did_assign;
	}

	autoJoinUser(user) {
		const max = Math.min(
			this.getMaxPossiblePlayers(),
			this.state.players.length
		);
		for (let idx = 0; idx < max; idx++) {
			if (!this.state.players[idx]?.id) {
				this.setPlayer(idx, user.id);
				return true;
			}
		}

		return false;
	}

	setPlayer(p_num, p_id) {
		console.log('setPlayer()', p_id, typeof p_id);

		let player_data;
		const player_id = `${p_id}`;

		this.assertValidPlayer(p_num);
		if (!this.state.players[p_num]) {
			throw new RangeError(`Player slot ${p_num} does not exist`);
		}

		const old_player_id = this.state.players[p_num].id;

		if (old_player_id && player_id != old_player_id) {
			// player at p_num is being replaced
			// check if old player was used in more than one slot
			// if not, then user needs to be informed it is dropped as a player
			const still_around =
				this.state.players.filter(player => player.id === old_player_id)
					.length > 1;

			if (!still_around) {
				const user = this.getProducer(this.state.players[p_num].id);

				if (user) {
					// hmm, is this necessary?
					user.getProducer().send(['dropPlayer']);
				}
			}
		}

		const user = this.getProducer(player_id);

		if (!p_id) {
			// player is being erased, get a fresh data set
			player_data = getBasePlayerData();
		} else {
			player_data = this.getPlayerData(player_id);

			if (!player_data && user) {
				player_data = this.getProducerFields(user);
			}
		}

		if (!player_data) {
			console.log(`Room ${this.roomid}: Player not found`);
			return;
		}

		const prevSlot = this.state.players[p_num];
		const preMappedOnBehalf =
			!old_player_id && p_id && prevSlot?.on_behalf_of_user
				? {
						login: prevSlot.login,
						display_name: prevSlot.display_name,
						country_code: prevSlot.country_code,
						...(prevSlot.profile_image_url
							? { profile_image_url: prevSlot.profile_image_url }
							: {}),
						on_behalf_of_user: prevSlot.on_behalf_of_user,
						...(prevSlot.manual_override ? { manual_override: true } : {}),
					}
				: {};

		const stationResolved =
			p_id && !preMappedOnBehalf.on_behalf_of_user && MatchRoom._stationResolver
				? MatchRoom._stationResolver(p_id)
				: null;
		const stationOverlay = stationResolved
			? {
					login: stationResolved.login || player_data.login,
					display_name:
						formatBroadcastDisplayName(stationResolved) ||
						player_data.display_name,
					country_code:
						stationResolved.country_code || player_data.country_code,
					...(sanitizeAssetUrl(stationResolved.profile_image_url)
						? {
								profile_image_url: sanitizeAssetUrl(
									stationResolved.profile_image_url
								),
							}
						: {}),
					on_behalf_of_user: String(stationResolved.id),
				}
			: {};

		this.state.players[p_num] = _.cloneDeep({
			...getBasePlayerData(),
			...player_data,
			...stationOverlay,
			...preMappedOnBehalf,
			victories: 0,
			ready: false,
			game_over: false,
			last_seed: null,
			last_seed_status: null,
			camera:
				p_id && old_player_id === player_id && this.state.players[p_num].camera
					? this.state.players[p_num].camera
					: { mirror: 0 },
		});

		if (old_player_id && old_player_id !== player_id) {
			this._clearOrphanedOnBehalfOfUser(old_player_id);
		}
		if (!p_id && old_player_id) {
			this._clearOrphanedOnBehalfOfUser(old_player_id);
		}

		if (
			user &&
			preMappedOnBehalf.on_behalf_of_user &&
			!MatchRoom._stationResolver
		) {
			user.on_behalf_of_user = {
				id: preMappedOnBehalf.on_behalf_of_user,
				display_name: preMappedOnBehalf.display_name,
			};
			this._onBehalfProducerUsers.set(user.id, user);
		}

		const peerid = user ? user.getProducer().getPeerId() : '';

		// Send data to all views
		this.sendPlayerInfoToViews(p_num);
		this.sendToViews([
			'setCameraState',
			p_num,
			this.state.players[p_num].camera,
		]);
		this.sendToViews(['setReady', p_num, false]);

		// Do this after the main info so peerid doesn't get nuked
		// TODO: only send to main view
		this.sendToViews(['setPeerId', p_num, peerid]);

		// inform producer it is a now a player to restart the video
		if (user) {
			user.getProducer().send(['makePlayer', p_num, this.getViewMeta()]);
		}
	}

	swapPlayers(idxA, idxB) {
		this.assertValidPlayer(idxA);
		this.assertValidPlayer(idxB);

		if (
			idxA >= this.state.players.length ||
			idxB >= this.state.players.length
		) {
			throw new RangeError(`Player indices out of bounds (${idxA}, ${idxB})`);
		}

		if (idxA === idxB) return;

		const temp = this.state.players[idxA];
		this.state.players[idxA] = this.state.players[idxB];
		this.state.players[idxB] = temp;

		if (this.state.focused_player === idxA) {
			this.state.focused_player = idxB;
			this.sendToViews(['focusPlayer', idxB]);
		} else if (this.state.focused_player === idxB) {
			this.state.focused_player = idxA;
			this.sendToViews(['focusPlayer', idxA]);
		}

		for (const pidx of [idxA, idxB]) {
			const player = this.state.players[pidx];
			this._resetSlotGate(player);
			const user = player.id ? this.getProducer(player.id) : null;
			const peerid = user ? user.getProducer().getPeerId() : '';

			this.sendPlayerInfoToViews(pidx);
			this.sendToViews(['setPeerId', pidx, peerid]);
			this.sendToViews([
				'setCameraState',
				pidx,
				player.camera || { mirror: 0 },
			]);
			this.sendToViews(['setReady', pidx, Boolean(player.ready)]);

			if (user) {
				user.getProducer().send(['makePlayer', pidx, this.getViewMeta()]);
			}
		}
	}

	async setPlayerOnBehalfOfUser(p_num, p_id) {
		console.log('setPlayerOnBehalfOfUser()', p_num, p_id, typeof p_id);

		this.assertValidPlayer(p_num);

		const user_id = `${p_id}`;

		if (!/^[1-9]\d*$/.test(user_id)) return;

		const targetSlot = this.state.players[p_num];
		const user_data = await UserDAO.getUserById(user_id, true);
		if (!user_data || this.state.players[p_num] !== targetSlot) return;

		const assignedProducerId = targetSlot.id;
		let producerUserRecord = null;

		// Only update global producer user's on_behalf_of_user when local events
		// is not managing station attribution, and a valid producer is assigned.
		if (
			!MatchRoom._stationResolver &&
			assignedProducerId &&
			/^[1-9]\d*$/.test(String(assignedProducerId))
		) {
			producerUserRecord = await UserDAO.getUserById(assignedProducerId);
			if (this.state.players[p_num] !== targetSlot) return;
		}

		// Find current index dynamically in case swapPlayers ran only? No, targetSlot identity guarantees same occupant;
		// re-resolve currentIdx defensively in case another concurrent slot change occurred.
		const currentIdx = this.state.players.indexOf(targetSlot);
		if (currentIdx === -1) return;

		const resolvedSeed = MatchRoom._seedResolver
			? MatchRoom._seedResolver(user_id)
			: null;
		const broadcastName = formatBroadcastDisplayName(user_data, resolvedSeed);

		Object.assign(targetSlot, {
			login: user_data.login,
			display_name: broadcastName,
			country_code: user_data.country_code,
			on_behalf_of_user: user_id,
			manual_override: true,
		});

		if (producerUserRecord) {
			// warning: this adds state to the global player object. As in, it reaches out of the matchroom and into the whole process
			// it's dirty but sort of fine to do, since a user can only have a single producer at a time
			producerUserRecord.on_behalf_of_user = {
				id: user_id,
				display_name: broadcastName,
			};
			this._onBehalfProducerUsers.set(
				String(assignedProducerId),
				producerUserRecord
			);
		}
		if (!MatchRoom._stationResolver && assignedProducerId) {
			const assignedProducer = this.getProducer(assignedProducerId);
			if (assignedProducer) {
				assignedProducer.on_behalf_of_user = {
					id: user_id,
					display_name: broadcastName,
				};
			}
		}

		this.sendToViews(['setLogin', currentIdx, user_data.login]);
		this.sendToViews(['setDisplayName', currentIdx, broadcastName]);
		this.sendToViews(['setCountryCode', currentIdx, user_data.country_code]);

		// only update the avatar if supplied
		if (
			typeof user_data.profile_image_url === 'string' &&
			user_data.profile_image_url.trim()
		) {
			const cleanAvatar = sanitizeAssetUrl(user_data.profile_image_url);
			if (cleanAvatar) {
				targetSlot.profile_image_url = cleanAvatar;
				this.sendToViews(['setProfileImageURL', currentIdx, cleanAvatar]);
			}
		}
	}

	refreshStationSlot(stationId, participant) {
		const targetId = String(stationId);
		let changed = false;

		this.state.players.forEach((slot, pidx) => {
			if (String(slot.id) !== targetId) return;
			if (slot.manual_override) return;

			if (participant) {
				Object.assign(slot, {
					login: participant.login || slot.login,
					display_name:
						formatBroadcastDisplayName(participant) || slot.display_name,
					country_code: participant.country_code || slot.country_code,
					on_behalf_of_user: String(participant.id),
				});
				const cleanAvatar = sanitizeAssetUrl(participant.profile_image_url);
				if (cleanAvatar) {
					slot.profile_image_url = cleanAvatar;
				}
			} else {
				const prodUser = this.getProducer(slot.id);
				const base = prodUser
					? this.getProducerFields(prodUser)
					: getBasePlayerData();
				slot.login = base.login || '';
				slot.display_name = base.display_name || '';
				slot.country_code = base.country_code || '';
				slot.profile_image_url = base.profile_image_url || '';
				delete slot.on_behalf_of_user;
			}

			this.sendToViews(['setLogin', pidx, slot.login]);
			this.sendToViews(['setDisplayName', pidx, slot.display_name]);
			this.sendToViews(['setCountryCode', pidx, slot.country_code]);
			this.sendToViews(['setProfileImageURL', pidx, slot.profile_image_url]);
			changed = true;
		});

		if (changed) {
			this.sendStateToAdmin();
		}

		return changed;
	}

	refreshParticipantSlots(participant) {
		if (!participant?.id) return false;
		const targetParticipantId = String(participant.id);
		let changed = false;

		this.state.players.forEach((slot, pidx) => {
			if (String(slot.on_behalf_of_user) !== targetParticipantId) return;

			const resolvedSeed =
				participant.seed !== undefined
					? participant.seed
					: MatchRoom._seedResolver
						? MatchRoom._seedResolver(targetParticipantId)
						: null;

			slot.login = participant.login || slot.login;
			slot.display_name =
				formatBroadcastDisplayName(participant, resolvedSeed) ||
				slot.display_name;
			slot.country_code = participant.country_code || slot.country_code;

			const cleanAvatar = sanitizeAssetUrl(participant.profile_image_url);
			if (cleanAvatar) {
				slot.profile_image_url = cleanAvatar;
			}

			if (slot.id) {
				const slotIdStr = String(slot.id);
				const cachedProducer = this._onBehalfProducerUsers.get(slotIdStr);
				if (
					cachedProducer?.on_behalf_of_user &&
					String(cachedProducer.on_behalf_of_user.id) === targetParticipantId
				) {
					cachedProducer.on_behalf_of_user.display_name = slot.display_name;
				}
				const liveProducer = this.getProducer(slot.id);
				if (
					liveProducer?.on_behalf_of_user &&
					String(liveProducer.on_behalf_of_user.id) === targetParticipantId
				) {
					liveProducer.on_behalf_of_user.display_name = slot.display_name;
				}
			}

			this.sendToViews(['setLogin', pidx, slot.login]);
			this.sendToViews(['setDisplayName', pidx, slot.display_name]);
			this.sendToViews(['setCountryCode', pidx, slot.country_code]);
			if (cleanAvatar) {
				this.sendToViews(['setProfileImageURL', pidx, slot.profile_image_url]);
			}
			changed = true;
		});

		if (changed) {
			this.sendStateToAdmin();
		}

		return changed;
	}

	sendPlayerInfoToViews(pidx, data = null) {
		const player = data || this.state.players[pidx];

		this.sendToViews(['setId', pidx, player.id]); // resets the player and game in frontend
		this.sendToViews(['setLogin', pidx, player.login]);
		this.sendToViews(['setDisplayName', pidx, player.display_name]);
		this.sendToViews(['setCountryCode', pidx, player.country_code]);
		this.sendToViews(['setProfileImageURL', pidx, player.profile_image_url]);
		this.sendToViews(['setVictories', pidx, player.victories]);
		this.sendToViews(['setVdoNinjaURL', pidx, player.vdo_ninja_url]);
	}

	async handleAdminMessage(message) {
		let forward_to_views = true;
		let update_admin = true;

		// TODO: Extract this encompassing try..catch to own method
		try {
			if (!Array.isArray(message)) {
				throw new TypeError('Admin message must be an array');
			}
			const [command, ...args] = message;

			switch (command) {
				case 'getState': {
					forward_to_views = false;
					break;
				}

				case 'setPlayer': {
					forward_to_views = false;
					this.setPlayer(...args);
					break;
				}

				case 'setPlayerOnBehalfOfUser': {
					forward_to_views = false;
					await this.setPlayerOnBehalfOfUser(...args);
					break;
				}

				case 'restartCamera': {
					update_admin = false;
					forward_to_views = false;

					const [p_num] = args;

					this.assertValidPlayer(p_num);

					const player_id = this.state.players[p_num].id;
					const user = this.getProducer(player_id);

					if (user && this.last_view) {
						const producer = user.getProducer();

						producer.send(['dropPlayer']);
						producer.send(['setViewPeerId', this.last_view.id]);
						producer.send(['makePlayer', p_num, this.getViewMeta()]); // should reset camera!
					}

					break;
				}

				case 'restartOcr': {
					update_admin = false;
					forward_to_views = false;

					const [p_num] = args;

					this.assertValidPlayer(p_num);

					const player = this.state.players[p_num];
					const gate = this._getSlotGate(player);
					if (
						player.game_locked ||
						player.game_over ||
						gate.ignored_gameids.size > 0
					) {
						player.game_over = false;
						this._unlockSlot(player, { ignoreCurrent: false });
						update_admin = true;
					}

					const player_id = player.id;
					const producer = this.getProducer(player_id)?.getProducer();

					if (producer?.capabilities?.can_restart_ocr) {
						producer.send(['restartOcr']);
					}

					break;
				}

				case 'requestRemoteCalibration': {
					update_admin = false;
					forward_to_views = false;

					const [p_num, admin_peer_id] = args;

					this.assertValidPlayer(p_num);

					const player_id = this.state.players[p_num].id;
					const user = this.getProducer(player_id);

					user
						?.getProducer()
						?.send(['requestRemoteCalibration', admin_peer_id]);

					break;
				}

				case 'mirrorCamera': {
					forward_to_views = false;

					const [p_num] = args;

					this.assertValidPlayer(p_num);

					const camera_state = this.state.players[p_num].camera;

					// 0 not mirrored - 1 mirrored
					camera_state.mirror += 1;
					camera_state.mirror %= 2;

					this.sendToViews(['setCameraState', p_num, camera_state]);

					break; // simple passthrough
				}

				case 'setDisplayName': {
					const [p_num, name] = args;

					this.assertValidPlayer(p_num);

					this.state.players[p_num].display_name = name;

					break;
				}

				case 'setProfileImageURL': {
					const [p_num, url] = args;

					this.assertValidPlayer(p_num);

					const cleanUrl = sanitizeAssetUrl(url);
					this.state.players[p_num].profile_image_url = cleanUrl;
					message = ['setProfileImageURL', p_num, cleanUrl];

					break;
				}

				case 'setCountryCode': {
					const [p_num, country_code] = args;

					this.assertValidPlayer(p_num);

					this.state.players[p_num].country_code = country_code;

					break;
				}

				case 'resetVictories': {
					const [matchIdx = null] = args;
					this.getMatchPlayerIndices(matchIdx).forEach(idx => {
						const player = this.state.players[idx];
						player.victories = 0;
						player.game_over = false;
						this._unlockSlot(player, { ignoreCurrent: false });
					});
					break;
				}

				case 'setVictories': {
					const [p_num, num_victories] = args;

					this.assertValidPlayer(p_num);

					this.state.players[p_num].victories = num_victories;

					break;
				}

				case 'setBestOf': {
					this.state.bestof = args[0];

					break;
				}

				case 'setCurtainLogo': {
					const cleanLogo = sanitizeAssetUrl(args[0]);
					this.state.curtain_logo = cleanLogo || null;
					message = ['setCurtainLogo', this.state.curtain_logo];

					break;
				}

				case 'setCurtain': {
					const [visible, matchIdx = null] = args;
					if (matchIdx === 0 || matchIdx === 1) {
						this.state.curtains[matchIdx] = !!visible;
					} else {
						this.state.curtains = this.state.curtains.map(() => !!visible);
					}
					break;
				}

				case 'showRunways': {
					this.state.runways_visible = true;
					break;
				}

				case 'hideRunways': {
					this.state.runways_visible = false;
					break;
				}

				case 'showProfileCard': {
					const [visible, matchIdx = null] = args;
					const boolVisible = !!visible;
					if (matchIdx === 0 || matchIdx === 1) {
						this.state.profile_cards[matchIdx] = boolVisible;
					} else {
						this.state.profile_cards = this.state.profile_cards.map(
							() => boolVisible
						);
						const hasDualMatchView = this.state.connected_views.some(
							v => v.topology === 'dual_match'
						);
						if (hasDualMatchView) {
							forward_to_views = false;
							this.sendToViews(['showProfileCard', boolVisible, 0]);
							this.sendToViews(['showProfileCard', boolVisible, 1]);
						}
					}
					break;
				}

				case 'setLockAfterGameOver': {
					forward_to_views = false;
					const enabled = !!args[0];
					this.state.lock_after_game_over = enabled;

					for (const player of this.state.players) {
						if (!enabled) {
							this._unlockSlot(player, { ignoreCurrent: false });
							continue;
						}
						const gate = this._getSlotGate(player);
						const producerGame = player.id
							? this.getProducer(player.id)?.getProducer()?.game
							: null;
						if (player.game_over) {
							this._lockSlot(player, gate.last_seen_gameid, {
								isNaturalTopOut: false,
							});
						} else if (
							producerGame &&
							(producerGame.over || producerGame.top_out) &&
							producerGame.gameid !== gate.last_locked_gameid
						) {
							this._lockSlot(
								player,
								producerGame.gameid || gate.last_seen_gameid,
								{ isNaturalTopOut: true }
							);
						}
					}
					break;
				}

				case 'unlockPlayer': {
					forward_to_views = false;
					const [p_num] = args;
					this.assertValidPlayer(p_num);
					const player = this.state.players[p_num];
					player.game_over = false;
					this._unlockSlot(player, { ignoreCurrent: false });
					break;
				}

				case 'unlockMatch': {
					forward_to_views = false;
					const [matchIdx = null] = args;
					this.getMatchPlayerIndices(matchIdx).forEach(idx => {
						const player = this.state.players[idx];
						player.game_over = false;
						this._unlockSlot(player, { ignoreCurrent: false });
					});
					break;
				}

				case 'setWinner': {
					const [p_num] = args;
					this.assertValidPlayer(p_num);
					const markWinnerGameOver = player => {
						player.game_over = true;
						if (this.state.lock_after_game_over) {
							this._lockSlot(
								player,
								this._getSlotGate(player).last_seen_gameid,
								{
									isNaturalTopOut: false,
								}
							);
						}
					};
					if (this.state.concurrent_2_matches) {
						if (p_num < 4) {
							const matchIdx = p_num < 2 ? 0 : 1;
							this.getMatchPlayerIndices(matchIdx).forEach(idx => {
								markWinnerGameOver(this.state.players[idx]);
							});
						} else if (this.state.players[p_num]) {
							markWinnerGameOver(this.state.players[p_num]);
						}
					} else {
						this.state.players.forEach(player => {
							markWinnerGameOver(player);
						});
					}
					break;
				}

				case 'setGameOver': {
					const [p_num] = args;
					this.assertValidPlayer(p_num);
					const player = this.state.players[p_num];
					if (player) {
						player.game_over = true;
						if (this.state.lock_after_game_over) {
							this._lockSlot(
								player,
								this._getSlotGate(player).last_seen_gameid,
								{
									isNaturalTopOut: false,
								}
							);
						}
					}
					break;
				}

				case 'cancelGameOver': {
					const [p_num] = args;
					this.assertValidPlayer(p_num);
					const player = this.state.players[p_num];
					if (player) {
						player.game_over = false;
						this._unlockSlot(player, { ignoreCurrent: false });
					}
					break;
				}

				case 'focusPlayer': {
					const [p_num = null] = args;
					if (p_num !== null) {
						this.assertValidPlayer(p_num);
					}
					this.state.focused_player = p_num;
					break;
				}

				case 'setHideProfileCardOnNextGame': {
					this.state.hide_profile_card_on_next_game = !!args[0];
					break;
				}

				case 'startCountDown': {
					const [_seconds, matchIdx = null] = args;
					this.getMatchPlayerIndices(matchIdx).forEach(idx => {
						const player = this.state.players[idx];
						this._unlockSlot(player, { ignoreCurrent: true });
						player.game_over = false;
					});
					break;
				}

				case 'clearFieldOverlays': {
					const [matchIdx = null] = args;
					this.getMatchPlayerIndices(matchIdx).forEach(idx => {
						const player = this.state.players[idx];
						player.game_over = false;
						this._getSlotGate(player).ignored_gameids.clear();
					});
					if (matchIdx === 0 || matchIdx === 1) {
						this.state.curtains[matchIdx] = false;
						this.state.profile_cards[matchIdx] = false;
					} else {
						this.state.curtains = this.state.curtains.map(() => false);
						this.state.profile_cards = this.state.profile_cards.map(
							() => false
						);
					}
					break;
				}

				case 'swapPlayers': {
					forward_to_views = false;
					this.swapPlayers(...args);
					break;
				}

				case 'setSeed': {
					forward_to_views = false;
					const [seedHexRaw, targetArg = null] = args;
					const seedHex =
						typeof seedHexRaw === 'string'
							? seedHexRaw.trim().toUpperCase()
							: seedHexRaw;
					if (typeof seedHex !== 'string' || !/^[0-9A-F]{6}$/.test(seedHex)) {
						this.state.last_seed_status = 'error';
						this.tellAdmin([
							'consoleAck',
							null,
							'setSeed',
							{ ok: false, seed: seedHexRaw, reason: 'Invalid seed hex' },
						]);
						break;
					}

					const isTargetObj =
						targetArg !== null && typeof targetArg === 'object';
					const matchIdx = isTargetObj
						? (targetArg.match_idx ?? null)
						: targetArg;
					const singlePlayerIdx = isTargetObj
						? (targetArg.player_idx ?? null)
						: null;

					const targetIndices =
						singlePlayerIdx !== null
							? (this.assertValidPlayer(singlePlayerIdx), [singlePlayerIdx])
							: this.getMatchPlayerIndices(matchIdx);

					const sentUsers = new Set();
					for (const pidx of targetIndices) {
						const player = this.state.players[pidx];
						if (!player?.id) continue;
						const user = this.getProducer(player.id);
						const producer = user?.getProducer();
						if (!producer?.capabilities?.can_set_seed) continue;
						player.last_seed = seedHex;
						player.last_seed_status = 'pending';
						if (sentUsers.has(user.id)) continue;
						sentUsers.add(user.id);
						producer.send(['setSeed', seedHex]);
					}

					if (matchIdx === 0 || matchIdx === 1) {
						this.state.seeds.matches[matchIdx] = seedHex;
					} else if (singlePlayerIdx === null) {
						this.state.seeds.all = seedHex;
					}
					this.state.last_seed = seedHex;
					this.state.last_seed_status = sentUsers.size > 0 ? 'pending' : null;
					break;
				}

				case 'setPlayerTag': {
					forward_to_views = false;
					update_admin = false;
					const [p_num, rawTag] = args;
					this.assertValidPlayer(p_num);
					if (typeof rawTag !== 'string' || rawTag.trim().length > 1) {
						break;
					}
					const tag = rawTag.trim().toUpperCase();
					const player = this.state.players[p_num];
					const user = player?.id ? this.getProducer(player.id) : null;
					const producer = user?.getProducer();
					if (producer?.capabilities?.can_set_player_tag) {
						producer.send(['setPlayerTag', tag]);
					}
					break;
				}

				case 'sendInput': {
					forward_to_views = false;
					update_admin = false;
					const [p_num, mask] = args;
					this.assertValidPlayer(p_num);
					if (!Number.isInteger(mask) || mask < 0 || mask > 0xff) {
						break;
					}
					const player = this.state.players[p_num];
					const user = player?.id ? this.getProducer(player.id) : null;
					const producer = user?.getProducer();
					if (producer?.capabilities?.can_send_input) {
						producer.send(['sendInput', mask]);
					}
					break;
				}

				case 'addPlayer': {
					if (this.state.players.length < MAX_PLAYERS) {
						const player = getBasePlayerData();
						const pidx = this.state.players.length;
						this.state.players.push(player);
						this.sendPlayerInfoToViews(pidx);
					}
					forward_to_views = false;
					break;
				}

				case 'ensurePlayerSlots': {
					forward_to_views = false;
					const requested = parseInt(args[0], 10);
					if (
						!Number.isInteger(requested) ||
						requested < 1 ||
						requested > MAX_PLAYERS
					) {
						break;
					}
					const prevLen = this.state.players.length;
					if (prevLen < requested) {
						for (let pidx = prevLen; pidx < requested; pidx++) {
							this.state.players.push(getBasePlayerData());
							this.sendPlayerInfoToViews(pidx);
						}
						if (this.state.autojoin) {
							this.doAutoJoin();
						}
					}
					break;
				}

				case 'setTopologyOverride': {
					forward_to_views = false;
					const raw = args[0];
					if (
						raw === 'single_match' ||
						raw === 'dual_match' ||
						raw === 'group'
					) {
						this.state.topology_override = raw;
					} else if (
						raw === null ||
						raw === undefined ||
						raw === '' ||
						raw === 'auto'
					) {
						this.state.topology_override = null;
					}
					const prevConcurrent = this.state.concurrent_2_matches;
					this._recomputeViewsState();
					if (this.state.concurrent_2_matches && prevConcurrent !== true) {
						this.sendToViews(['setMatch', this.state.selected_match]);
					}
					break;
				}

				case 'removePlayer': {
					const p_num = args[0];

					this.assertValidPlayer(p_num);

					const dropped_player = this.state.players.splice(p_num, 1)[0];

					// Only drop producer if they don't also remain in another slot
					if (
						dropped_player?.id &&
						!this.state.players.some(p => p.id === dropped_player.id)
					) {
						this._clearOrphanedOnBehalfOfUser(dropped_player.id);
						try {
							this.getProducer(dropped_player.id)
								.getProducer()
								.send(['dropPlayer']);
						} catch (_err) {
							// ignore errors
						}
					}

					if (this.state.focused_player === p_num) {
						this.state.focused_player = null;
						this.sendToViews(['focusPlayer', null]);
					} else if (
						this.state.focused_player !== null &&
						this.state.focused_player > p_num
					) {
						this.state.focused_player -= 1;
						this.sendToViews(['focusPlayer', this.state.focused_player]);
					}

					const updatePlayer = pidx => {
						const player = this.state.players[pidx];
						this._resetSlotGate(player);

						this.sendPlayerInfoToViews(pidx);
						this.sendToViews([
							'setCameraState',
							pidx,
							player.camera || { mirror: 0 },
						]);
						this.sendToViews(['setReady', pidx, Boolean(player.ready)]);

						const user = player.id ? this.getProducer(player.id) : null;
						if (user) {
							user.getProducer().send(['makePlayer', pidx, this.getViewMeta()]);
						}

						if (this.last_view) {
							this.last_view.send([
								'setPeerId',
								pidx,
								user ? user.getProducer().getPeerId() : '',
							]);
						}
					};

					// update all shifted players
					for (let pidx = p_num; pidx < this.state.players.length; pidx++) {
						updatePlayer(pidx);
					}

					// finally send dummy data to clear last player
					// warning: this clears the player data, but it doesn't clear the player object itself :(
					// TODO: implement an actual removePlayer() API in views
					const trailingIdx = this.state.players.length;
					this.sendPlayerInfoToViews(trailingIdx, getBasePlayerData());
					this.sendToViews(['setPeerId', trailingIdx, '']);
					this.sendToViews(['setCameraState', trailingIdx, { mirror: 0 }]);
					this.sendToViews(['setReady', trailingIdx, false]);

					forward_to_views = false;
					break;
				}

				case 'setMatch': {
					this.state.selected_match = args[0] ?? null;
					break;
				}

				case 'allowAutoJoin': {
					forward_to_views = false;
					const new_autojoin = !!args[0];

					if (new_autojoin && !this.state.autojoin) {
						this.doAutoJoin();
					}

					this.state.autojoin = new_autojoin;

					break;
				}

				default: {
					console.warn(`Received unknown commands ${command}`);
					// reject any unknown command
					return;
				}
			}

			if (forward_to_views) {
				this.sendToViews(message);
			}

			// update admins with latest state
			if (update_admin) {
				this.sendStateToAdmin();
			}
		} catch (err) {
			console.error(err);
		}
	}

	handleProducerMessage(user, message) {
		// system where you can have one user being multiple players
		let send_count = 0;

		if (Array.isArray(message)) {
			const [cmd] = message;

			if (cmd === 'setCapabilities' || cmd === 'setCompetition') {
				return;
			}

			if (cmd === 'consoleAck') {
				const [, ackCmd, rawResult] = message;
				const rawSeed =
					typeof rawResult?.seed === 'string'
						? rawResult.seed.trim().toUpperCase()
						: null;
				const validSeed =
					rawSeed && /^[0-9A-F]{6}$/.test(rawSeed) ? rawSeed : null;
				const result =
					rawResult && typeof rawResult === 'object'
						? {
								ok: Boolean(rawResult.ok),
								...(validSeed ? { seed: validSeed } : {}),
								...(typeof rawResult.tag === 'string'
									? { tag: rawResult.tag.slice(0, 4) }
									: {}),
								...(Number.isInteger(rawResult.mask)
									? { mask: rawResult.mask & 0xff }
									: {}),
								...(typeof rawResult.reason === 'string'
									? { reason: rawResult.reason.slice(0, 120) }
									: {}),
							}
						: { ok: false };

				const matchingIndices = [];
				this.state.players.forEach((p, p_idx) => {
					if (p.id === user.id) {
						matchingIndices.push(p_idx);
					}
				});
				if (matchingIndices.length === 0) {
					return;
				}

				let seedUpdated = false;
				for (const p_idx of matchingIndices) {
					const p = this.state.players[p_idx];
					if (ackCmd === 'setSeed') {
						// Ignore stale ack for an older seed once a newer seed has been dispatched
						if (validSeed && p.last_seed && validSeed !== p.last_seed) {
							continue;
						}
						if (validSeed) p.last_seed = validSeed;
						p.last_seed_status = result.ok ? 'ok' : 'error';
						seedUpdated = true;
					}
					this.tellAdmin(['consoleAck', p_idx, ackCmd, result]);
				}

				if (ackCmd === 'setSeed' && seedUpdated) {
					const statuses = this.state.players
						.filter(
							p => p.id && p.last_seed && p.last_seed === this.state.last_seed
						)
						.map(p => p.last_seed_status);
					if (statuses.includes('error')) {
						this.state.last_seed_status = 'error';
					} else if (statuses.includes('pending')) {
						this.state.last_seed_status = 'pending';
					} else if (statuses.includes('ok')) {
						this.state.last_seed_status = 'ok';
					}
					this.sendStateToAdmin();
				}
				return;
			}

			if (cmd === 'setReady') {
				const ready = !!message[1];
				this.state.players.forEach((p, p_idx) => {
					if (p.id !== user.id) return;
					if (p.ready !== ready) {
						p.ready = ready;
						this.tellAdmin(['setReady', p_idx, ready]);
					}
					this.sendToViews(['setReady', p_idx, ready]);
				});
				return;
			}

			if (cmd === 'setVdoNinjaURL') {
				const cleanVdoUrl = sanitizeAssetUrl(message[1]);
				user.vdo_ninja_url = cleanVdoUrl;
				this.state.players.forEach((p, p_idx) => {
					if (p.id !== user.id) return;
					p.vdo_ninja_url = cleanVdoUrl;
					this.tellAdmin(['setVdoNinjaURL', p_idx, cleanVdoUrl]);
				});
				message = ['setVdoNinjaURL', cleanVdoUrl];
			}

			if (!ALLOWED_PRODUCER_VIEW_COMMANDS.has(cmd)) {
				return;
			}
		}

		const isBinaryFrame = message instanceof Uint8Array;
		const isLegacyFrame = !isBinaryFrame && !Array.isArray(message);
		const isV5Frame =
			isBinaryFrame &&
			message.length >= 8 &&
			BinaryFrame.getFrameVersion(message) === 5;
		const v5Ready = isV5Frame ? Boolean(message[7] & 0x08) : false;
		const frameGameId = isBinaryFrame
			? BinaryFrame.getGameId(message)
			: isLegacyFrame
				? (message?.gameid ?? null)
				: null;
		const producerGame = user.getProducer()?.game;
		let adminDirty = false;

		this.state.players.forEach((player, p_idx) => {
			if (player.id !== user.id) return;

			if (isBinaryFrame || isLegacyFrame) {
				let v5ReadyChanged = false;
				if (isV5Frame && player.ready !== v5Ready) {
					player.ready = v5Ready;
					this.tellAdmin(['setReady', p_idx, v5Ready]);
					v5ReadyChanged = true;
				}

				const gate = this._getSlotGate(player);
				if (frameGameId) {
					gate.last_seen_gameid = frameGameId;
				}

				if (gate.ignored_gameids.size > 0) {
					if (!frameGameId || gate.ignored_gameids.has(frameGameId)) {
						if (v5ReadyChanged) {
							this.sendToViews(['setReady', p_idx, v5Ready]);
						}
						return;
					}
					gate.ignored_gameids.clear();
				}

				if (
					this.state.lock_after_game_over &&
					gate.locked_gameid === null &&
					producerGame &&
					frameGameId &&
					producerGame.gameid === frameGameId &&
					(producerGame.over || producerGame.top_out) &&
					frameGameId !== gate.last_locked_gameid
				) {
					this._lockSlot(player, frameGameId, { isNaturalTopOut: true });
					adminDirty = true;
				}

				if (gate.locked_gameid !== null && frameGameId !== gate.locked_gameid) {
					if (frameGameId > 0 && !player.ignoring_practice) {
						player.ignoring_practice = true;
						adminDirty = true;
					}
					if (v5ReadyChanged) {
						this.sendToViews(['setReady', p_idx, v5Ready]);
					}
					return;
				}
			}

			if (isBinaryFrame) {
				if (send_count++ > 0) {
					// sendToViews() ultimately relies on socket.write(), which is not synchronous
					// if the same user is assigned to multiple players in the room, then mutating message will
					// cause duplicate frames when player_num overwrites the value.
					// we make a copy to ensure each player gets its own message
					message = new Uint8Array(message);
				}
				BinaryFrame.setPlayerIndex(message, p_idx);
				this.sendGameFrameToViews(message);
			} else if (Array.isArray(message)) {
				this.sendToViews([message[0], p_idx, ...message.slice(1)]);
				// TODO: send message to admin page as well?
			} else {
				// assume frame
				this.sendGameFrameToViews(['frame', p_idx, message]);
			}
		});

		if (adminDirty) {
			this.sendStateToAdmin();
		}
	}

	close(reason) {
		super.close(reason);

		// dodgy iteration that empties the collection as it goes -_-
		this.producers.forEach(user => {
			this.removeProducer(user);
		});

		this.producers.clear(); // not needed, but added for clarity

		if (this.admin) {
			this.admin.kick(reason);
			this.admin = null;
		}

		this.secret_views.clear();
		if (this.last_view) {
			this.last_view.removeAllListeners();
			this.last_view = null;
		}

		this.emit('close');
	}
}

export default MatchRoom;
