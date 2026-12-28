export const INITIAL_STATE = {
	connected: false,
	events: [],
	activeEvent: null,
	players: [],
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
				activeEvent:
					p.activeEvent !== undefined ? p.activeEvent : state.activeEvent,
				players: Array.isArray(p.players) ? p.players : state.players,
				error: '',
			};
		}
		case 'event:updated': {
			const p = action.payload || {};
			return {
				...state,
				events: Array.isArray(p.events) ? p.events : state.events,
				activeEvent: p.event?.status === 'active' ? p.event : state.activeEvent,
			};
		}
		case 'players:updated':
			return {
				...state,
				players: Array.isArray(action.payload?.players)
					? action.payload.players
					: state.players,
			};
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
