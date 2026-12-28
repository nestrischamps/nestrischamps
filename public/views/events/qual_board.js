import {
	html,
	render,
	useState,
	useEffect,
	useRef,
} from '/vendor/preact-htm.standalone.mjs';
import { formatScore, formatCountdown, getLiveRemainingSec } from './store.js';

function safeParseJson(text, fallback = {}) {
	try {
		return text ? JSON.parse(text) : fallback;
	} catch (_err) {
		return fallback;
	}
}

const bootstrap = safeParseJson(
	document.getElementById('ntc_qual_bootstrap')?.textContent,
	{}
);
const params = new URLSearchParams(window.location.search);
const mode = params.get('mode') === 'obs' ? 'obs' : 'venue';
const pageSize = Math.max(4, Number(params.get('page_size')) || 16);
const rotateSec = params.has('rotate') ? Number(params.get('rotate')) : 12;
const showTicker = params.get('ticker') !== '0';

if (mode === 'obs') {
	document.body.classList.add('obs-mode');
}

function QualBoard() {
	const [event, setEvent] = useState(bootstrap.event || {});
	const [standings, setStandings] = useState([]);
	const [wave, setWave] = useState({ status: 'idle', remaining_sec: null });
	const [page, setPage] = useState(0);
	const [connected, setConnected] = useState(true);
	const [nowMs, setNowMs] = useState(Date.now());
	const [ticker, setTicker] = useState('');
	const [pulseIds, setPulseIds] = useState(new Set());
	const eventStatusRef = useRef(event?.status);
	eventStatusRef.current = event?.status;

	const cutline = params.has('top')
		? Number(params.get('top'))
		: Number(event?.config?.cutline ?? 32);
	const totalPages = Math.max(1, Math.ceil(standings.length / pageSize));
	const safePage = page % totalPages;
	const startIdx = safePage * pageSize;
	const pageRows = standings.slice(startIdx, startIdx + pageSize);

	useEffect(() => {
		fetch(`/events/api/events/${event.id}/standings`)
			.then(r => r.json())
			.then(data => {
				if (data.event) setEvent(data.event);
				if (Array.isArray(data.standings)) setStandings(data.standings);
				if (data.wave) setWave(data.wave);
			})
			.catch(() => {});
	}, [event.id]);

	useEffect(() => {
		const es = new EventSource('/events/api/stream');
		es.onopen = () => setConnected(true);
		es.onerror = () => setConnected(false);
		es.addEventListener('snapshot', ev => {
			const data = safeParseJson(ev.data, {});
			const isThisActive =
				data.activeEvent && String(data.activeEvent.id) === String(event.id);
			if (isThisActive) {
				if (data.wave) setWave(data.wave);
				if (Array.isArray(data.standings)) setStandings(data.standings);
			} else if (data.activeEvent) {
				setWave({ status: 'idle', remaining_sec: null });
			}
		});
		es.addEventListener('stations:updated', ev => {
			const data = safeParseJson(ev.data, {});
			if (data.eventId !== undefined && data.eventId !== null) {
				if (String(data.eventId) === String(event.id) && data.wave) {
					setWave(data.wave);
				}
			} else if (eventStatusRef.current === 'active' && data.wave) {
				setWave(data.wave);
			}
		});
		es.addEventListener('event:updated', ev => {
			const data = safeParseJson(ev.data, {});
			if (data.event && String(data.event.id) === String(event.id)) {
				setEvent(data.event);
			}
		});
		es.addEventListener('standings:updated', ev => {
			const data = safeParseJson(ev.data, {});
			if (
				String(data.eventId) === String(event.id) &&
				Array.isArray(data.standings)
			) {
				setStandings(prev => {
					const prevRank = new Map(
						prev.map(r => [String(r.player_id), r.rank])
					);
					const changed = new Set();
					for (const r of data.standings) {
						if (prevRank.get(String(r.player_id)) !== r.rank) {
							changed.add(String(r.player_id));
						}
					}
					if (changed.size > 0) {
						setPulseIds(changed);
						setTimeout(() => setPulseIds(new Set()), 3000);
					}
					return data.standings;
				});
			}
		});
		es.addEventListener('score:recorded', ev => {
			const data = safeParseJson(ev.data, {});
			const q = data.qualScore;
			if (q && String(q.event_id) === String(event.id)) {
				setTicker(
					`NEW SCORE: ${q.display_name} posted ${formatScore(q.score)} on p${q.station_id || '?'}`
				);
			}
		});
		return () => es.close();
	}, [event.id]);

	useEffect(() => {
		const t = setInterval(() => setNowMs(Date.now()), 1000);
		return () => clearInterval(t);
	}, []);

	useEffect(() => {
		if (!rotateSec || rotateSec <= 0 || totalPages <= 1) return;
		const t = setInterval(
			() => setPage(p => (p + 1) % totalPages),
			rotateSec * 1000
		);
		return () => clearInterval(t);
	}, [totalPages]);

	const cfg = event.config || {};
	const primaryLabel =
		cfg.mode === 'tiered_points'
			? 'Points'
			: cfg.mode === 'top_n'
				? `Top-${cfg.top_n?.n || 3}`
				: `${formatScore(cfg.threshold_kicker?.threshold || 999999)}+`;
	const remaining = getLiveRemainingSec(null, wave, nowMs);

	return html`
		<div class="board">
			<div class="board-header">
				<div class="board-title">${event.name}</div>
				<div class="board-meta">
					<span class="pill">Top ${cutline} · ${primaryLabel}</span>
					${
						wave.status === 'running'
							? html`<span class="pill is-live">
									${wave.name || 'LIVE'} ${formatCountdown(remaining)}
								</span>`
							: html`<span class="pill"
									>${wave.status === 'ended' ? 'FINAL' : 'STANDINGS'}</span
								>`
					}
					${
						totalPages > 1 &&
						html`<span class="pill">Page ${safePage + 1}/${totalPages}</span>`
					}
				</div>
			</div>

			<table>
				<thead>
					<tr>
						<th style="width: 90px">Rank</th>
						<th>Player</th>
						<th class="num" style="width: 170px">${primaryLabel}</th>
						<th class="num" style="width: 180px">Kicker</th>
						<th class="num" style="width: 180px">Best</th>
						<th class="num" style="width: 110px">Games</th>
					</tr>
				</thead>
				<tbody>
					${pageRows.map((row, localIdx) => {
						const absIdx = startIdx + localIdx;
						const showCutline = cutline > 0 && absIdx === cutline;
						const rowClasses = [
							row.rank <= 3 ? `rank-${row.rank}` : '',
							cutline > 0 && absIdx >= cutline ? 'below-cutline' : '',
							pulseIds.has(String(row.player_id)) ? 'pulse-row' : '',
						]
							.filter(Boolean)
							.join(' ');
						return html`
							${
								showCutline &&
								html`<tr key=${`cut-${absIdx}`} class="cutline-row">
									<td colspan="6">TOP ${cutline} QUALIFY</td>
								</tr>`
							}
							<tr key=${row.player_id} class=${rowClasses}>
								<td
									class="rank-cell num"
									style="text-align: left; font-weight: 800"
								>
									${row.rank}
									${row.tied && html`<span class="tie-badge">TIE</span>`}
								</td>
								<td style="font-weight: 700">
									${
										row.country_code &&
										html`<img
											class="flag"
											src=${`/vendor/flag-icons/flags/4x3/${row.country_code.toLowerCase()}.svg`}
											alt=${row.country_code}
										/>`
									}
									${row.display_name}
								</td>
								<td class="num" style="color: #fde047; font-weight: 800">
									${formatScore(row.primary_value)}
								</td>
								<td class="num">
									${row.kicker ? formatScore(row.kicker) : '-'}
								</td>
								<td class="num">${formatScore(row.highest_score)}</td>
								<td class="num">${row.valid_games}</td>
							</tr>
						`;
					})}
				</tbody>
			</table>

			${showTicker && ticker && html`<div class="ticker">${ticker}</div>`}
			${!connected && html`<div class="reconnect-dot" title="Reconnecting"></div>`}
		</div>
	`;
}

render(html`<${QualBoard} />`, document.getElementById('board'));
