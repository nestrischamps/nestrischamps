export const DEFAULT_SYNC_WINDOW_MS = 1000;

const CTIME_MOD = 0x10000000;
const CTIME_HALF = CTIME_MOD / 2;
const MAX_CLOCK_JUMP_SLACK_MS = 2000;

function noop() {}

function ctimeDiff(ctime, base) {
	let diff = ctime - base;
	if (diff < -CTIME_HALF) {
		diff += CTIME_MOD;
	} else if (diff > CTIME_HALF) {
		diff -= CTIME_MOD;
	}
	return diff;
}

function isValidGameFrame(frame) {
	return (
		frame != null &&
		frame.score !== null &&
		frame.lines !== null &&
		frame.level !== null
	);
}

export default class GameSyncBuffer {
	constructor(num_players, frame_callback = noop, options = {}) {
		this.num_players = num_players;
		this.frame_callback = frame_callback;

		this.max_window_ms = options.max_window_ms ?? DEFAULT_SYNC_WINDOW_MS;
		this.base_buffer_ms = Math.max(0, options.base_buffer_ms ?? 0);
		this.time_scale = options.time_scale > 0 ? options.time_scale : 1;
		this.auto_arm = Boolean(options.auto_arm);
		this.get_expected_players = options.get_expected_players ?? null;
		this.is_player_in_game = options.is_player_in_game ?? null;
		this.on_sync_start = options.on_sync_start ?? noop;
		this.on_sync_release = options.on_sync_release ?? noop;

		this.state = 'IDLE';
		this._epoch = 0;
		this.window_start_ts = 0;
		this.arm_timer = null;
		this.window_timer = null;
		this.release_timer = null;

		this.slots = Array.from({ length: num_players }, (_, idx) =>
			this._createSlot(idx)
		);
	}

	_createSlot(idx) {
		return {
			idx,
			epoch: 0,
			last_gameid: null,
			ignored_gameids: new Set(),
			gameid: null,
			arrived: false,
			arrival_ts: 0,
			synced: false,
			client_time_base: 0,
			local_time_base: 0,
			queue: [],
			timer: null,
		};
	}

	_clearTimers() {
		if (this.arm_timer) {
			clearTimeout(this.arm_timer);
			this.arm_timer = null;
		}
		if (this.window_timer) {
			clearTimeout(this.window_timer);
			this.window_timer = null;
		}
		if (this.release_timer) {
			clearTimeout(this.release_timer);
			this.release_timer = null;
		}
	}

	_clearSlotPlayback(slot) {
		if (slot.timer) {
			clearTimeout(slot.timer);
			slot.timer = null;
		}
		slot.queue.length = 0;
		slot.epoch += 1;
		slot.gameid = null;
		slot.arrived = false;
		slot.arrival_ts = 0;
		slot.synced = false;
		slot.client_time_base = 0;
		slot.local_time_base = 0;
	}

	reset({ clear_last_gameid = false } = {}) {
		this._epoch += 1;
		this._clearTimers();
		this.state = 'IDLE';
		this.window_start_ts = 0;

		for (const slot of this.slots) {
			this._clearSlotPlayback(slot);
			slot.ignored_gameids.clear();
			if (clear_last_gameid) {
				slot.last_gameid = null;
			}
		}
	}

	arm({ delay_ms = 0 } = {}) {
		if (this.max_window_ms <= 0) {
			this.reset();
			return;
		}

		this._epoch += 1;
		this._clearTimers();
		this.window_start_ts = 0;

		for (const slot of this.slots) {
			this._clearSlotPlayback(slot);
			slot.ignored_gameids.clear();
			if (slot.last_gameid != null) {
				slot.ignored_gameids.add(slot.last_gameid);
			}
		}

		const delay = Math.max(0, delay_ms || 0);
		if (delay > 0) {
			this.state = 'STAGING';
			const epoch = this._epoch;
			this.arm_timer = setTimeout(() => {
				this.arm_timer = null;
				if (this._epoch === epoch && this.state === 'STAGING') {
					this.state = 'ARMED';
				}
			}, delay);
		} else {
			this.state = 'ARMED';
		}
	}

	resetPlayer(player_idx) {
		if (player_idx < 0 || player_idx >= this.num_players) return;

		const slot = this.slots[player_idx];
		this._clearSlotPlayback(slot);
		slot.ignored_gameids.clear();
		slot.last_gameid = null;

		if (this.state === 'COLLECTING') {
			const anyArrived = this.slots.some(s => s.arrived);
			if (!anyArrived) {
				this._clearTimers();
				this.state = 'ARMED';
				this.window_start_ts = 0;
				return;
			}
			this._checkAllArrived();
		}
	}

	destroy() {
		this.reset({ clear_last_gameid: true });
	}

