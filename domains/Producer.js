import EventEmitter from 'events';
import Game from '../modules/Game.js';

function parseBoolean(val) {
	if (typeof val === 'string') {
		const lower = val.trim().toLowerCase();
		if (lower === 'true' || lower === '1') return true;
		if (lower === 'false' || lower === '0') return false;
	}
	return !!val;
}

export function getDefaultCapabilities() {
	return {
		capture_type: 'unknown',
		protocol: null,
		firmware_gen: null,
		remote_calibration: false,
		can_restart_ocr: false,
		can_set_seed: false,
		can_set_player_tag: false,
		can_send_input: false,
	};
}

function sanitizeCapabilities(raw, fallbackRemoteCalibration = false) {
	const capture_type =
		typeof raw?.capture_type === 'string' && raw.capture_type.length <= 32
			? raw.capture_type
			: 'unknown';
	const protocol =
		typeof raw?.protocol === 'string' && raw.protocol.length <= 32
			? raw.protocol
			: null;
	const firmware_gen =
		typeof raw?.firmware_gen === 'string' && raw.firmware_gen.length <= 32
			? raw.firmware_gen
			: null;

	return {
		capture_type,
		protocol,
		firmware_gen,
		remote_calibration:
			raw && 'remote_calibration' in raw
				? !!raw.remote_calibration
				: !!fallbackRemoteCalibration,
		can_restart_ocr: !!raw?.can_restart_ocr,
		can_set_seed: !!raw?.can_set_seed,
		can_set_player_tag: !!raw?.can_set_player_tag,
		can_send_input: !!raw?.can_send_input,
	};
}

class Producer extends EventEmitter {
	constructor(user) {
		super();

		this.user = user;

		this.connection = null;
		this.is_match_connection = false;
		this.tts = false;
		this.game = null;
		this.capabilities = getDefaultCapabilities();

		this._handleMessage = this._handleMessage.bind(this);
	}

	setConnection(
		connection,
		{
			match = false,
			competition = false,
			remote_calibration = false,
			tts = false,
		}
	) {
		this.kick('concurrency_limit');

		this.is_match_connection = !!match;
		this.is_competition = !!match || !!competition;
		this.remote_calibration = !!remote_calibration;
		this.tts = !!tts;
		this.capabilities = {
			...getDefaultCapabilities(),
			remote_calibration: !!remote_calibration,
		};

		connection.on('message', this._handleMessage);

		connection.once('close', () => {
			connection.removeAllListeners();

			if (this.connection === connection) {
				this.connection = null;
				this.tts = false;
				this.capabilities = {
					...this.capabilities,
					protocol: null,
					can_restart_ocr: false,
					can_set_seed: false,
					can_set_player_tag: false,
					can_send_input: false,
				};
				this.endGame();
				this.emit('capabilities', this.capabilities);
				this.emit('close');
			}
		});

		connection.once('error', err => {
			this.endGame();
			this.emit('error', err);
		});

		this.connection = connection;

		this.connection.send(['setVdoNinjaURL', this.user.vdo_ninja_url]);
	}

	hasConnection() {
		return !!this.connection;
	}

	isMatchConnection() {
		return this.is_match_connection;
	}

	wantsTts() {
		return !!this.connection && this.tts;
	}

	setCompetition(competition) {
		this.is_competition = parseBoolean(competition);
		if (this.game && !this.game.over) {
			this.game.setCompetition(this.is_competition);
		}
	}

	setGame() {
		if (this.game) {
			delete this.game.onNewGame;
		}

		this.game = new Game(this.user, {
			competition: this.is_competition,
		});

		this.game.onNewGame = frame => {
			console.log(
				`${this.user.login} (${this.user.id}) is starting a new game`
			);

			this.setGame();

			this.game.setFrame(frame);
		};
	}

	endGame() {
		if (this.game) {
			this.game.end();
			this.game = null;
		}
	}

	kick(reason) {
		if (this.connection) {
			this.connection.kick(reason);
			this.endGame();
		}
	}

	getPeerId() {
		if (this.connection) {
			return this.connection.id;
		}
		return '';
	}

	send(message) {
		if (this.connection) {
			this.connection.send(message);
		}
	}

	_handleMessage(message) {
		if (Array.isArray(message)) {
			if (message[0] === 'setCompetition') {
				this.setCompetition(message[1]);
			} else if (
				message[0] === 'setCapabilities' &&
				message[1] &&
				typeof message[1] === 'object'
			) {
				this.capabilities = sanitizeCapabilities(
					message[1],
					this.remote_calibration
				);
				this.remote_calibration = !!this.capabilities.remote_calibration;
				this.emit('capabilities', this.capabilities);
				return;
			}
		}

		if (!this.game) {
			this.setGame();
		}

		if (message instanceof Uint8Array) {
			// this is a game frame, we track it in the game instance
			this.game.setFrame(message); // this call may reset the game as side effect
		}

		this.emit('message', message);
	}
}

export default Producer;
