import {
	html,
	render,
	useReducer,
	useState,
	useEffect,
	useMemo,
	useRef,
} from '/vendor/preact-htm.standalone.mjs';
import {
	INITIAL_STATE,
	eventsReducer,
	createApiClient,
	getDuplicateStations,
} from './store.js';
import { HeaderBar } from './components/HeaderBar.js';
import { RosterTab } from './components/RosterTab.js';
import { OpsTab } from './components/OpsTab.js';
import { StandingsTab } from './components/StandingsTab.js';
import { SyncTab } from './components/SyncTab.js';

function safeParseJson(text, fallback = {}) {
	try {
		return text ? JSON.parse(text) : fallback;
	} catch (_err) {
		return fallback;
	}
}

const bootstrap = safeParseJson(
	document.getElementById('ntc_events_bootstrap')?.textContent,
	{}
);
const VALID_TABS = new Set(['roster', 'ops', 'standings', 'sync']);

function readHashTab() {
	const hash = (window.location.hash || '').replace(/^#/, '');
	return VALID_TABS.has(hash) ? hash : 'roster';
}

function App() {
	const [state, dispatch] = useReducer(eventsReducer, INITIAL_STATE);
	const [activeTab, setActiveTab] = useState(readHashTab);
	const [auditPlayerFilter, setAuditPlayerFilter] = useState('');
	const [toast, setToast] = useState('');
	const toastTimerRef = useRef(null);
	const [nowMs, setNowMs] = useState(Date.now());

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

	function switchTab(tab) {
		if (!VALID_TABS.has(tab)) return;
		setActiveTab(tab);
		window.location.hash = `#${tab}`;
	}

	useEffect(() => {
		const timer = setInterval(() => setNowMs(Date.now()), 1000);
		return () => clearInterval(timer);
	}, []);

	useEffect(() => {
		const onHash = () => setActiveTab(readHashTab());
		window.addEventListener('hashchange', onHash);
		return () => window.removeEventListener('hashchange', onHash);
	}, []);

	useEffect(() => {
		const es = new EventSource('/events/api/stream');
		const events = [
			'snapshot',
			'event:updated',
			'players:updated',
			'stations:updated',
			'station:telemetry',
			'score:recorded',
			'score:updated',
			'scores:updated',
			'standings:updated',
			'pb:updated',
			'station:unlinked_score',
		];
		for (const name of events) {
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

	const dupes = getDuplicateStations(state.stations);

	async function handleSelectEvent(eventId) {
		try {
			await api.post(`/events/api/events/${eventId}/activate`);
			notify('Switched active event');
		} catch (err) {
			reportError(err.message || 'Failed to switch event');
		}
	}

	async function handleCreateEvent(body) {
		try {
			await api.post('/events/api/events', body);
			notify(`Created event "${body.name}"`);
		} catch (err) {
			reportError(err.message || 'Failed to create event');
			throw err;
		}
	}

	return html`
		<div>
			<${HeaderBar}
				state=${state}
				activeTab=${activeTab}
				onTabChange=${switchTab}
				onSelectEvent=${handleSelectEvent}
				onCreateEvent=${handleCreateEvent}
				onError=${reportError}
				hasPin=${Boolean(bootstrap.hasPin)}
				onClearPin=${() => dispatch({ type: 'pin', pin: '' })}
				presets=${bootstrap.presets || {}}
				nowMs=${nowMs}
			/>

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
					dupes.length > 0 &&
					html`<div
						class="notification is-danger is-light py-2 px-3 mb-3 is-size-7"
					>
						Duplicate station assignment:
						${dupes
							.map(
								d =>
									` ${d.player.display_name} on p${d.stationIds.join(' & p')}`
							)
							.join(' · ')}
					</div>`
				}
				${
					state.unlinkedAlertCount > 0 &&
					html`<div
						class="notification is-warning is-light py-2 px-3 mb-3 is-size-7 is-flex is-justify-content-space-between is-align-items-center"
					>
						<span>
							${state.unlinkedAlertCount} station score(s) arrived while no wave
							was active or a station was unassigned.
						</span>
						<button
							type="button"
							class="button is-small is-warning"
							onClick=${() => {
								dispatch({ type: 'unlinked:clear' });
								switchTab('ops');
							}}
						>
							Open Qualifier Ops
						</button>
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
				${
					activeTab === 'roster' &&
					html`<${RosterTab}
						state=${state}
						dispatch=${dispatch}
						api=${api}
						countries=${bootstrap.countries || []}
						onNotify=${notify}
						onError=${reportError}
					/>`
				}
				${
					activeTab === 'ops' &&
					html`<${OpsTab}
						state=${state}
						dispatch=${dispatch}
						api=${api}
						nowMs=${nowMs}
						initialPlayerFilter=${auditPlayerFilter}
						onNotify=${notify}
						onError=${reportError}
					/>`
				}
				${
					activeTab === 'standings' &&
					html`<${StandingsTab}
						state=${state}
						api=${api}
						presets=${bootstrap.presets || {}}
						onNotify=${notify}
						onError=${reportError}
						onJumpToAudit=${pid => {
							setAuditPlayerFilter(String(pid));
							switchTab('ops');
						}}
					/>`
				}
				${
					activeTab === 'sync' &&
					html`<${SyncTab}
						state=${state}
						api=${api}
						onNotify=${notify}
						onError=${reportError}
					/>`
				}
			</main>
		</div>
	`;
}

render(html`<${App} />`, document.getElementById('app'));