	_getExpectedPlayers() {
		if (typeof this.get_expected_players !== 'function') {
			return this.slots.map(s => s.idx);
		}

		const seen = new Set();
		const expected = [];
		for (const idx of this.get_expected_players() || []) {
			if (idx >= 0 && idx < this.num_players && !seen.has(idx)) {
				seen.add(idx);
				expected.push(idx);
			}
		}
		return expected;
	}

	_allExpectedArrived(expectedPlayers = this._getExpectedPlayers()) {
		if (expectedPlayers.length === 0) {
			return this.slots.some(s => s.arrived);
		}
		return expectedPlayers.every(idx => this.slots[idx]?.arrived);
	}

	_hasOtherPlayerInGame(player_idx) {
		if (typeof this.is_player_in_game !== 'function') {
			return false;
		}
		return this._getExpectedPlayers().some(
			idx => idx !== player_idx && this.is_player_in_game(idx)
		);
	}

	_checkAllArrived() {
		if (this.state === 'COLLECTING' && this._allExpectedArrived()) {
			this._release(false);
		}
	}

	_passthroughFrame(slot, frame) {
		slot.last_gameid = frame.gameid ?? null;
		if (this.base_buffer_ms <= 0) {
			this.frame_callback(slot.idx, frame);
		} else {
			this._enqueueRunningFrame(slot, frame, Date.now());
		}
	}

	setFrame(player_idx, frame) {
		if (player_idx < 0 || player_idx >= this.num_players) return;

		const slot = this.slots[player_idx];

		if (!isValidGameFrame(frame)) {
			this.frame_callback(player_idx, frame);
			return;
		}

		if (this.max_window_ms <= 0) {
			this._passthroughFrame(slot, frame);
			return;
		}

		if (this.state === 'STAGING') {
			// Hold off game frames during pre-arm countdown without overwriting last_gameid
			// or adding early-start gameids to ignored_gameids.
			return;
		}

		if (this.state === 'IDLE') {
			if (
				this.auto_arm &&
				frame.gameid != null &&
				frame.gameid !== slot.last_gameid &&
				!this._hasOtherPlayerInGame(player_idx)
			) {
				this.arm();
			} else {
				this._passthroughFrame(slot, frame);
				return;
			}
		}

		if (this.state === 'ARMED') {
			if (frame.gameid != null && slot.ignored_gameids.has(frame.gameid)) {
				return;
			}

			const expectedPlayers = this._getExpectedPlayers();
			if (expectedPlayers.length > 0 && !expectedPlayers.includes(player_idx)) {
				this._passthroughFrame(slot, frame);
				return;
			}

			slot.last_gameid = frame.gameid ?? null;

			const now = Date.now();
			this.state = 'COLLECTING';
			this.window_start_ts = now;
			slot.arrived = true;
			slot.arrival_ts = now;
			slot.gameid = frame.gameid ?? null;
			slot.queue = [frame];

			this.on_sync_start({
				startTime: now,
				firstPlayerIdx: player_idx,
				expectedPlayers,
			});

			if (this.state !== 'COLLECTING') return;

			if (this._allExpectedArrived(expectedPlayers)) {
				this._release(false);
			} else {
				const epoch = this._epoch;
				this.window_timer = setTimeout(() => {
					this.window_timer = null;
					if (this._epoch === epoch && this.state === 'COLLECTING') {
						this._release(true);
					}
				}, this.max_window_ms);
			}
			return;
		}

		if (this.state === 'COLLECTING') {
			if (frame.gameid != null && slot.ignored_gameids.has(frame.gameid)) {
				return;
			}

			if (!slot.arrived) {
				const expectedPlayers = this._getExpectedPlayers();
				if (
					expectedPlayers.length > 0 &&
					!expectedPlayers.includes(player_idx)
				) {
					this._passthroughFrame(slot, frame);
					return;
				}
				slot.last_gameid = frame.gameid ?? null;
				const now = Date.now();
				slot.arrived = true;
				slot.arrival_ts = now;
				slot.gameid = frame.gameid ?? null;
				slot.queue = [frame];
				this._checkAllArrived();
			} else if (frame.gameid !== slot.gameid) {
				slot.last_gameid = frame.gameid ?? null;
				const now = Date.now();
				slot.gameid = frame.gameid ?? null;
				slot.arrival_ts = now;
				slot.queue = [frame];
			} else {
				slot.last_gameid = frame.gameid ?? null;
				slot.queue.push(frame);
			}
			return;
		}

		// state === 'RUNNING'
		if (frame.gameid != null && slot.ignored_gameids.has(frame.gameid)) {
			return;
		}

		if (
			this.auto_arm &&
			slot.synced &&
			frame.gameid != null &&
			frame.gameid !== slot.gameid &&
			!this._hasOtherPlayerInGame(player_idx)
		) {
			this.arm();
			this.setFrame(player_idx, frame);
			return;
		}

		slot.last_gameid = frame.gameid ?? null;
		slot.ignored_gameids.clear();
		this._enqueueRunningFrame(slot, frame, Date.now());
	}

