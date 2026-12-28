import { computeStandings } from './RankingEngine.js';

const MAX_STATIONS = 32;

function sanitizeEventForBroadcast(event) {
	if (!event) return event;
	const config = event.config ? { ...event.config } : {};
	if (config.webhook) {
		config.webhook = {
			url: config.webhook.url || '',
			has_secret: Boolean(config.webhook.secret),
		};
	}
	return { ...event, config };
}

function createEmptyWave() {
	return {
		name: '',
		status: 'idle', // 'idle' | 'running' | 'paused' | 'grace' | 'ended'
		duration_sec: 3600,
		started_at: null,
		ends_at: null,
		paused_at: null,
		remaining_sec_on_pause: null,
	};
}

function createEmptyStationState() {
	return {
		wave: createEmptyWave(),
		stations: {},
	};
}

export class StationRegistry {
	constructor({
		eventDAO,
		rosterDAO = null,
		eventBus,
		userLookup = () => null,
		onStationAssigned = () => {},
		onPlayersRefreshed = () => {},
		now = () => Date.now(),
		telemetryIntervalMs = 1000,
	}) {
		this.eventDAO = eventDAO;
		this.rosterDAO = rosterDAO;
		this.eventBus = eventBus;
		this.userLookup = userLookup;
		this.onStationAssigned = onStationAssigned;
		this.onPlayersRefreshed = onPlayersRefreshed;
		this.now = now;
		this.telemetryIntervalMs = telemetryIntervalMs;

		this.activeEvent = null;
		this.playersCache = new Map(); // playerId string -> player object
		this.standingsCache = new Map(); // String(eventId) -> standings[]
		this.state = createEmptyStationState();
		this.lastQualScoreByStation = new Map();
		this._telemetryTimer = null;
		this._lastTelemetrySig = '';
		this._lastStationLive = new Map(); // stationId -> boolean connected
		this._persistChain = Promise.resolve();

		if (this.eventBus?.onClientCountChange) {
			this.eventBus.onClientCountChange(count => {
				if (count > 0) this._startTelemetry();
				else this._stopTelemetry();
			});
		}
	}

	async init() {
		const active = await this.eventDAO.getActiveEvent();
		this._loadEvent(active);
		await this.refreshPlayersCache({ notifyStations: false });
		return active;
	}

	_loadEvent(event) {
		this.activeEvent = event || null;
		this.lastQualScoreByStation.clear();
		if (!event) {
			this.state = createEmptyStationState();
			return;
		}
		const saved = event.station_state || {};
		this.state = {
			wave: {
				...createEmptyWave(),
				...(saved.wave || {}),
			},
			stations: { ...(saved.stations || {}) },
		};
		this.standingsCache.delete(String(event.id));
	}

	async refreshPlayersCache({
		notifyStations = true,
		eventId = this.activeEvent?.id ?? null,
		fromEventSwitch = false,
		playersOverride = null,
	} = {}) {
		const reader = this.rosterDAO || this.eventDAO;
		const players = Array.isArray(playersOverride)
			? playersOverride
			: await reader.listPlayers('', eventId);
		this.playersCache.clear();
		for (const p of players) {
			this.playersCache.set(String(p.id), p);
		}
		this.onPlayersRefreshed(players, { fromEventSwitch });
		if (notifyStations) {
			for (let id = 1; id <= MAX_STATIONS; id++) {
				const participant = this.getAssignedParticipant(id);
				if (participant) {
					this.onStationAssigned(id, participant);
				}
			}
		}
		return players;
	}

	getPlayersByIdObject() {
		const obj = {};
		for (const [id, p] of this.playersCache.entries()) {
			obj[id] = p;
		}
		return obj;
	}

