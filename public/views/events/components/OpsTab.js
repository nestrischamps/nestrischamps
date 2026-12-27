import {
	html,
	useState,
	useMemo,
	useRef,
	useEffect,
} from '/vendor/preact-htm.standalone.mjs';
import { formatScore, formatCountdown, getLiveRemainingSec } from '../store.js';
import {
	VoidScoreModal,
	EditScoreModal,
	ManualScoreModal,
	UnlinkedScoresModal,
} from './OpsModals.js';

export function OpsTab({
	state,
	api,
	dispatch,
	nowMs,
	initialPlayerFilter,
	onNotify,
	onError,
}) {
	const [stationLimit, setStationLimit] = useState(8);
	const [waveName, setWaveName] = useState(state.wave?.name || 'Wave 1');
	const [waveMin, setWaveMin] = useState(
		Math.round((state.activeEvent?.config?.wave_duration_sec || 3600) / 60)
	);
	useEffect(() => {
		setWaveName(state.wave?.name || 'Wave 1');
		if (state.activeEvent?.config?.wave_duration_sec) {
			setWaveMin(Math.round(state.activeEvent.config.wave_duration_sec / 60));
		}
	}, [
		state.activeEvent?.id,
		state.activeEvent?.config?.wave_duration_sec,
		state.wave?.name,
	]);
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

	async function runApi(fn, fallbackMsg = 'Request failed') {
		try {
			return await fn();
		} catch (err) {
			onError?.(err.message || fallbackMsg);
			return null;
		}
	}

	async function assignStation(stationId, playerId, moveFromOther = false) {
		await runApi(
			() =>
				api.put(`/events/api/stations/${stationId}/assign`, {
					player_id: playerId || null,
					timer_mode: 'wave',
					move_from_other: moveFromOther,
				}),
			'Failed to assign station'
		);
	}

	async function stationTimer(stationId, action, deltaSec = 60) {
		await runApi(
			() =>
				api.post(`/events/api/stations/${stationId}/timer`, {
					action,
					delta_sec: deltaSec,
				}),
			'Failed to update station timer'
		);
	}

	async function confirmStartWave() {
		const res = await runApi(
			() =>
				api.post('/events/api/wave/start', {
					name: waveName,
					duration_sec: Math.max(60, Number(waveMin || 60) * 60),
				}),
			'Failed to start wave'
		);
		if (!res) return;
		preflightRef.current?.close();
		onNotify?.(`Started ${waveName}`);
	}

	async function confirmEndWave(mode) {
		const res = await runApi(
			() => api.post('/events/api/wave/end', { mode }),
			'Failed to end wave'
		);
		if (!res) return;
		endWaveRef.current?.close();
		onNotify?.(mode === 'grace' ? 'Wave finishing active games' : 'Wave ended');
	}

	async function openUnlinkedRecovery() {
		if (!activeEvent) return;
		const res = await runApi(
			() =>
				api.get(
					`/events/api/events/${activeEvent.id}/unlinked-scores?since_minutes=180`
				),
			'Failed to load unlinked scores'
		);
		if (!res) return;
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
		const res = await runApi(
			() =>
				api.post(`/events/api/events/${activeEvent.id}/attach-scores`, {
					items,
					reason: 'Recovered unlinked station score',
				}),
			'Failed to attach scores'
		);
		if (!res) return;
		dispatch({ type: 'unlinked:clear' });
		setUnlinkedOpen(false);
		onNotify?.(`Attached ${res.attached.length} score(s)`);
	}

	async function submitVoid() {
		if (!voidTarget || !activeEvent) return;
		const res = await runApi(
			() =>
				api.patch(
					`/events/api/events/${activeEvent.id}/scores/${voidTarget.id}`,
					{
						status: 'voided',
						reason: voidReason || 'Voided by operator',
					}
				),
			'Failed to void score'
		);
		if (!res) return;
		setVoidTarget(null);
	}

	async function restoreScore(row) {
		await runApi(
			() =>
				api.patch(`/events/api/events/${activeEvent.id}/scores/${row.id}`, {
					status: 'valid',
					reason: 'Restored by operator',
				}),
			'Failed to restore score'
		);
	}

	async function toggleFlag(row) {
		await runApi(
			() =>
				api.patch(`/events/api/events/${activeEvent.id}/scores/${row.id}`, {
					flagged: !row.flagged,
					reason: row.flagged ? 'Cleared flag' : 'Flagged for review',
				}),
			'Failed to toggle flag'
		);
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

		const patch = {
			notes: editForm.reason || editForm.notes,
			reason: editForm.reason || 'Edited by operator',
		};
		if (
			String(editForm.on_behalf_of_user_id) !==
			String(editRow.on_behalf_of_user_id)
		) {
			patch.on_behalf_of_user_id = editForm.on_behalf_of_user_id;
		}
		const initialScore = String(editRow.score_override ?? editRow.score ?? '');
		if (String(editForm.score_override) !== initialScore) {
			patch.score_override = editForm.score_override;
		}
		const initialStartLvl = String(
			editRow.start_level_override ?? editRow.start_level ?? 18
		);
		if (String(editForm.start_level_override) !== initialStartLvl) {
			patch.start_level_override = editForm.start_level_override;
		}
		const initialEndLvl = String(
			editRow.end_level_override ?? editRow.end_level ?? 18
		);
		if (String(editForm.end_level_override) !== initialEndLvl) {
			patch.end_level_override = editForm.end_level_override;
		}
		const initialLines = String(editRow.lines_override ?? editRow.lines ?? 0);
		if (String(editForm.lines_override) !== initialLines) {
			patch.lines_override = editForm.lines_override;
		}

		const res = await runApi(
			() =>
				api.patch(
					`/events/api/events/${activeEvent.id}/scores/${editRow.id}`,
					patch
				),
			'Failed to update score'
		);
		if (!res) return;
		setEditRow(null);
		onNotify?.('Score updated and logged');
	}

	async function submitManual(e) {
		e.preventDefault();
		if (!activeEvent) return;
		const res = await runApi(
			() => api.post(`/events/api/events/${activeEvent.id}/scores`, manualForm),
			'Failed to record manual score'
		);
		if (!res) return;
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
		const count = selectedIds.size;
		const res = await runApi(
			() =>
				api.post(`/events/api/events/${activeEvent.id}/scores/bulk`, {
					ids: [...selectedIds],
					patch,
				}),
			'Failed to update selected scores'
		);
		if (!res) return;
		setSelectedIds(new Set());
		onNotify?.(`Updated ${count} score(s)`);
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
								onClick=${() => {
									if (preflightRef.current && !preflightRef.current.open) {
										preflightRef.current.showModal();
									}
								}}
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
									onClick=${() =>
										runApi(
											() => api.post('/events/api/wave/pause'),
											'Failed to pause wave'
										)}
								>
									Pause
								</button>
								<button
									type="button"
									class="button is-small is-danger"
									onClick=${() => {
										if (endWaveRef.current && !endWaveRef.current.open) {
											endWaveRef.current.showModal();
										}
									}}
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
									onClick=${() =>
										runApi(
											() => api.post('/events/api/wave/resume'),
											'Failed to resume wave'
										)}
								>
									Resume
								</button>
								<button
									type="button"
									class="button is-small is-danger"
									onClick=${() => {
										if (endWaveRef.current && !endWaveRef.current.open) {
											endWaveRef.current.showModal();
										}
									}}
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
					const rem = getLiveRemainingSec(st.ends_at, wave, nowMs, {
						stopped: Boolean(st.stopped),
						remainingOnPause: st.remaining_sec_on_pause ?? null,
					});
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
								${stations.map(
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

			<${VoidScoreModal}
				voidTarget=${voidTarget}
				voidReason=${voidReason}
				setVoidReason=${setVoidReason}
				onClose=${() => setVoidTarget(null)}
				onConfirm=${submitVoid}
			/>

			<${EditScoreModal}
				editRow=${editRow}
				editForm=${editForm}
				setEditForm=${setEditForm}
				players=${players}
				onClose=${() => setEditRow(null)}
				onSubmit=${submitEdit}
			/>

			<${ManualScoreModal}
				open=${manualOpen}
				manualForm=${manualForm}
				setManualForm=${setManualForm}
				players=${players}
				onClose=${() => setManualOpen(false)}
				onSubmit=${submitManual}
			/>

			<${UnlinkedScoresModal}
				open=${unlinkedOpen}
				unlinkedRows=${unlinkedRows}
				unlinkedAssign=${unlinkedAssign}
				setUnlinkedAssign=${setUnlinkedAssign}
				unlinkedSelected=${unlinkedSelected}
				setUnlinkedSelected=${setUnlinkedSelected}
				players=${players}
				onClose=${() => setUnlinkedOpen(false)}
				onAttach=${attachUnlinked}
			/>
		</div>
	`;
}
