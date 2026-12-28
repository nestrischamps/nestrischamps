export const INITIAL_STATE = {
	connected: false,
	events: [],
	activeEvent: null,
	players: [],
	wave: {
		name: '',
		status: 'idle',
		duration_sec: 3600,
		started_at: null,
		ends_at: null,
		remaining_sec: 3600,
	},
	stations: [],
	standings: [],
	scores: [],
	pendingPBs: [],
	unlinkedAlertCount: 0,
	overflowMap: {}, // playerId -> { issues: string[], deltaPx: number }
	pin: '',
	error: '',
};

export function eventsReducer(state, action) {
	switch (action.type) {
		case 'connection':
			return { ...state, connected: Boolean(action.connected) };
		case 'error':
			return { ...state, error: action.error || '' };
		case 'pin':
			return { ...state, pin: action.pin || '' };
		case 'snapshot': {
			const p = action.payload || {};
			return {
				...state,
				connected: true,
				events: Array.isArray(p.events) ? p.events : state.events,
				activeEvent: p.activeEvent ?? null,
				players: Array.isArray(p.players) ? p.players : state.players,
				wave: p.wave || state.wave,
				stations: Array.isArray(p.stations) ? p.stations : state.stations,
				standings: Array.isArray(p.standings) ? p.standings : [],
				scores: Array.isArray(p.recentScores) ? p.recentScores : [],
				pendingPBs: Array.isArray(p.pendingPBs) ? p.pendingPBs : [],
				error: '',
			};
		}
		case 'event:updated': {
			const event = action.payload?.event;
			if (!event) return state;
			const exists = state.events.some(e => String(e.id) === String(event.id));
			let events = exists
				? state.events.map(e => (String(e.id) === String(event.id) ? event : e))
				: [event, ...state.events];
			if (event.status === 'active') {
				events = events.map(e =>
					String(e.id) !== String(event.id) && e.status === 'active'
						? { ...e, status: 'paused' }
						: e
				);
			}
			const nextActive =
				event.status === 'active' ||
				(state.activeEvent && String(state.activeEvent.id) === String(event.id))
					? event
					: state.activeEvent;
			const switchedEvent =
				Boolean(nextActive?.id) &&
				String(state.activeEvent?.id ?? '') !== String(nextActive.id);
			return {
				...state,
				events,
				activeEvent: nextActive,
				...(switchedEvent
					? { scores: [], pendingPBs: [], standings: [], unlinkedAlertCount: 0 }
					: {}),
			};
		}
		case 'players:updated':
			return {
				...state,
				players: Array.isArray(action.payload?.players)
					? action.payload.players
					: state.players,
			};
		case 'stations:updated':
			return {
				...state,
				wave: action.payload?.wave || state.wave,
				stations: Array.isArray(action.payload?.stations)
					? action.payload.stations
					: state.stations,
			};
		case 'station:telemetry': {
			const updates = action.payload?.stations || [];
			if (!updates.length) return state;
			const byId = new Map(updates.map(u => [Number(u.station_id), u]));
			return {
				...state,
				stations: state.stations.map(s => {
					const upd = byId.get(Number(s.station_id));
					if (!upd) return s;
					return {
						...s,
						connected: upd.connected,
						in_game: upd.in_game,
						score: upd.score,
						level: upd.level,
						lines: upd.lines,
					};
				}),
			};
		}
		case 'score:recorded': {
			const row = action.payload?.qualScore;
			if (!row) return state;
			const exists = state.scores.some(s => String(s.id) === String(row.id));
			const scores = exists
				? state.scores.map(s => (String(s.id) === String(row.id) ? row : s))
				: [row, ...state.scores];
			return { ...state, scores };
		}
		case 'score:updated': {
			const row = action.payload?.qualScore;
			if (!row) return state;
			return {
				...state,
				scores: state.scores.map(s =>
					String(s.id) === String(row.id) ? row : s
				),
			};
		}
		case 'scores:updated': {
			const { eventId, scores } = action.payload || {};
			if (
				state.activeEvent &&
				eventId &&
				String(state.activeEvent.id) !== String(eventId)
			) {
				return state;
			}
			return {
				...state,
				scores: Array.isArray(scores) ? scores : [],
			};
		}
		case 'standings:updated': {
			const { eventId, standings } = action.payload || {};
			if (
				state.activeEvent &&
				eventId &&
				String(state.activeEvent.id) !== String(eventId)
			) {
				return state;
			}
			return {
				...state,
				standings: Array.isArray(standings) ? standings : state.standings,
			};
		}
		case 'pb:updated':
			return {
				...state,
				pendingPBs: Array.isArray(action.payload?.pendingPBs)
					? action.payload.pendingPBs
					: state.pendingPBs,
			};
		case 'station:unlinked_score':
			return {
				...state,
				unlinkedAlertCount: state.unlinkedAlertCount + 1,
			};
		case 'unlinked:clear':
			return { ...state, unlinkedAlertCount: 0 };
		case 'overflow:set':
			return { ...state, overflowMap: action.overflowMap || {} };
		case 'overflow:patch':
			return {
				...state,
				overflowMap: {
					...state.overflowMap,
					[String(action.playerId)]: action.result,
				},
			};
		default:
			return state;
	}
}