	async setActiveEvent(event) {
		this._loadEvent(event);
		const players = await this.refreshPlayersCache({
			notifyStations: false,
			fromEventSwitch: true,
		});
		for (let id = 1; id <= MAX_STATIONS; id++) {
			this.onStationAssigned(id, this.getAssignedParticipant(id));
		}
		this.eventBus?.broadcast('event:updated', {
			event: sanitizeEventForBroadcast(this.activeEvent),
		});
		this.eventBus?.broadcast('players:updated', { players });
		this.eventBus?.broadcast('stations:updated', {
			eventId: this.activeEvent?.id ?? null,
			wave: this.getWaveSnapshot(),
			stations: this.getStationsSnapshot(),
		});
		if (event) {
			const scores = this.eventDAO.listQualScores
				? await this.eventDAO.listQualScores(event.id)
				: [];
			const standings = computeStandings(
				scores,
				event.config,
				this.getPlayersByIdObject()
			);
			this.standingsCache.set(String(event.id), standings);
			const pendingPBs = this.eventDAO.getPendingPBs
				? await this.eventDAO.getPendingPBs(event.id)
				: [];
			this.eventBus?.broadcast('standings:updated', {
				eventId: event.id,
				standings,
			});
			this.eventBus?.broadcast('scores:updated', {
				eventId: event.id,
				scores,
			});
			this.eventBus?.broadcast('pb:updated', {
				eventId: event.id,
				pendingPBs,
			});
		} else {
			this.eventBus?.broadcast('standings:updated', {
				eventId: null,
				standings: [],
			});
			this.eventBus?.broadcast('scores:updated', {
				eventId: null,
				scores: [],
			});
			this.eventBus?.broadcast('pb:updated', {
				eventId: null,
				pendingPBs: [],
			});
		}
	}

	async reloadActiveEventMeta(event) {
		if (
			this.activeEvent &&
			event &&
			String(this.activeEvent.id) === String(event.id)
		) {
			this.activeEvent = {
				...this.activeEvent,
				name: event.name,
				slug: event.slug,
				status: event.status,
				config: event.config,
			};
			this.standingsCache.delete(String(event.id));
			const standings = await this.getStandings(event.id, { force: true });
			this.eventBus?.broadcast('event:updated', {
				event: sanitizeEventForBroadcast(this.activeEvent),
			});
			this.eventBus?.broadcast('standings:updated', {
				eventId: event.id,
				standings,
			});
		}
	}

	invalidateStandings(eventId) {
		if (eventId !== null && eventId !== undefined) {
			this.standingsCache.delete(String(eventId));
		} else {
			this.standingsCache.clear();
		}
	}

	async getStandings(eventId, { force = false } = {}) {
		const key = String(eventId);
		if (!force && this.standingsCache.has(key)) {
			return this.standingsCache.get(key);
		}
		const event =
			this.activeEvent && String(this.activeEvent.id) === key
				? this.activeEvent
				: await this.eventDAO.getEventById(eventId);
		if (!event) return [];

		const scores = await this.eventDAO.listQualScores(eventId);
		const isActive = this.activeEvent && String(this.activeEvent.id) === key;
		let playersById;
		if (isActive) {
			playersById = this.getPlayersByIdObject();
		} else {
			const reader = this.rosterDAO || this.eventDAO;
			const eventPlayers = reader?.listPlayers
				? await reader.listPlayers('', eventId)
				: [];
			playersById = {};
			for (const p of eventPlayers) {
				playersById[String(p.id)] = p;
			}
		}
		const standings = computeStandings(scores, event.config, playersById);
		this.standingsCache.set(key, standings);
		return standings;
	}

	_persist() {
		if (!this.activeEvent) return Promise.resolve();
		const eventId = this.activeEvent.id;
		const snapshot = JSON.parse(JSON.stringify(this.state));
		this._persistChain = this._persistChain
			.catch(() => {})
			.then(() => this.eventDAO.saveStationState(eventId, snapshot));
		return this._persistChain;
	}

	_assertStationId(stationId) {
		const id = Number(stationId);
		if (!Number.isInteger(id) || id < 1 || id > MAX_STATIONS) {
			throw new RangeError(`Invalid station id: ${stationId}`);
		}
		return id;
	}

	getAssignedParticipant(stationId) {
		const entry = this.state.stations[String(stationId)];
		if (!entry?.player_id) return null;
		return this.playersCache.get(String(entry.player_id)) || null;
	}

