// thin wrapper above websocket to handle destruction

import _ from 'lodash';
import EventEmitter from 'events';
import { ulid } from 'ulid';

import BinaryFrame from '../public/js/BinaryFrame.js';

const KICK_DESTROY_DELAY = 1000; // allows UI to get message and know it should not attempt to reconnect
const PING_INTERVAL = 15000;

const WS_CODES = {
	KICK: 4000,
};

class Connection extends EventEmitter {
	constructor(user, socket, meta = new URLSearchParams()) {
		super();

		this.id = `NTC${ulid()}`; // NTC prefix for NesTrisChamps
		this.user = user;
		this.socket = socket;

		// convert the incoming meta to a pojo, not sure if wise
		// but we expect the meta to be serialized often-ish, so might as well pojo-ify it just once
		this.meta = {};

		meta.forEach((value, key) => {
			this.meta[key] = value;
		});

		this.broken = false;
		this._closed = false;

		this._onMessage = this._onMessage.bind(this);
		this._onError = this._onError.bind(this);
		this._onClose = this._onClose.bind(this);
		this._onHeartBeat = this._onHeartBeat.bind(this);

		this.ping = this.ping.bind(this);

		this.socket.on('message', this._onMessage);
		this.socket.on('error', this._onError); // TODO: log?
		this.socket.on('ping', this._onHeartBeat);
		this.socket.on('pong', this._onHeartBeat);
		this.socket.on('close', this._onClose);

		this._onHeartBeat();

		this.send([
			'_init',
			{
				server_ts: Date.now(),
				id: this.id,
			},
		]);
	}

	send(message) {
		if (!this.socket || this._closed) return;
		if (this.socket.readyState !== undefined && this.socket.readyState !== 1) {
			if (this.socket.readyState >= 2) {
				this._onClose(1006, 'closed_on_send');
			}
			return;
		}

		if (Array.isArray(message)) {
			message = JSON.stringify(message);
		}
		// else assumes binary

		this.socket.send(message);
	}

	// When a connection is kicked it can never again emit messages
	// makes cleaning up listener on consumers easier
	kick(reason) {
		if (this._closed) return;
		if (this.socket?.readyState === undefined || this.socket.readyState === 1) {
			this.socket?.send?.(JSON.stringify(['_kick', reason]));
		}
		this.doClose(WS_CODES.KICK, reason);
		this.kick_to = setTimeout(
			() => this._destroy(WS_CODES.KICK, reason),
			KICK_DESTROY_DELAY
		);
	}

	ping() {
		if (this._closed) return;
		this.ping_to = clearTimeout(this.ping_to);
		if (this.is_alive === false) {
			this.doClose(1001, 'ping_timeout');
			this.socket?.terminate?.();
			return;
		}
		this.is_alive = false;
		this.socket?.ping?.(_.noop);
		this.ping_to = setTimeout(this.ping, PING_INTERVAL);
	}

	doClose(code, reason) {
		if (this._closed) return;
		this._closed = true;

		// Disable ping
		this.ping_to = clearTimeout(this.ping_to);

		// Render socket "harmless" while keeping an error handler attached until close completes
		if (this.socket) {
			const off = this.socket.off
				? this.socket.off.bind(this.socket)
				: this.socket.removeListener?.bind(this.socket);
			if (off) {
				off('message', this._onMessage);
				off('error', this._onError);
				off('ping', this._onHeartBeat);
				off('pong', this._onHeartBeat);
				off('close', this._onClose);
			} else {
				this.socket.removeAllListeners?.();
			}
			this.socket.on?.('error', _.noop);
		}

		// Artifical close event for clients to cleanup
		this.emit('close', code, reason);
	}

	_onMessage(message, isBinary) {
		this._onHeartBeat();

		if (isBinary) {
			// binary frames are always game frames
			try {
				message = BinaryFrame.getFrameFromBuffer(message); // throws if message is invalid
			} catch (err) {
				console.warn(
					`Unable to process binary frame: ${err.message} - ${message.length}`
				);
				return;
			}
		} else {
			try {
				message = JSON.parse(message);
			} catch (_err) {
				console.warn(
					`Received non JSON message on connection ${this.id}: ${message
						.toString()
						.substr(1, 60)}`
				);
				return;
			}
		}

		try {
			this.emit('message', message);
		} catch (err) {
			console.warn(`Error while processing msg: ${err.message}`);
		}
	}

	_onError(err) {
		// What to do here? :(
		console.error(err);
	}

	_onHeartBeat() {
		if (this._closed) return;
		this.is_alive = true;
		if (this.ping_to?.refresh) {
			this.ping_to.refresh();
		} else {
			this.ping_to = clearTimeout(this.ping_to);
			this.ping_to = setTimeout(this.ping, PING_INTERVAL);
		}
	}

	_onClose(code = 1000, reason = '') {
		this.doClose(code, reason);
		this._destroy(code, reason);
	}

	_destroy(code = 1000, reason = '') {
		this.ping_to = clearTimeout(this.ping_to);
		this.kick_to = clearTimeout(this.kick_to);
		if (
			this.socket &&
			(this.socket.readyState === undefined || this.socket.readyState < 2)
		) {
			this.socket.close?.(code, reason);
		}
	}
}

export default Connection;