	_release(timedOut) {
		if (this.window_timer) {
			clearTimeout(this.window_timer);
			this.window_timer = null;
		}

		const sync_ts = Date.now();
		const render_ts = sync_ts + this.base_buffer_ms;
		const epoch = ++this._epoch;
		this.state = 'RUNNING';

		const expectedPlayers = this._getExpectedPlayers();
		const syncedPlayers = [];
		const missingPlayers = [];
		const offsets = {};

		for (const slot of this.slots) {
			if (slot.arrived && slot.queue.length > 0) {
				slot.synced = true;
				slot.client_time_base = slot.queue[0].ctime;
				slot.local_time_base = render_ts;
				slot.ignored_gameids.clear();
				syncedPlayers.push(slot.idx);
				offsets[slot.idx] = Math.max(0, sync_ts - slot.arrival_ts);
			} else {
				slot.synced = false;
				if (expectedPlayers.includes(slot.idx)) {
					missingPlayers.push(slot.idx);
				}
			}
		}

		const releaseInfo = {
			syncTime: sync_ts,
			renderTime: render_ts,
			syncedPlayers,
			missingPlayers,
			timedOut,
			offsets,
		};

		const emitRelease = () => {
			if (this._epoch !== epoch) return;
			this.on_sync_release(releaseInfo);
			if (this._epoch !== epoch) return;

			for (const idx of syncedPlayers) {
				if (this._epoch !== epoch) return;
				this._flushSlot(this.slots[idx]);
			}
		};

		if (this.base_buffer_ms > 0) {
			this.release_timer = setTimeout(() => {
				this.release_timer = null;
				emitRelease();
			}, this.base_buffer_ms);
		} else {
			emitRelease();
		}
	}

	_enqueueRunningFrame(slot, frame, now) {
		if (
			!slot.synced ||
			(frame.gameid != null && frame.gameid !== slot.gameid)
		) {
			if (slot.timer) {
				clearTimeout(slot.timer);
				slot.timer = null;
			}
			slot.queue.length = 0;
			slot.epoch += 1;
			slot.synced = true;
			slot.gameid = frame.gameid ?? null;
			slot.client_time_base = frame.ctime;
			slot.local_time_base = now + this.base_buffer_ms;
		}

		slot.queue.push(frame);

		if (
			this.release_timer &&
			slot.local_time_base > now &&
			slot.queue.length > 1
		) {
			return;
		}

		if (slot.timer && slot.queue.length > 1) {
			const headTarget = this._getFrameTargetTime(slot, slot.queue[0]);
			const maxAllowedDelay =
				Math.max(0, this.max_window_ms) +
				this.base_buffer_ms +
				MAX_CLOCK_JUMP_SLACK_MS;
			if (headTarget > now && headTarget - now <= maxAllowedDelay) {
				return;
			}
		}

		this._flushSlot(slot);
	}

	_getFrameTargetTime(slot, frame) {
		const elapsed =
			ctimeDiff(frame.ctime, slot.client_time_base) / this.time_scale;
		return slot.local_time_base + elapsed;
	}

	_flushSlot(slot) {
		if (slot.timer) {
			clearTimeout(slot.timer);
			slot.timer = null;
		}

		const epoch = this._epoch;
		const slotEpoch = slot.epoch;
		const maxAllowedDelay =
			Math.max(0, this.max_window_ms) +
			this.base_buffer_ms +
			MAX_CLOCK_JUMP_SLACK_MS;

		while (slot.queue.length > 0) {
			const now = Date.now();
			const nextFrame = slot.queue[0];
			let targetTime = this._getFrameTargetTime(slot, nextFrame);

			if (targetTime - now > maxAllowedDelay) {
				slot.client_time_base = nextFrame.ctime;
				slot.local_time_base = now + this.base_buffer_ms;
				targetTime = slot.local_time_base;
			}

			if (targetTime <= now) {
				slot.queue.shift();
				this.frame_callback(slot.idx, nextFrame);
				if (this._epoch !== epoch || slot.epoch !== slotEpoch) return;
			} else {
				const delay = Math.max(0, Math.ceil(targetTime - now));
				slot.timer = setTimeout(() => {
					slot.timer = null;
					if (this._epoch === epoch && slot.epoch === slotEpoch) {
						this._flushSlot(slot);
					}
				}, delay);
				break;
			}
		}
	}
}