	_getLiveProducerState(stationId) {
		const user =
			this.userLookup(stationId) || this.userLookup(String(stationId));
		const producer = user?.getProducer?.();
		const hasConn =
			typeof producer?.hasConnection === 'function'
				? Boolean(producer.hasConnection())
				: Boolean(producer);
		if (!producer || !hasConn) {
			return {
				connected: false,
				in_game: false,
				score: null,
				level: null,
				lines: null,
			};
		}
		const game = producer.game;
		const inGame = Boolean(game && !game.over && game.data);
		return {
			connected: true,
			in_game: inGame,
			score: inGame ? Number(game.data.score ?? 0) : null,
			level: inGame ? Number(game.data.level ?? 0) : null,
			lines: inGame ? Number(game.data.lines ?? 0) : null,
		};
	}

	getWaveSnapshot() {
		const wave = this.state.wave;
		const nowMs = this.now();
		let remainingSec = null;
		if (wave.status === 'running' && wave.ends_at) {
			remainingSec = Math.round((Date.parse(wave.ends_at) - nowMs) / 1000);
		} else if (
			wave.status === 'paused' &&
			wave.remaining_sec_on_pause != null
		) {
			remainingSec = wave.remaining_sec_on_pause;
		} else if (wave.status === 'idle') {
			remainingSec = wave.duration_sec;
		} else if (wave.status === 'grace' || wave.status === 'ended') {
			remainingSec = 0;
		}
		return {
			...wave,
			remaining_sec: remainingSec,
		};
	}

	getDuplicatePlayerIds() {
		const counts = new Map();
		for (const [stationId, entry] of Object.entries(this.state.stations)) {
			if (!entry?.player_id) continue;
			const pid = String(entry.player_id);
			if (!counts.has(pid)) counts.set(pid, []);
			counts.get(pid).push(Number(stationId));
		}
		const dupes = {};
		for (const [pid, ids] of counts.entries()) {
			if (ids.length > 1) {
				dupes[pid] = ids.sort((a, b) => a - b);
			}
		}
		return dupes;
	}

	getStationsSnapshot() {
		const nowMs = this.now();
		const dupes = this.getDuplicatePlayerIds();
		const list = [];

		for (let id = 1; id <= MAX_STATIONS; id++) {
			const key = String(id);
			const entry = this.state.stations[key] || {};
			const player = entry.player_id
				? this.playersCache.get(String(entry.player_id)) || null
				: null;
			const live = this._getLiveProducerState(id);
			const endsAt =
				entry.ends_at ||
				(this.state.wave.status === 'running' ? this.state.wave.ends_at : null);
			const pausedRemaining =
				entry.remaining_sec_on_pause != null
					? entry.remaining_sec_on_pause
					: this.state.wave.remaining_sec_on_pause;
			const endsMs = endsAt ? Date.parse(endsAt) : NaN;
			const remainingSec =
				entry.stopped || this.state.wave.status === 'ended'
					? 0
					: this.state.wave.status === 'grace'
						? Number.isFinite(endsMs) && endsMs > nowMs
							? Math.round((endsMs - nowMs) / 1000)
							: 0
						: this.state.wave.status === 'paused' && pausedRemaining != null
							? pausedRemaining
							: Number.isFinite(endsMs)
								? Math.round((endsMs - nowMs) / 1000)
								: null;

			list.push({
				station_id: id,
				login: `player${id}`,
				...live,
				assigned_player: player
					? {
							id: String(player.id),
							login: player.login,
							display_name: player.display_name,
							country_code: player.country_code || '',
							seed: player.seed ?? null,
						}
					: null,
				duplicate_stations:
					player && dupes[String(player.id)]
						? dupes[String(player.id)].filter(s => s !== id)
						: [],
				started_at: entry.started_at || null,
				ends_at: endsAt,
				remaining_sec: remainingSec,
				remaining_sec_on_pause: entry.remaining_sec_on_pause ?? null,
				stopped: Boolean(entry.stopped),
				last_qual_score: this.lastQualScoreByStation.get(id) || null,
			});
		}
		return list;
	}

