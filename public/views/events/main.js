import {
	html,
	render,
	useReducer,
	useState,
	useEffect,
	useMemo,
	useRef,
} from '/vendor/preact-htm.standalone.mjs';
import { INITIAL_STATE, eventsReducer, createApiClient } from './store.js';
import { RosterTab } from './components/RosterTab.js';

const bootstrap = JSON.parse(
	document.getElementById('ntc_events_bootstrap')?.textContent || '{}'
);

function App() {
	const [state, dispatch] = useReducer(eventsReducer, INITIAL_STATE);
	const [toast, setToast] = useState('');
	const toastTimerRef = useRef(null);

	const api = useMemo(
		() =>
			createApiClient(() => state.pin, {
				onUnauthorized: () => dispatch({ type: 'pin', pin: '' }),
			}),
		[state.pin]
	);

	function notify(msg) {
		if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
		setToast(msg);
		toastTimerRef.current = setTimeout(() => {
			toastTimerRef.current = null;
			setToast('');
		}, 3200);
	}

	function reportError(msg) {
		dispatch({ type: 'error', error: String(msg || 'Request failed') });
	}

	useEffect(() => {
		const es = new EventSource('/events/api/roster/stream');
		for (const name of ['snapshot', 'event:updated', 'players:updated']) {
			es.addEventListener(name, ev => {
				try {
					const payload = JSON.parse(ev.data || '{}');
					dispatch({ type: name, payload });
				} catch (_err) {
					// ignore malformed SSE chunk
				}
			});
		}
		es.onopen = () => dispatch({ type: 'connection', connected: true });
		es.onerror = () => dispatch({ type: 'connection', connected: false });
		return () => es.close();
	}, []);

	async function handleSelectEvent(eventId) {
		if (!eventId) return;
		try {
			await api.post(`/events/api/events/${eventId}/activate`);
			notify('Switched active event');
		} catch (err) {
			reportError(err.message || 'Failed to switch event');
		}
	}

	async function handleCreateEvent() {
		const name = window.prompt('New event name:');
		if (!name || !name.trim()) return;
		try {
			await api.post('/events/api/events', {
				name: name.trim(),
				activate: true,
			});
			notify(`Created event "${name.trim()}"`);
		} catch (err) {
			reportError(err.message || 'Failed to create event');
		}
	}

	const overflowCount = Object.values(state.overflowMap).filter(
		r => r?.issues?.length > 0
	).length;

	return html`
		<div>
			<header class="ntc-header px-4 py-2">
				<div
					class="is-flex is-flex-wrap-wrap is-align-items-center is-justify-content-space-between"
					style="gap: 0.6rem"
				>
					<div class="is-flex is-align-items-center" style="gap: 0.6rem">
						<span class="has-text-weight-bold is-size-5 has-text-white"
							>Event Console</span
						>
						${
							state.events.length > 0 &&
							html`<div class="select is-small">
								<select
									aria-label="Active event"
									value=${state.activeEvent?.id || ''}
									onChange=${e => handleSelectEvent(e.target.value)}
								>
									${state.events.map(
										ev =>
											html`<option key=${ev.id} value=${ev.id}>
												${ev.name}
											</option>`
									)}
								</select>
							</div>`
						}
						<button
							type="button"
							class="button is-small is-dark"
							onClick=${handleCreateEvent}
						>
							+ Event
						</button>
						<span class="tag is-dark ntc-mono">
							${state.players.length} Players
						</span>
						${
							overflowCount > 0 &&
							html`<span class="tag is-danger ntc-mono">
								${overflowCount} Overflow
							</span>`
						}
					</div>
					<div class="is-flex is-align-items-center" style="gap: 0.5rem">
						${
							bootstrap.hasPin &&
							state.pin &&
							html`<button
								type="button"
								class="button is-small is-dark"
								onClick=${() => dispatch({ type: 'pin', pin: '' })}
							>
								Change PIN
							</button>`
						}
						<a
							href="/events/api/roster/export?format=csv"
							class="button is-small is-dark"
							>Export CSV</a
						>
						<a href="/room/admin" class="button is-small is-dark"
							>Match Admin</a
						>
					</div>
				</div>
			</header>

			<main class="section py-3 px-4">
				${
					bootstrap.hasPin &&
					!state.pin &&
					html`
						<div
							class="notification is-dark py-2 px-3 mb-3 is-flex is-align-items-center"
							style="gap: 0.5rem"
						>
							<span class="is-size-7">Admin PIN required for edits:</span>
							<input
								class="input is-small ntc-mono"
								style="max-width: 140px"
								type="password"
								placeholder="Enter PIN"
								onChange=${e => dispatch({ type: 'pin', pin: e.target.value })}
							/>
						</div>
					`
				}
				${
					!state.connected &&
					html`<div
						class="notification is-danger is-light py-2 px-3 mb-3 is-size-7"
					>
						Live stream disconnected. Reconnecting automatically...
					</div>`
				}
				${
					state.error &&
					html`<div
						class="notification is-danger is-light py-2 px-3 mb-3 is-size-7 is-flex is-justify-content-space-between is-align-items-center"
					>
						<span>${state.error}</span>
						<button
							type="button"
							class="delete is-small"
							aria-label="Dismiss error"
							onClick=${() => dispatch({ type: 'error', error: '' })}
						></button>
					</div>`
				}
				${
					toast &&
					html`<div
						class="notification is-success is-light py-2 px-3 mb-3 is-size-7"
					>
						${toast}
					</div>`
				}

				<${RosterTab}
					state=${state}
					dispatch=${dispatch}
					api=${api}
					countries=${bootstrap.countries || []}
					onNotify=${notify}
					onError=${reportError}
				/>
			</main>
		</div>
	`;
}

render(html`<${App} />`, document.getElementById('app'));
