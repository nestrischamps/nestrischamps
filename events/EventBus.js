export class EventBus {
	constructor({ pingIntervalMs = 25000 } = {}) {
		this.clients = new Set();
		this.listeners = new Set();
		this._errorHandlers = new Map();
		this.pingIntervalMs = pingIntervalMs;
		this._pingTimer = null;
	}

	get clientCount() {
		return this.clients.size;
	}

	onClientCountChange(fn) {
		this.listeners.add(fn);
		return () => this.listeners.delete(fn);
	}

	_notifyCountChange() {
		for (const fn of this.listeners) {
			try {
				fn(this.clients.size);
			} catch (_err) {
				// ignore listener errors
			}
		}
	}

	_isWritable(res) {
		return Boolean(res && !res.writableEnded && !res.destroyed);
	}

	_ensurePingTimer() {
		if (this._pingTimer || this.clients.size === 0) return;
		this._pingTimer = setInterval(() => {
			for (const res of [...this.clients]) {
				if (!this._isWritable(res)) {
					this.removeClient(res);
					continue;
				}
				try {
					res.write(': ping\n\n');
				} catch (_err) {
					this.removeClient(res);
				}
			}
		}, this.pingIntervalMs);
		if (this._pingTimer.unref) this._pingTimer.unref();
	}

	_stopPingTimerIfIdle() {
		if (this.clients.size === 0 && this._pingTimer) {
			clearInterval(this._pingTimer);
			this._pingTimer = null;
		}
	}

	addClient(res) {
		if (!this._isWritable(res)) return;
		if (this.clients.has(res)) return;
		this.clients.add(res);
		if (typeof res.on === 'function') {
			const onError = () => this.removeClient(res);
			this._errorHandlers.set(res, onError);
			res.on('error', onError);
		}
		this._ensurePingTimer();
		this._notifyCountChange();
	}

	removeClient(res) {
		const onError = this._errorHandlers.get(res);
		if (onError) {
			if (typeof res.off === 'function') res.off('error', onError);
			else if (typeof res.removeListener === 'function')
				res.removeListener('error', onError);
			this._errorHandlers.delete(res);
		}
		if (!this.clients.delete(res)) return;
		this._stopPingTimerIfIdle();
		this._notifyCountChange();
	}

	sendTo(res, eventName, payload) {
		if (!this._isWritable(res)) return false;
		const data = JSON.stringify(payload);
		try {
			res.write(`event: ${eventName}\ndata: ${data}\n\n`);
			return true;
		} catch (_err) {
			this.removeClient(res);
			return false;
		}
	}

	broadcast(eventName, payload) {
		if (this.clients.size === 0) return;
		const chunk = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
		for (const res of [...this.clients]) {
			if (!this._isWritable(res)) {
				this.removeClient(res);
				continue;
			}
			try {
				res.write(chunk);
			} catch (_err) {
				this.removeClient(res);
			}
		}
	}

	closeAll() {
		if (this._pingTimer) {
			clearInterval(this._pingTimer);
			this._pingTimer = null;
		}
		for (const res of [...this.clients]) {
			const onError = this._errorHandlers.get(res);
			if (onError) {
				if (typeof res.off === 'function') res.off('error', onError);
				else if (typeof res.removeListener === 'function')
					res.removeListener('error', onError);
				this._errorHandlers.delete(res);
			}
			try {
				if (this._isWritable(res)) res.end();
			} catch (_err) {
				// ignore
			}
		}
		this.clients.clear();
		this._notifyCountChange();
	}
}

export default EventBus;