	async assignStation(
		stationId,
		{
			playerId,
			durationSec = null,
			timerMode = 'wave',
			moveFromOther = false,
		} = {}
	) {
		const id = this._assertStationId(stationId);
		const key = String(id);
		const pid = playerId ? String(playerId) : null;

		if (pid && moveFromOther) {
			for (const [otherKey, entry] of Object.entries(this.state.stations)) {
				if (otherKey !== key && String(entry?.player_id) === pid) {
					delete this.state.stations[otherKey];
					this.onStationAssigned(Number(otherKey), null);
				}
			}
		}

		if (!pid) {
			delete this.state.stations[key];
			await this._persist();
			this.onStationAssigned(id, null);
			this._broadcastStations();
			return this.getStationsSnapshot()[id - 1];
		}

		const nowMs = this.now();
		let startedAt = new Date(nowMs).toISOString();
		let endsAt = null;

		if (timerMode === 'personal' && durationSec) {
			endsAt = new Date(nowMs + Number(durationSec) * 1000).toISOString();
		} else if (timerMode === 'custom' && durationSec) {
			endsAt = new Date(nowMs + Number(durationSec) * 1000).toISOString();
		} else if (
			this.state.wave.status === 'running' &&
			this.state.wave.ends_at
		) {
			endsAt = this.state.wave.ends_at;
		} else if (durationSec) {
			endsAt = new Date(nowMs + Number(durationSec) * 1000).toISOString();
		}

		this.state.stations[key] = {
			player_id: pid,
			started_at: startedAt,
			ends_at: endsAt,
			stopped: false,
		};

		await this._persist();
		this.onStationAssigned(id, this.getAssignedParticipant(id));
		this._broadcastStations();
		return this.getStationsSnapshot()[id - 1];
	}

	async clearStation(stationId) {
		return this.assignStation(stationId, { playerId: null });
	}

	async controlStationTimer(stationId, { action, deltaSec = 60 } = {}) {
		const id = this._assertStationId(stationId);
		const key = String(id);
		const existing = this.state.stations[key];
		if (!existing?.player_id && action !== 'reset') {
			return this.getStationsSnapshot()[id - 1];
		}
		const entry = existing || {
			player_id: null,
			stopped: false,
		};
		const nowMs = this.now();

		if (action === 'extend') {
			const baseMs = entry.ends_at
				? Math.max(Date.parse(entry.ends_at), nowMs)
				: this.state.wave.ends_at
					? Math.max(Date.parse(this.state.wave.ends_at), nowMs)
					: nowMs;
			entry.ends_at = new Date(baseMs + Number(deltaSec) * 1000).toISOString();
			entry.stopped = false;
		} else if (action === 'stop') {
			if (entry.ends_at && Date.parse(entry.ends_at) > nowMs) {
				entry.prev_ends_at = entry.ends_at;
			}
			entry.stopped = true;
			entry.ends_at = new Date(nowMs).toISOString();
		} else if (action === 'resume') {
			entry.stopped = false;
			if (entry.prev_ends_at && Date.parse(entry.prev_ends_at) > nowMs) {
				entry.ends_at = entry.prev_ends_at;
				delete entry.prev_ends_at;
			} else if (!entry.ends_at || Date.parse(entry.ends_at) <= nowMs) {
				entry.ends_at = this.state.wave.ends_at || null;
			}
		} else if (action === 'start') {
			const dur =
				Number(deltaSec) || this.activeEvent?.config?.wave_duration_sec || 3600;
			entry.stopped = false;
			delete entry.prev_ends_at;
			entry.started_at = new Date(nowMs).toISOString();
			entry.ends_at = new Date(nowMs + dur * 1000).toISOString();
		} else if (action === 'reset') {
			entry.stopped = false;
			entry.ends_at = null;
			delete entry.prev_ends_at;
		}

		this.state.stations[key] = entry;
		await this._persist();
		this._broadcastStations();
		return this.getStationsSnapshot()[id - 1];
	}

	async startWave({ name, durationSec } = {}) {
		const nowMs = this.now();
		const dur = Math.max(
			60,
			Number(durationSec) || this.activeEvent?.config?.wave_duration_sec || 3600
		);
		const waveName =
			String(name || '').trim() ||
			`Wave ${new Date(nowMs).toISOString().slice(11, 16)}`;
		const startedAt = new Date(nowMs).toISOString();
		const endsAt = new Date(nowMs + dur * 1000).toISOString();

		this.state.wave = {
			name: waveName,
			status: 'running',
			duration_sec: dur,
			started_at: startedAt,
			ends_at: endsAt,
			paused_at: null,
			remaining_sec_on_pause: null,
		};

		// Align active stations to the new wave timer
		for (const entry of Object.values(this.state.stations)) {
			if (!entry?.player_id) continue;
			entry.started_at = startedAt;
			entry.ends_at = endsAt;
			entry.stopped = false;
		}

		await this._persist();
		this._broadcastStations();
		return this.getWaveSnapshot();
	}

