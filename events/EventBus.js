export class EventBus {
	constructor({ pingIntervalMs = 25000 } = {}) {
		this.clients = new Set();
		this.listeners = new Set();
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

	_ensurePingTimer() {
		if (this._pingTimer || this.clients.size === 0) return;
		this._pingTimer = setInterval(() => {
			for (const res of [...this.clients]) {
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
		this.clients.add(res);
		this._ensurePingTimer();
		this._notifyCountChange();
	}

	removeClient(res) {
		if (!this.clients.delete(res)) return;
		this._stopPingTimerIfIdle();
		this._notifyCountChange();
	}

	sendTo(res, eventName, payload) {
		const data = JSON.stringify(payload);
		res.write(`event: ${eventName}\ndata: ${data}\n\n`);
	}

	broadcast(eventName, payload) {
		if (this.clients.size === 0) return;
		const chunk = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
		for (const res of [...this.clients]) {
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
			try {
				res.end();
			} catch (_err) {
				// ignore
			}
		}
		this.clients.clear();
		this._notifyCountChange();
	}
}

export default EventBus;