export function formatScore(value) {
	const num = Number(value || 0);
	if (!Number.isFinite(num)) return '0';
	return Math.round(num).toLocaleString('en-US');
}

export function formatCountdown(totalSec) {
	if (totalSec === null || totalSec === undefined || Number.isNaN(totalSec)) {
		return '--:--';
	}
	const neg = totalSec < 0;
	const abs = Math.abs(Math.round(totalSec));
	const h = Math.floor(abs / 3600);
	const m = Math.floor((abs % 3600) / 60);
	const s = abs % 60;
	const mm = String(m).padStart(2, '0');
	const ss = String(s).padStart(2, '0');
	const body = h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
	return neg ? `-${body}` : body;
}

export function getLiveRemainingSec(
	endsAt,
	wave,
	nowMs = Date.now(),
	{ stopped = false, remainingOnPause = null } = {}
) {
	if (stopped || wave?.status === 'ended') {
		return 0;
	}
	if (wave?.status === 'grace') {
		if (endsAt && Date.parse(endsAt) > nowMs) {
			return Math.round((Date.parse(endsAt) - nowMs) / 1000);
		}
		return 0;
	}
	if (wave?.status === 'paused') {
		if (remainingOnPause != null) return remainingOnPause;
		if (wave.remaining_sec_on_pause != null) return wave.remaining_sec_on_pause;
	}
	if (endsAt) {
		return Math.round((Date.parse(endsAt) - nowMs) / 1000);
	}
	if (wave?.status === 'running' && wave.ends_at) {
		return Math.round((Date.parse(wave.ends_at) - nowMs) / 1000);
	}
	if (wave?.status === 'idle') {
		return wave.duration_sec ?? null;
	}
	return null;
}

export function getDuplicateStations(stations = []) {
	const map = new Map();
	for (const s of stations) {
		if (!s.assigned_player?.id) continue;
		const pid = String(s.assigned_player.id);
		if (!map.has(pid)) {
			map.set(pid, {
				player: s.assigned_player,
				stationIds: [],
			});
		}
		map.get(pid).stationIds.push(s.station_id);
	}
	return [...map.values()].filter(entry => entry.stationIds.length > 1);
}

export function createApiClient(getPin = () => '', { onUnauthorized } = {}) {
	async function request(url, { method = 'GET', body } = {}) {
		const headers = {};
		const pin = getPin();
		if (pin) headers['X-Event-Pin'] = pin;
		if (body !== undefined) headers['Content-Type'] = 'application/json';

		const res = await fetch(url, {
			method,
			headers,
			body: body !== undefined ? JSON.stringify(body) : undefined,
		});
		const text = await res.text();
		let data;
		try {
			data = text ? JSON.parse(text) : null;
		} catch (_err) {
			data = text;
		}
		if (!res.ok) {
			if (res.status === 401) {
				onUnauthorized?.();
			}
			const msg =
				(data && typeof data === 'object' && data.error) ||
				`${res.status} ${res.statusText}`;
			throw new Error(msg);
		}
		return data;
	}

	return {
		request,
		get: url => request(url),
		post: (url, body) => request(url, { method: 'POST', body }),
		put: (url, body) => request(url, { method: 'PUT', body }),
		patch: (url, body) => request(url, { method: 'PATCH', body }),
		del: url => request(url, { method: 'DELETE' }),
	};
}