	async pauseWave() {
		if (this.state.wave.status !== 'running') return this.getWaveSnapshot();
		const nowMs = this.now();
		const remaining = this.state.wave.ends_at
			? Math.max(
					0,
					Math.round((Date.parse(this.state.wave.ends_at) - nowMs) / 1000)
				)
			: 0;
		this.state.wave = {
			...this.state.wave,
			status: 'paused',
			paused_at: new Date(nowMs).toISOString(),
			remaining_sec_on_pause: remaining,
		};
		for (const entry of Object.values(this.state.stations)) {
			if (!entry?.player_id || entry.stopped) continue;
			if (entry.ends_at) {
				entry.remaining_sec_on_pause = Math.max(
					0,
					Math.round((Date.parse(entry.ends_at) - nowMs) / 1000)
				);
			}
		}
		await this._persist();
		this._broadcastStations();
		return this.getWaveSnapshot();
	}

	async resumeWave() {
		if (this.state.wave.status !== 'paused') return this.getWaveSnapshot();
		const nowMs = this.now();
		const remaining = Math.max(
			0,
			Number(this.state.wave.remaining_sec_on_pause || 0)
		);
		const endsAt = new Date(nowMs + remaining * 1000).toISOString();
		this.state.wave = {
			...this.state.wave,
			status: 'running',
			ends_at: endsAt,
			paused_at: null,
			remaining_sec_on_pause: null,
		};
		for (const entry of Object.values(this.state.stations)) {
			if (!entry?.player_id || entry.stopped) continue;
			if (entry.remaining_sec_on_pause != null) {
				entry.ends_at = new Date(
					nowMs + Math.max(0, Number(entry.remaining_sec_on_pause)) * 1000
				).toISOString();
				entry.remaining_sec_on_pause = null;
			} else {
				entry.ends_at = endsAt;
			}
		}
		await this._persist();
		this._broadcastStations();
		return this.getWaveSnapshot();
	}

	async endWave({ mode = 'grace' } = {}) {
		const nowMs = this.now();
		const nowIso = new Date(nowMs).toISOString();
		const wasPaused = this.state.wave.status === 'paused';
		const prevEndsMs = this.state.wave.ends_at
			? Date.parse(this.state.wave.ends_at)
			: NaN;
		const clampedEndsAt =
			mode === 'grace'
				? wasPaused || !Number.isFinite(prevEndsMs)
					? nowIso
					: new Date(Math.min(prevEndsMs, nowMs)).toISOString()
				: this.state.wave.ends_at || nowIso;
		this.state.wave = {
			...this.state.wave,
			status: mode === 'grace' ? 'grace' : 'ended',
			ends_at: clampedEndsAt,
			paused_at: null,
			remaining_sec_on_pause: 0,
		};
		if (mode === 'grace') {
			for (const entry of Object.values(this.state.stations)) {
				if (!entry?.player_id || entry.stopped) continue;
				const entryEndsMs = entry.ends_at ? Date.parse(entry.ends_at) : NaN;
				if (wasPaused || !Number.isFinite(entryEndsMs)) {
					entry.ends_at = nowIso;
				} else if (entryEndsMs > nowMs) {
					entry.ends_at = nowIso;
				}
			}
		}
		await this._persist();
		this._broadcastStations();
		return this.getWaveSnapshot();
	}

	isStationEligibleToRecord(stationId, startTs) {
		if (!this.activeEvent || this.activeEvent.status !== 'active') return false;
		const entry = this.state.stations[String(stationId)];
		if (!entry?.player_id || entry.stopped) return false;

		const wave = this.state.wave;
		const finishRule =
			this.activeEvent.config?.wave_finish_rule || 'finish_active_game';
		const effectiveStart = Number(startTs) || this.now();

		if (wave.status === 'running') {
			const cutoffStr = entry.ends_at || wave.ends_at;
			if (cutoffStr) {
				const endsMs = Date.parse(cutoffStr);
				if (Number.isFinite(endsMs) && effectiveStart > endsMs) {
					return false;
				}
			}
			return true;
		}

		if (wave.status === 'grace' && finishRule === 'finish_active_game') {
			const cutoffStr = entry.ends_at || wave.ends_at;
			if (!cutoffStr) return false;
			const cutoffMs = Date.parse(cutoffStr);
			return Number.isFinite(cutoffMs) && effectiveStart <= cutoffMs;
		}

		return false;
	}

