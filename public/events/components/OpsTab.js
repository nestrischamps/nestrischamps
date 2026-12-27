import {
	html,
	useState,
	useMemo,
	useRef,
	useEffect,
} from '/vendor/preact-htm.standalone.mjs';
import { formatScore, formatCountdown, getLiveRemainingSec } from '../store.js';

const VOID_REASONS = ['Warmup', 'Wrong Player', 'Capture Glitch', 'Crash'];

function ModalDialog({ open, onClose, wide = false, children }) {
	const ref = useRef(null);
	useEffect(() => {
		const el = ref.current;
		if (!el) return;
		if (open && !el.open) el.showModal();
		else if (!open && el.open) el.close();
	}, [open]);
	if (!open) return null;
	return html`
		<dialog
			ref=${ref}
			class=${wide ? 'ntc-dialog ntc-dialog-wide' : 'ntc-dialog'}
			onCancel=${e => {
				e.preventDefault();
				onClose?.();
			}}
		>
			${children}
		</dialog>
	`;
}

export function OpsTab({
	state,
	api,
	dispatch,
	nowMs,
	initialPlayerFilter,
	onNotify,
}) {
	const [stationLimit, setStationLimit] = useState(8);
	const [waveName, setWaveName] = useState(state.wave?.name || 'Wave 1');
	const [waveMin, setWaveMin] = useState(
		Math.round((state.activeEvent?.config?.wave_duration_sec || 3600) / 60)
	);
	const [feedFilterWave, setFeedFilterWave] = useState('');
	const [feedFilterStation, setFeedFilterStation] = useState('');
	const [feedFilterPlayer, setFeedFilterPlayer] = useState(
		initialPlayerFilter || ''
	);
	useEffect(() => {
		if (initialPlayerFilter) {
			setFeedFilterPlayer(initialPlayerFilter);
		}
	}, [initialPlayerFilter]);
	const [showVoided, setShowVoided] = useState(true);
	const [onlyFlagged, setOnlyFlagged] = useState(false);
	const [selectedIds, setSelectedIds] = useState(new Set());
	const [bulkPlayerId, setBulkPlayerId] = useState('');
	const [editRow, setEditRow] = useState(null);
	const [editForm, setEditForm] = useState({});
	const [voidTarget, setVoidTarget] = useState(null);
	const [voidReason, setVoidReason] = useState('Warmup');
	const [manualOpen, setManualOpen] = useState(false);
	const [manualForm, setManualForm] = useState({
		player_id: '',
		station_id: '',
		score: '',
		start_level: 18,
		end_level: 18,
		lines: 0,
		notes: '',
	});
	const [unlinkedOpen, setUnlinkedOpen] = useState(false);
	const [unlinkedRows, setUnlinkedRows] = useState([]);
	const [unlinkedAssign, setUnlinkedAssign] = useState({});
	const [unlinkedSelected, setUnlinkedSelected] = useState(new Set());
	const preflightRef = useRef(null);
	const endWaveRef = useRef(null);

	const { activeEvent, stations, players, wave, scores } = state;

	const visibleStations = useMemo(() => {
		const highestActive = stations.reduce(
			(max, s) =>
				s.connected || s.assigned_player ? Math.max(max, s.station_id) : max,
			0
		);
		const limit = Math.max(stationLimit, highestActive);
		return stations.slice(0, Math.min(32, limit));
	}, [stations, stationLimit]);

	const waveNames = useMemo(
		() => [...new Set(scores.map(s => s.round_name).filter(Boolean))],
		[scores]
	);

	const filteredScores = useMemo(() => {
		return scores.filter(s => {
			if (!showVoided && s.status !== 'valid') return false;
			if (onlyFlagged && !s.flagged) return false;
			if (feedFilterWave && s.round_name !== feedFilterWave) return false;
			if (
				feedFilterStation &&
				String(s.station_id) !== String(feedFilterStation)
			)
				return false;
			if (
				feedFilterPlayer &&
				String(s.on_behalf_of_user_id) !== String(feedFilterPlayer)
			)
				return false;
			return true;
		});
	}, [
		scores,
		showVoided,
		onlyFlagged,
		feedFilterWave,
		feedFilterStation,
		feedFilterPlayer,
	]);

	const playingStations = stations.filter(s => s.in_game);
	const seatedStations = stations.filter(s => s.assigned_player);
	const duplicateSeats = seatedStations.filter(
		s => s.duplicate_stations?.length > 0
	);

	async function assignStation(stationId, playerId, moveFromOther = false) {
		await api.put(`/events/api/stations/${stationId}/assign`, {
			player_id: playerId || null,
			timer_mode: 'wave',
			move_from_other: moveFromOther,
		});
	}

	async function stationTimer(stationId, action, deltaSec = 60) {
		await api.post(`/events/api/stations/${stationId}/timer`, {
			action,
			delta_sec: deltaSec,
		});
	}

	async function confirmStartWave() {
		await api.post('/events/api/wave/start', {
			name: waveName,
			duration_sec: Math.max(60, Number(waveMin || 60) * 60),
		});
		preflightRef.current?.close();
		onNotify?.(`Started ${waveName}`);
	}

	async function confirmEndWave(mode) {
		await api.post('/events/api/wave/end', { mode });
		endWaveRef.current?.close();
		onNotify?.(mode === 'grace' ? 'Wave finishing active games' : 'Wave ended');
	}

	async function openUnlinkedRecovery() {
		if (!activeEvent) return;
		const res = await api.get(
			`/events/api/events/${activeEvent.id}/unlinked-scores?since_minutes=180`
		);
		const rows = res.scores || [];
		setUnlinkedRows(rows);
		const assign = {};
		for (const r of rows) {
			const station = stations.find(
				s => Number(s.station_id) === Number(r.station_id)
			);
			assign[r.score_id] = station?.assigned_player?.id || '';
		}
		setUnlinkedAssign(assign);
		setUnlinkedSelected(
			new Set(rows.filter(r => assign[r.score_id]).map(r => r.score_id))
		);
		setUnlinkedOpen(true);
	}

	async function attachUnlinked() {
		const items = unlinkedRows
			.filter(
				r => unlinkedSelected.has(r.score_id) && unlinkedAssign[r.score_id]
			)
			.map(r => ({
				score_id: r.score_id,
				player_id: unlinkedAssign[r.score_id],
				round_name: wave.name || waveName,
			}));
		if (!items.length) return;
		const res = await api.post(
			`/events/api/events/${activeEvent.id}/attach-scores`,
			{
				items,
				reason: 'Recovered unlinked station score',
			}
		);
		dispatch({ type: 'unlinked:clear' });
		setUnlinkedOpen(false);
		onNotify?.(`Attached ${res.attached.length} score(s)`);
	}

	async function submitVoid() {
		if (!voidTarget || !activeEvent) return;
		await api.patch(
			`/events/api/events/${activeEvent.id}/scores/${voidTarget.id}`,
			{
				status: 'voided',
				reason: voidReason || 'Voided by operator',
			}
		);
		setVoidTarget(null);
	}

	async function restoreScore(row) {
		await api.patch(`/events/api/events/${activeEvent.id}/scores/${row.id}`, {
			status: 'valid',
			reason: 'Restored by operator',
		});
	}

	async function toggleFlag(row) {
		await api.patch(`/events/api/events/${activeEvent.id}/scores/${row.id}`, {
			flagged: !row.flagged,
			reason: row.flagged ? 'Cleared flag' : 'Flagged for review',
		});
	}

	function openEdit(row) {
		setEditRow(row);
		setEditForm({
			on_behalf_of_user_id: String(row.on_behalf_of_user_id || ''),
			score_override: row.score_override ?? row.score ?? '',
			start_level_override: row.start_level_override ?? row.start_level ?? 18,
			end_level_override: row.end_level_override ?? row.end_level ?? 18,
			lines_override: row.lines_override ?? row.lines ?? 0,
			notes: row.notes || '',
			reason: '',
		});
	}

	async function submitEdit(e) {
		e.preventDefault();
		if (!editRow || !activeEvent) return;
		await api.patch(
			`/events/api/events/${activeEvent.id}/scores/${editRow.id}`,
			{
				on_behalf_of_user_id: editForm.on_behalf_of_user_id,
				score_override: editForm.score_override,
				start_level_override: editForm.start_level_override,
				end_level_override: editForm.end_level_override,
				lines_override: editForm.lines_override,
				notes: editForm.reason || editForm.notes,
				reason: editForm.reason || 'Edited by operator',
			}
		);
		setEditRow(null);
		onNotify?.('Score updated and logged');
	}

	async function submitManual(e) {
		e.preventDefault();
		if (!activeEvent) return;
		await api.post(`/events/api/events/${activeEvent.id}/scores`, manualForm);
		setManualOpen(false);
		setManualForm({
			player_id: '',
			station_id: '',
			score: '',
			start_level: 18,
			end_level: 18,
			lines: 0,
			notes: '',
		});
		onNotify?.('Manual score recorded');
	}

	function toggleSelectScore(id) {
		const next = new Set(selectedIds);
		if (next.has(id)) next.delete(id);
		else next.add(id);
		setSelectedIds(next);
	}

	async function runBulkAction(patch) {
		if (!selectedIds.size || !activeEvent) return;
		await api.post(`/events/api/events/${activeEvent.id}/scores/bulk`, {
			ids: [...selectedIds],
			patch,
		});
		setSelectedIds(new Set());
		onNotify?.(`Updated ${selectedIds.size} score(s)`);
	}

	if (!activeEvent) {
		return html`<div class="ntc-panel-card p-5 has-text-grey-light">
			Create or activate an event in the top bar before running qualifiers.
		</div>`;
	}

	return html`
		<div>
			<div class="ntc-panel-card p-3 mb-3">
				<div
					class="is-flex is-flex-wrap-wrap is-align-items-center is-justify-content-space-between"
					style="gap: 0.5rem"
				>
					<div
						class="is-flex is-flex-wrap-wrap is-align-items-center"
						style="gap: 0.5rem"
					>
						<input
							class="input is-small"
							style="width: 140px"
							type="text"
							value=${waveName}
							onInput=${e => setWaveName(e.target.value)}
							placeholder="Wave name"
						/>
						<input
							class="input is-small ntc-mono"
							style="width: 68px"
							type="number"
							min="1"
							value=${waveMin}
							onInput=${e => setWaveMin(e.target.value)}
						/>
						<span class="is-size-7 has-text-grey-light">min</span>

						${
							wave.status !== 'running' &&
							html`<button
								type="button"
								class="button is-small is-success"
								onClick=${() => preflightRef.current?.showModal()}
							>
								Start Wave
							</button>`
						}
						${
							wave.status === 'running' &&
							html`
								<button
									type="button"
									class="button is-small is-warning"
									onClick=${() => api.post('/events/api/wave/pause')}
								>
									Pause
								</button>
								<button
									type="button"
									class="button is-small is-danger"
									onClick=${() => endWaveRef.current?.showModal()}
								>
									End Wave
								</button>
							`
						}
						${
							wave.status === 'paused' &&
							html`
								<button
									type="button"
									class="button is-small is-success"
									onClick=${() => api.post('/events/api/wave/resume')}
								>
									Resume
								</button>
								<button
									type="button"
									class="button is-small is-danger"
									onClick=${() => endWaveRef.current?.showModal()}
								>
									End Wave
								</button>
							`
						}
						${
							wave.status === 'grace' &&
							html`<button
								type="button"
								class="button is-small is-danger"
								onClick=${() => confirmEndWave('immediate')}
							>
								Stop Now
							</button>`
						}
					</div>

					<div
						class="is-flex is-flex-wrap-wrap is-align-items-center"
						style="gap: 0.4rem"
					>
						<div class="select is-small">
							<select
								value=${stationLimit}
								onChange=${e => setStationLimit(Number(e.target.value))}
							>
								<option value="8">Show 8 Stations</option>
								<option value="16">Show 16 Stations</option>
								<option value="32">Show All 32</option>
							</select>
						</div>
						<button
							type="button"
							class="button is-small is-warning is-light"
							onClick=${openUnlinkedRecovery}
						>
							Import Raw Scores
						</button>
					</div>
				</div>
			</div>

			<div class="ntc-station-grid mb-4">
				${visibleStations.map(st => {
					const isDup = st.duplicate_stations?.length > 0;
					const rem = getLiveRemainingSec(st.ends_at, wave, nowMs);
					const dotClass = st.in_game
						? 'ntc-status-dot is-playing'
						: st.connected
							? 'ntc-status-dot is-online'
							: st.assigned_player
								? 'ntc-status-dot is-offline'
								: 'ntc-status-dot is-unassigned';
					const cardClass = [
						'ntc-station-card',
						st.in_game ? 'is-playing' : '',
						isDup ? 'is-duplicate' : '',
						!st.connected && !st.assigned_player ? 'is-offline' : '',
					]
						.filter(Boolean)
						.join(' ');
					return html`
						<div key=${st.station_id} class=${cardClass}>
							<div
								class="is-flex is-justify-content-space-between is-align-items-center mb-2"
							>
								<div class="is-flex is-align-items-center" style="gap: 0.4rem">
									<span class=${dotClass}></span>
									<strong class="ntc-mono has-text-white is-size-7">
										${st.login}
									</strong>
								</div>
								<span class="tag is-small is-dark ntc-mono">
									${
										st.stopped
											? 'STOPPED'
											: st.in_game
												? `L${st.level} · ${formatScore(st.score)}`
												: st.connected
													? 'IDLE'
													: 'OFFLINE'
									}
								</span>
							</div>

							<div
								class="is-flex is-align-items-center mb-2"
								style="gap: 0.3rem"
							>
								<div class="select is-small is-fullwidth">
									<select
										value=${st.assigned_player?.id || ''}
										onChange=${e => assignStation(st.station_id, e.target.value)}
									>
										<option value="">-- Unassigned --</option>
										${players.map(
											p =>
												html`<option key=${p.id} value=${String(p.id)}>
													${p.display_name || p.login}
												</option>`
										)}
									</select>
								</div>
								${
									st.assigned_player &&
									html`<button
										type="button"
										class="button is-small is-dark px-2"
										title="Clear seat"
										onClick=${() => assignStation(st.station_id, null)}
									>
										×
									</button>`
								}
							</div>

							${
								isDup &&
								html`
									<div
										class="notification is-danger is-light is-size-7 py-1 px-2 mb-2 is-flex is-justify-content-space-between is-align-items-center"
									>
										<span>Also on p${st.duplicate_stations.join(', p')}</span>
										<button
											type="button"
											class="button is-small is-danger py-0 px-2"
											onClick=${() =>
												assignStation(
													st.station_id,
													st.assigned_player.id,
													true
												)}
										>
											Move Here
										</button>
									</div>
								`
							}

							<div
								class="is-flex is-justify-content-space-between is-align-items-center is-size-7"
								style="gap: 0.25rem"
							>
								<span class="ntc-mono has-text-grey-light">
									${rem !== null ? formatCountdown(rem) : '--:--'}
								</span>
								<div class="buttons mb-0" style="gap: 0.2rem">
									<button
										type="button"
										class="button is-small is-dark px-2 py-0"
										style="height: 1.5rem"
										onClick=${() => stationTimer(st.station_id, 'extend', 60)}
									>
										+1m
									</button>
									<button
										type="button"
										class="button is-small is-dark px-2 py-0"
										style="height: 1.5rem"
										onClick=${() => stationTimer(st.station_id, 'extend', 300)}
									>
										+5m
									</button>
									<button
										type="button"
										class="button is-small is-dark px-2 py-0"
										style="height: 1.5rem"
										onClick=${() =>
											stationTimer(
												st.station_id,
												st.stopped ? 'resume' : 'stop'
											)}
									>
										${st.stopped ? '▶' : '■'}
									</button>
								</div>
							</div>

							${
								st.last_qual_score &&
								html`
									<div
										class="is-flex is-justify-content-space-between is-align-items-center mt-2 pt-1 is-size-7"
										style="border-top: 1px solid rgba(255,255,255,0.08)"
									>
										<span class="ntc-mono has-text-success">
											Last: ${formatScore(st.last_qual_score.score)}
										</span>
										${
											st.last_qual_score.replay_url &&
											html`<a
												href=${st.last_qual_score.replay_url}
												target="_blank"
												rel="noopener noreferrer"
												class="has-text-info"
											>
												Replay ↗
											</a>`
										}
									</div>
								`
							}
						</div>
					`;
				})}
			</div>

			<div class="ntc-panel-card p-3">
				<div
					class="is-flex is-flex-wrap-wrap is-justify-content-space-between is-align-items-center mb-2"
					style="gap: 0.5rem"
				>
					<div
						class="is-flex is-flex-wrap-wrap is-align-items-center"
						style="gap: 0.4rem"
					>
						<strong class="has-text-white mr-1"
							>Live Score Feed (${filteredScores.length})</strong
						>
						<div class="select is-small">
							<select
								value=${feedFilterWave}
								onChange=${e => setFeedFilterWave(e.target.value)}
							>
								<option value="">All Waves</option>
								${waveNames.map(w => html`<option key=${w} value=${w}>${w}</option>`)}
							</select>
						</div>
						<div class="select is-small">
							<select
								value=${feedFilterStation}
								onChange=${e => setFeedFilterStation(e.target.value)}
							>
								<option value="">All Stations</option>
								${stations
									.slice(0, 16)
									.map(
										s =>
											html`<option
												key=${s.station_id}
												value=${String(s.station_id)}
											>
												${s.login}
											</option>`
									)}
							</select>
						</div>
						<div class="select is-small">
							<select
								value=${feedFilterPlayer}
								onChange=${e => setFeedFilterPlayer(e.target.value)}
							>
								<option value="">All Players</option>
								${players.map(
									p =>
										html`<option key=${p.id} value=${String(p.id)}>
											${p.display_name || p.login}
										</option>`
								)}
							</select>
						</div>
						<label class="checkbox is-size-7">
							<input
								type="checkbox"
								class="mr-1"
								checked=${showVoided}
								onChange=${e => setShowVoided(e.target.checked)}
							/>
							Show Voided
						</label>
						<label class="checkbox is-size-7">
							<input
								type="checkbox"
								class="mr-1"
								checked=${onlyFlagged}
								onChange=${e => setOnlyFlagged(e.target.checked)}
							/>
							Flagged
						</label>
					</div>

					<button
						type="button"
						class="button is-small is-primary"
						onClick=${() => setManualOpen(true)}
					>
						+ Manual Score
					</button>
				</div>

				<div class="ntc-table-scroll">
					<table class="table is-fullwidth is-hoverable is-narrow is-size-7">
						<thead>
							<tr>
								<th style="width: 28px"></th>
								<th>Time</th>
								<th>Wave</th>
								<th>Seat</th>
								<th>Player</th>
								<th>Lvl</th>
								<th class="has-text-right">Score</th>
								<th>Source</th>
								<th>Actions</th>
							</tr>
						</thead>
						<tbody>
							${
								filteredScores.length === 0 &&
								html`<tr>
									<td colspan="9" class="has-text-centered has-text-grey py-4">
										No scores recorded yet.
									</td>
								</tr>`
							}
							${filteredScores.map(row => {
								const isVoid = row.status !== 'valid';
								const timeStr = row.datetime
									? new Date(row.datetime).toLocaleTimeString([], {
											hour: '2-digit',
											minute: '2-digit',
											second: '2-digit',
										})
									: '';
								return html`
									<tr key=${row.id} class=${isVoid ? 'ntc-row-voided' : ''}>
										<td>
											<input
												type="checkbox"
												checked=${selectedIds.has(row.id)}
												onChange=${() => toggleSelectScore(row.id)}
											/>
										</td>
										<td class="ntc-mono">${timeStr}</td>
										<td>${row.round_name || '-'}</td>
										<td class="ntc-mono">
											${row.station_id ? `p${row.station_id}` : '-'}
										</td>
										<td class="has-text-white has-text-weight-semibold">
											${row.display_name}
											${
												row.flagged &&
												html`<span class="tag is-danger is-small ml-1"
													>FLAG</span
												>`
											}
										</td>
										<td class="ntc-mono">
											${row.start_level ?? '?'}→${row.end_level ?? '?'}
										</td>
										<td class="has-text-right ntc-mono has-text-weight-bold">
											${formatScore(row.score)}
											${
												row.score_override !== null &&
												row.raw_score !== null &&
												row.score_override !== row.raw_score &&
												html`<span
													class="has-text-warning ml-1"
													title=${`Raw: ${formatScore(row.raw_score)}`}
													>*</span
												>`
											}
										</td>
										<td>
											<span
												class=${`tag is-small ${row.source === 'manual' ? 'is-info is-light' : row.source === 'attached' ? 'is-warning is-light' : 'is-dark'}`}
											>
												${row.source.toUpperCase()}
											</span>
											${
												isVoid &&
												html`<span class="tag is-danger is-small ml-1"
													>${row.status.toUpperCase()}</span
												>`
											}
										</td>
										<td>
											<div class="buttons mb-0" style="gap: 0.25rem">
												${
													row.replay_url &&
													html`<a
														href=${row.replay_url}
														target="_blank"
														rel="noopener noreferrer"
														class="button is-small is-dark px-2"
													>
														Replay ↗
													</a>`
												}
												<button
													type="button"
													class="button is-small is-dark px-2"
													onClick=${() => toggleFlag(row)}
												>
													${row.flagged ? 'Unflag' : 'Flag'}
												</button>
												<button
													type="button"
													class="button is-small is-dark px-2"
													onClick=${() => openEdit(row)}
												>
													Edit
												</button>
												${
													isVoid
														? html`<button
																type="button"
																class="button is-small is-success is-light px-2"
																onClick=${() => restoreScore(row)}
															>
																Restore
															</button>`
														: html`<button
																type="button"
																class="button is-small is-danger is-light px-2"
																onClick=${() => {
																	setVoidTarget(row);
																	setVoidReason('Warmup');
																}}
															>
																Void
															</button>`
												}
											</div>
										</td>
									</tr>
								`;
							})}
						</tbody>
					</table>
				</div>

				${
					selectedIds.size > 0 &&
					html`
						<div
							class="ntc-bulk-bar p-2 mt-2 is-flex is-flex-wrap-wrap is-justify-content-space-between is-align-items-center"
							style="gap: 0.5rem"
						>
							<span class="is-size-7 has-text-white">
								${selectedIds.size} selected
							</span>
							<div class="is-flex is-align-items-center" style="gap: 0.4rem">
								<div class="select is-small">
									<select
										value=${bulkPlayerId}
										onChange=${e => setBulkPlayerId(e.target.value)}
									>
										<option value="">Reassign to...</option>
										${players.map(
											p =>
												html`<option key=${p.id} value=${String(p.id)}>
													${p.display_name || p.login}
												</option>`
										)}
									</select>
								</div>
								<button
									type="button"
									class="button is-small is-info"
									disabled=${!bulkPlayerId}
									onClick=${() =>
										runBulkAction({
											on_behalf_of_user_id: bulkPlayerId,
											reason: 'Bulk reassign',
										})}
								>
									Reassign
								</button>
								<button
									type="button"
									class="button is-small is-danger"
									onClick=${() =>
										runBulkAction({ status: 'voided', reason: 'Bulk void' })}
								>
									Void Selected
								</button>
								<button
									type="button"
									class="button is-small is-dark"
									onClick=${() => setSelectedIds(new Set())}
								>
									Clear
								</button>
							</div>
						</div>
					`
				}
			</div>

			<dialog ref=${preflightRef} class="ntc-dialog">
				<div class="p-4">
					<h3 class="title is-5 mb-2">Start ${waveName} (${waveMin} min)</h3>
					${
						duplicateSeats.length > 0 &&
						html`<div
							class="notification is-danger is-light is-size-7 py-2 px-3 mb-2"
						>
							Duplicate assignments detected on
							${duplicateSeats.map(s => s.login).join(', ')}. Resolve them
							before starting if unintended.
						</div>`
					}
					<p class="is-size-7 mb-2">
						${seatedStations.length} station(s) have assigned players:
					</p>
					<ul class="is-size-7 ntc-mono mb-3">
						${seatedStations.map(
							s =>
								html`<li key=${s.station_id}>
									${s.login} → ${s.assigned_player.display_name}
									${!s.connected ? ' (offline)' : ''}
								</li>`
						)}
					</ul>
					<div class="is-flex is-justify-content-flex-end" style="gap: 0.5rem">
						<button
							type="button"
							class="button is-small is-dark"
							onClick=${() => preflightRef.current?.close()}
						>
							Cancel
						</button>
						<button
							type="button"
							class="button is-small is-success"
							onClick=${confirmStartWave}
						>
							Start Wave
						</button>
					</div>
				</div>
			</dialog>

			<dialog ref=${endWaveRef} class="ntc-dialog">
				<div class="p-4">
					<h3 class="title is-5 mb-2">End ${wave.name || 'Wave'}</h3>
					${
						playingStations.length > 0
							? html`<p class="is-size-7 mb-3">
									${playingStations.length} station(s) are currently mid-game
									(${playingStations.map(s => s.login).join(', ')}).
								</p>`
							: html`<p class="is-size-7 mb-3">
									No stations are currently mid-game.
								</p>`
					}
					<div class="is-flex is-justify-content-flex-end" style="gap: 0.5rem">
						<button
							type="button"
							class="button is-small is-dark"
							onClick=${() => endWaveRef.current?.close()}
						>
							Cancel
						</button>
						<button
							type="button"
							class="button is-small is-info"
							onClick=${() => confirmEndWave('grace')}
						>
							End & Count Finishing Games
						</button>
						<button
							type="button"
							class="button is-small is-danger"
							onClick=${() => confirmEndWave('immediate')}
						>
							End Immediately
						</button>
					</div>
				</div>
			</dialog>

			<${ModalDialog}
				open=${Boolean(voidTarget)}
				onClose=${() => setVoidTarget(null)}
			>
				${
					voidTarget &&
					html`
						<div class="p-4">
							<h3 class="title is-5 mb-2">
								Void Score (${formatScore(voidTarget.score)})
							</h3>
							<p class="is-size-7 has-text-grey-light mb-2">
								Raw game record and replay stay preserved; you can restore
								later.
							</p>
							<div class="buttons mb-2">
								${VOID_REASONS.map(
									r =>
										html`<button
											key=${r}
											type="button"
											class=${`button is-small ${voidReason === r ? 'is-danger' : 'is-dark'}`}
											onClick=${() => setVoidReason(r)}
										>
											${r}
										</button>`
								)}
							</div>
							<input
								class="input is-small mb-3"
								placeholder="Reason..."
								value=${voidReason}
								onInput=${e => setVoidReason(e.target.value)}
							/>
							<div
								class="is-flex is-justify-content-flex-end"
								style="gap: 0.5rem"
							>
								<button
									type="button"
									class="button is-small is-dark"
									onClick=${() => setVoidTarget(null)}
								>
									Cancel
								</button>
								<button
									type="button"
									class="button is-small is-danger"
									onClick=${submitVoid}
								>
									Confirm Void
								</button>
							</div>
						</div>
					`
				}
			<//>

			<${ModalDialog}
				open=${Boolean(editRow)}
				onClose=${() => setEditRow(null)}
			>
				${
					editRow &&
					html`
						<form class="p-4" onSubmit=${submitEdit}>
							<h3 class="title is-5 mb-2">Edit Qual Score</h3>
							${
								editRow.raw_score !== null &&
								html`<div
									class="notification is-dark is-size-7 py-2 px-3 mb-3 ntc-mono"
								>
									Original captured (immutable):
									${formatScore(editRow.raw_score)} ·
									L${editRow.raw_start_level ?? '?'}→${editRow.raw_end_level ?? '?'}
									· ${editRow.raw_lines ?? 0} lines
								</div>`
							}
							<div class="field">
								<label class="label is-small">Player</label>
								<div class="select is-small is-fullwidth">
									<select
										value=${editForm.on_behalf_of_user_id}
										onChange=${e =>
											setEditForm({
												...editForm,
												on_behalf_of_user_id: e.target.value,
											})}
									>
										${players.map(
											p =>
												html`<option key=${p.id} value=${String(p.id)}>
													${p.display_name || p.login}
												</option>`
										)}
									</select>
								</div>
							</div>
							<div class="columns is-mobile">
								<div class="column">
									<label class="label is-small">Score</label>
									<input
										class="input is-small ntc-mono"
										type="number"
										value=${editForm.score_override}
										onInput=${e => setEditForm({ ...editForm, score_override: e.target.value })}
									/>
								</div>
								<div class="column">
									<label class="label is-small">Start Lvl</label>
									<input
										class="input is-small ntc-mono"
										type="number"
										value=${editForm.start_level_override}
										onInput=${e =>
											setEditForm({
												...editForm,
												start_level_override: e.target.value,
											})}
									/>
								</div>
								<div class="column">
									<label class="label is-small">Lines</label>
									<input
										class="input is-small ntc-mono"
										type="number"
										value=${editForm.lines_override}
										onInput=${e => setEditForm({ ...editForm, lines_override: e.target.value })}
									/>
								</div>
							</div>
							<div class="field">
								<label class="label is-small"
									>Reason / Audit Note (required)</label
								>
								<input
									class="input is-small"
									required
									placeholder="e.g. Verified 1.1M wrap on replay"
									value=${editForm.reason}
									onInput=${e => setEditForm({ ...editForm, reason: e.target.value })}
								/>
							</div>
							${
								editRow.audit_log?.length > 0 &&
								html`
									<div class="mb-3">
										<div class="is-size-7 has-text-grey-light mb-1">
											Audit History
										</div>
										<div
											class="is-size-7 ntc-mono p-2"
											style="background: rgba(0,0,0,0.3); border-radius: 4px; max-height: 120px; overflow-y: auto"
										>
											${editRow.audit_log.map(
												(entry, i) =>
													html`<div key=${i}>
														[${(entry.at || '').slice(11, 19)}] ${entry.action}:
														${entry.reason}
													</div>`
											)}
										</div>
									</div>
								`
							}
							<div
								class="is-flex is-justify-content-flex-end"
								style="gap: 0.5rem"
							>
								<button
									type="button"
									class="button is-small is-dark"
									onClick=${() => setEditRow(null)}
								>
									Cancel
								</button>
								<button type="submit" class="button is-small is-primary">
									Save Override
								</button>
							</div>
						</form>
					`
				}
			<//>

			<${ModalDialog} open=${manualOpen} onClose=${() => setManualOpen(false)}>
				${
					manualOpen &&
					html`
						<form class="p-4" onSubmit=${submitManual}>
							<h3 class="title is-5 mb-2">Add Manual Qualifier Score</h3>
							<p class="is-size-7 has-text-grey-light mb-3">
								Stored directly on <code>qual_scores</code> without touching
								user PB records in <code>scores</code>.
							</p>
							<div class="field">
								<label class="label is-small">Player</label>
								<div class="select is-small is-fullwidth">
									<select
										required
										value=${manualForm.player_id}
										onChange=${e => setManualForm({ ...manualForm, player_id: e.target.value })}
									>
										<option value="">Select player...</option>
										${players.map(
											p =>
												html`<option key=${p.id} value=${String(p.id)}>
													${p.display_name || p.login}
												</option>`
										)}
									</select>
								</div>
							</div>
							<div class="columns is-mobile">
								<div class="column">
									<label class="label is-small">Score</label>
									<input
										class="input is-small ntc-mono"
										type="number"
										required
										value=${manualForm.score}
										onInput=${e => setManualForm({ ...manualForm, score: e.target.value })}
									/>
								</div>
								<div class="column is-3">
									<label class="label is-small">Start Lvl</label>
									<input
										class="input is-small ntc-mono"
										type="number"
										value=${manualForm.start_level}
										onInput=${e =>
											setManualForm({
												...manualForm,
												start_level: e.target.value,
											})}
									/>
								</div>
								<div class="column is-3">
									<label class="label is-small">Lines</label>
									<input
										class="input is-small ntc-mono"
										type="number"
										value=${manualForm.lines}
										onInput=${e => setManualForm({ ...manualForm, lines: e.target.value })}
									/>
								</div>
							</div>
							<div class="field">
								<label class="label is-small"
									>Reason / Verifier Note (required)</label
								>
								<input
									class="input is-small"
									required
									placeholder="e.g. Capture dropped, CRT photo verified by ref"
									value=${manualForm.notes}
									onInput=${e => setManualForm({ ...manualForm, notes: e.target.value })}
								/>
							</div>
							<div
								class="is-flex is-justify-content-flex-end"
								style="gap: 0.5rem"
							>
								<button
									type="button"
									class="button is-small is-dark"
									onClick=${() => setManualOpen(false)}
								>
									Cancel
								</button>
								<button type="submit" class="button is-small is-primary">
									Add Score
								</button>
							</div>
						</form>
					`
				}
			<//>

			<${ModalDialog}
				open=${unlinkedOpen}
				wide=${true}
				onClose=${() => setUnlinkedOpen(false)}
			>
				${
					unlinkedOpen &&
					html`
						<div class="p-4">
							<h3 class="title is-5 mb-2">Recover Unlinked Station Scores</h3>
							<p class="is-size-7 has-text-grey-light mb-3">
								Attach recent captured games from stations 1-32 that arrived
								while no wave was active or a seat was unassigned.
							</p>
							<div
								class="ntc-table-scroll"
								style="max-height: 360px; overflow-y: auto"
							>
								<table class="table is-fullwidth is-narrow is-size-7">
									<thead>
										<tr>
											<th></th>
											<th>Time</th>
											<th>Seat</th>
											<th>Score</th>
											<th>Lvl</th>
											<th>Assign Player</th>
											<th>Replay</th>
										</tr>
									</thead>
									<tbody>
										${
											unlinkedRows.length === 0 &&
											html`<tr>
												<td
													colspan="7"
													class="has-text-centered has-text-grey py-4"
												>
													No unlinked station scores in the last 3 hours.
												</td>
											</tr>`
										}
										${unlinkedRows.map(
											r =>
												html`<tr key=${r.score_id}>
													<td>
														<input
															type="checkbox"
															checked=${unlinkedSelected.has(r.score_id)}
															onChange=${() => {
																const next = new Set(unlinkedSelected);
																if (next.has(r.score_id))
																	next.delete(r.score_id);
																else next.add(r.score_id);
																setUnlinkedSelected(next);
															}}
														/>
													</td>
													<td class="ntc-mono">
														${new Date(r.datetime).toLocaleTimeString()}
													</td>
													<td class="ntc-mono">${r.station_login}</td>
													<td class="ntc-mono">${formatScore(r.score)}</td>
													<td class="ntc-mono">
														${r.start_level}→${r.end_level}
													</td>
													<td>
														<div class="select is-small">
															<select
																value=${unlinkedAssign[r.score_id] || ''}
																onChange=${e =>
																	setUnlinkedAssign({
																		...unlinkedAssign,
																		[r.score_id]: e.target.value,
																	})}
															>
																<option value="">Select...</option>
																${players.map(
																	p =>
																		html`<option
																			key=${p.id}
																			value=${String(p.id)}
																		>
																			${p.display_name || p.login}
																		</option>`
																)}
															</select>
														</div>
													</td>
													<td>
														${
															r.replay_url &&
															html`<a
																href=${r.replay_url}
																target="_blank"
																rel="noopener noreferrer"
															>
																↗
															</a>`
														}
													</td>
												</tr>`
										)}
									</tbody>
								</table>
							</div>
							<div
								class="is-flex is-justify-content-flex-end mt-3"
								style="gap: 0.5rem"
							>
								<button
									type="button"
									class="button is-small is-dark"
									onClick=${() => setUnlinkedOpen(false)}
								>
									Close
								</button>
								<button
									type="button"
									class="button is-small is-primary"
									disabled=${unlinkedSelected.size === 0}
									onClick=${attachUnlinked}
								>
									Attach Selected
								</button>
							</div>
						</div>
					`
				}
			<//>
		</div>
	`;
}