	async handleGameRecorded({ user, scoreId, report, startTs }) {
		const stationId = Number(user?.id);
		if (
			!Number.isInteger(stationId) ||
			stationId < 1 ||
			stationId > MAX_STATIONS
		) {
			return null;
		}
		if (!this.activeEvent || this.activeEvent.status !== 'active') {
			return null;
		}
		if (!this.isStationEligibleToRecord(stationId, startTs)) {
			this.eventBus?.broadcast('station:unlinked_score', {
				station_id: stationId,
				score_id: scoreId,
				score: Number(report?.score ?? 0),
			});
			return null;
		}

		const minScore =
			Number(this.activeEvent.config?.filters?.min_score ?? 0) || 0;
		const gameScore = Number(report?.score ?? 0);
		if (gameScore < minScore) {
			return null;
		}

		const participant = this.getAssignedParticipant(stationId);
		if (!participant) return null;

		const pbMode = this.activeEvent.config?.pb_mode || 'ask';
		const qualScore = await this.eventDAO.recordAutoQualScore({
			eventId: this.activeEvent.id,
			eventSlug: this.activeEvent.slug,
			roundName: this.state.wave.name || '',
			stationUserId: stationId,
			scoreId,
			participantId: participant.id,
			displayName: participant.display_name,
			pbApproved: pbMode === 'auto',
		});

		if (!qualScore) return null;

		this.lastQualScoreByStation.set(stationId, {
			id: qualScore.id,
			score_id: qualScore.score_id,
			score: qualScore.score,
			datetime: qualScore.datetime,
			replay_url: qualScore.replay_url,
		});

		this.invalidateStandings(this.activeEvent.id);
		const standings = await this.getStandings(this.activeEvent.id, {
			force: true,
		});

		this.eventBus?.broadcast('score:recorded', { qualScore });
		this.eventBus?.broadcast('standings:updated', {
			eventId: this.activeEvent.id,
			standings,
		});
		this._broadcastStations();

		if (pbMode === 'ask') {
			const pendingPBs = await this.eventDAO.getPendingPBs(this.activeEvent.id);
			this.eventBus?.broadcast('pb:updated', {
				eventId: this.activeEvent.id,
				pendingPBs,
			});
		}

		return qualScore;
	}

	_broadcastStations() {
		this.eventBus?.broadcast('stations:updated', {
			eventId: this.activeEvent?.id ?? null,
			wave: this.getWaveSnapshot(),
			stations: this.getStationsSnapshot(),
		});
	}

	_emitTelemetry() {
		const payload = [];
		for (let id = 1; id <= MAX_STATIONS; id++) {
			const live = this._getLiveProducerState(id);
			const wasConnected = Boolean(this._lastStationLive.get(id));
			if (live.connected || wasConnected) {
				payload.push({ station_id: id, ...live });
			}
			if (live.connected) this._lastStationLive.set(id, true);
			else this._lastStationLive.delete(id);
		}
		const sig = JSON.stringify(payload);
		if (sig !== this._lastTelemetrySig) {
			this._lastTelemetrySig = sig;
			if (payload.length > 0) {
				this.eventBus?.broadcast('station:telemetry', { stations: payload });
			}
		}
	}

	_startTelemetry() {
		if (this._telemetryTimer) return;
		this._telemetryTimer = setInterval(
			() => this._emitTelemetry(),
			this.telemetryIntervalMs
		);
		if (this._telemetryTimer.unref) this._telemetryTimer.unref();
	}

	_stopTelemetry() {
		if (this._telemetryTimer) {
			clearInterval(this._telemetryTimer);
			this._telemetryTimer = null;
			this._lastTelemetrySig = '';
			this._lastStationLive.clear();
		}
	}

	close() {
		this._stopTelemetry();
	}
}

export default StationRegistry;
