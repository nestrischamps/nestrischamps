import {
	html,
	useState,
	useEffect,
	useRef,
	useMemo,
} from '/vendor/preact-htm.standalone.mjs';
import {
	ProfileCardQC,
	CARD_PRESETS,
	measureCardOverflow,
} from './ProfileCardQC.js';
import { CsvImportModal, LAST_CSV_URL_KEY } from './CsvImportModal.js';
import { formatScore } from '../store.js';

const EMPTY_PLAYER = {
	display_name: '',
	full_name: '',
	login: '',
	pronouns: '',
	country_code: 'US',
	city: '',
	dob: '',
	description: '',
	interests: '',
	style: 'das',
	controller: 'nes',
	rival: '',
	rival_reason: '',
	seed: '',
	pb18: '',
	pb19: '',
	pb29: '',
	elo_rating: 0,
	elo_rank: 0,
};

export function RosterTab({
	state,
	dispatch,
	api,
	countries,
	onNotify,
	onError,
}) {
	const [query, setQuery] = useState('');
	const [filter, setFilter] = useState('all'); // 'all' | 'overflow' | 'pb'
	const [selectedId, setSelectedId] = useState(null);
	const [draft, setDraft] = useState(null);
	const [dirty, setDirty] = useState(false);
	const [isNew, setIsNew] = useState(false);
	const [importOpen, setImportOpen] = useState(false);
	const [autoPreviewUrl, setAutoPreviewUrl] = useState('');
	const [lastCsvUrl, setLastCsvUrl] = useState(() => {
		try {
			return window.localStorage.getItem(LAST_CSV_URL_KEY) || '';
		} catch (_err) {
			return '';
		}
	});
	const [presetKey, setPresetKey] = useState('ctwc23');
	const [customSize, setCustomSize] = useState({ width: 342, height: 682 });
	const [qcProgress, setQcProgress] = useState(null);
	const cancelQcRef = useRef(false);
	const hiddenFrameRef = useRef(null);

	const { players, overflowMap, pendingPBs = [], activeEvent = null } = state;
	const pbByPlayer = useMemo(() => {
		const map = new Map();
		for (const p of pendingPBs) {
			const k = String(p.player_id);
			if (!map.has(k)) map.set(k, []);
			map.get(k).push(p);
		}
		return map;
	}, [pendingPBs]);

	const filtered = useMemo(() => {
		const q = query.trim().toLowerCase();
		return players.filter(p => {
			if (filter === 'overflow') {
				if (!(overflowMap[String(p.id)]?.issues?.length > 0)) return false;
			}
			if (filter === 'pb') {
				if (!pbByPlayer.has(String(p.id))) return false;
			}
			if (!q) return true;
			return (
				(p.display_name || '').toLowerCase().includes(q) ||
				(p.full_name || '').toLowerCase().includes(q) ||
				(p.login || '').toLowerCase().includes(q) ||
				(p.country_code || '').toLowerCase().includes(q)
			);
		});
	}, [players, query, filter, overflowMap, pbByPlayer]);

	const overflowCount = Object.values(overflowMap).filter(
		r => r?.issues?.length > 0
	).length;

	function selectPlayer(p, { skipConfirm = false } = {}) {
		if (
			!skipConfirm &&
			dirty &&
			!window.confirm('Discard unsaved edits for the current player?')
		) {
			return;
		}
		setIsNew(false);
		setSelectedId(String(p.id));
		setDraft({
			...EMPTY_PLAYER,
			...p,
			seed: p.seed ?? '',
			pb18: p.pb18 ?? '',
			pb19: p.pb19 ?? '',
			pb29: p.pb29 ?? '',
		});
		setDirty(false);
	}

	function startNewPlayer() {
		if (
			dirty &&
			!window.confirm('Discard unsaved edits for the current player?')
		) {
			return;
		}
		setIsNew(true);
		setSelectedId(null);
		setDraft({ ...EMPTY_PLAYER });
		setDirty(true);
	}

	function updateField(key, value) {
		setDraft(prev => ({ ...prev, [key]: value }));
		setDirty(true);
	}

	async function saveDraft(advanceNext = false) {
		if (!draft) return;
		try {
			if (isNew) {
				const res = await api.post('/events/api/players', draft);
				setIsNew(false);
				setSelectedId(String(res.player.id));
				setDraft({
					...EMPTY_PLAYER,
					...res.player,
					seed: res.player.seed ?? '',
					pb18: res.player.pb18 ?? '',
					pb19: res.player.pb19 ?? '',
					pb29: res.player.pb29 ?? '',
				});
				setDirty(false);
				onNotify?.(`Added ${res.player.display_name}`);
			} else if (selectedId) {
				const original = state.players.find(
					p => String(p.id) === String(selectedId)
				);
				const payload = { ...draft };
				if (original) {
					for (const key of ['pb18', 'pb19', 'pb29']) {
						if (String(payload[key] ?? '') === String(original[key] ?? '')) {
							delete payload[key];
						}
					}
				}
				const res = await api.patch(
					`/events/api/players/${selectedId}`,
					payload
				);
				setDirty(false);
				onNotify?.(`Saved ${res.player.display_name}`);
				if (advanceNext) {
					stepSelection(1, { skipConfirm: true });
				} else {
					setDraft({
						...EMPTY_PLAYER,
						...res.player,
						seed: res.player.seed ?? '',
						pb18: res.player.pb18 ?? '',
						pb19: res.player.pb19 ?? '',
						pb29: res.player.pb29 ?? '',
					});
				}
			}
		} catch (err) {
			onError?.(err.message || 'Failed to save player');
		}
	}

	function stepSelection(dir, opts = {}) {
		if (!filtered.length) return;
		const idx = filtered.findIndex(p => String(p.id) === String(selectedId));
		const nextIdx =
			idx === -1 ? 0 : (idx + dir + filtered.length) % filtered.length;
		selectPlayer(filtered[nextIdx], opts);
	}

	useEffect(() => {
		return () => {
			cancelQcRef.current = true;
		};
	}, []);

	useEffect(() => {
		function onKey(e) {
			if (importOpen) return;
			if (
				e.target &&
				['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)
			) {
				return;
			}
			if (e.key === 'ArrowDown') {
				e.preventDefault();
				stepSelection(1);
			} else if (e.key === 'ArrowUp') {
				e.preventDefault();
				stepSelection(-1);
			}
		}
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	}, [importOpen, filtered, selectedId, dirty]);

	async function runCheckAllCards() {
		if (!players.length) return;
		cancelQcRef.current = false;
		const preset = CARD_PRESETS[presetKey] || CARD_PRESETS.ctwc23;
		const w = presetKey === 'custom' ? customSize.width : preset.width;
		const h = presetKey === 'custom' ? customSize.height : preset.height;
		const iframe = hiddenFrameRef.current;
		iframe.style.width = `${w}px`;
		iframe.style.height = `${h}px`;

		const results = {};
		for (let i = 0; i < players.length; i++) {
			if (cancelQcRef.current) break;
			const p = players[i];
			setQcProgress({ current: i + 1, total: players.length });
			try {
				const res = await fetch('/events/api/profile-card/preview', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify(p),
				});
				if (!res.ok) {
					results[String(p.id)] = { issues: [], deltaPx: 0 };
					continue;
				}
				const htmlText = await res.text();
				await new Promise(resolve => {
					iframe.onload = () => {
						const fonts = iframe.contentDocument?.fonts?.ready;
						const finish = () => setTimeout(resolve, 140);
						if (fonts) fonts.then(finish);
						else finish();
					};
					iframe.srcdoc = htmlText;
				});
				results[String(p.id)] = measureCardOverflow(iframe);
			} catch (_err) {
				results[String(p.id)] = { issues: [], deltaPx: 0 };
			}
		}

		const wasCancelled = cancelQcRef.current;
		setQcProgress(null);
		dispatch({ type: 'overflow:set', overflowMap: results });
		const firstOverflow = players.find(
			p => results[String(p.id)]?.issues?.length > 0
		);
		if (wasCancelled) {
			onNotify?.('Card check cancelled');
		} else if (firstOverflow) {
			setFilter('overflow');
			selectPlayer(firstOverflow);
			onNotify?.(
				`Found ${Object.values(results).filter(r => r.issues?.length > 0).length} overflowing card(s)`
			);
		} else {
			onNotify?.('All profile cards fit cleanly');
		}
	}

	async function togglePbMode() {
		if (!activeEvent) return;
		try {
			const nextMode = activeEvent.config?.pb_mode === 'auto' ? 'ask' : 'auto';
			await api.patch(`/events/api/events/${activeEvent.id}`, {
				config: { pb_mode: nextMode },
			});
			onNotify?.(`PB mode set to ${nextMode}`);
		} catch (err) {
			onError?.(err.message || 'Failed to update PB mode');
		}
	}

	async function handlePbAction(qualScoreId, action) {
		if (!activeEvent) return;
		try {
			await api.post(`/events/api/events/${activeEvent.id}/pb/${qualScoreId}`, {
				action,
			});
		} catch (err) {
			onError?.(err.message || 'Failed to update PB status');
		}
	}

	async function approveAllPBs() {
		if (!activeEvent) return;
		try {
			await api.post(`/events/api/events/${activeEvent.id}/pb/approve-all`);
			onNotify?.('Approved all pending PB updates');
		} catch (err) {
			onError?.(err.message || 'Failed to approve pending PBs');
		}
	}

	return html`
		<div class="ntc-roster-layout">
			<div class="ntc-panel-card p-3">
				<div
					class="is-flex is-flex-wrap-wrap is-align-items-center mb-3"
					style="gap: 0.4rem"
				>
					<input
						class="input is-small"
						style="max-width: 190px"
						type="search"
						placeholder="Search player..."
						value=${query}
						onInput=${e => setQuery(e.target.value)}
					/>

					<div class="buttons has-addons mb-0">
						<button
							type="button"
							class=${`button is-small ${filter === 'all' ? 'is-info' : 'is-dark'}`}
							onClick=${() => setFilter('all')}
						>
							All (${players.length})
						</button>
						<button
							type="button"
							class=${`button is-small ${filter === 'overflow' ? 'is-danger' : 'is-dark'}`}
							onClick=${() => setFilter('overflow')}
						>
							Overflow (${overflowCount})
						</button>
						<button
							type="button"
							class=${`button is-small ${filter === 'pb' ? 'is-warning' : 'is-dark'}`}
							onClick=${() => setFilter('pb')}
						>
							PB (${pendingPBs.length})
						</button>
					</div>

					<button
						type="button"
						class="button is-small is-primary"
						onClick=${startNewPlayer}
					>
						+ Add
					</button>
					<button
						type="button"
						class="button is-small is-dark"
						onClick=${() => {
							setAutoPreviewUrl('');
							setImportOpen(true);
						}}
					>
						Import CSV
					</button>
					${
						lastCsvUrl &&
						html`<button
							type="button"
							class="button is-small is-info is-light"
							title=${lastCsvUrl}
							onClick=${() => {
								setAutoPreviewUrl(lastCsvUrl);
								setImportOpen(true);
							}}
						>
							Re-sync Sheet
						</button>`
					}
					<button
						type="button"
						class=${`button is-small is-info is-light ${qcProgress ? 'is-loading' : ''}`}
						disabled=${Boolean(qcProgress) || players.length === 0}
						onClick=${runCheckAllCards}
					>
						Check All Cards
					</button>
					${
						activeEvent &&
						html`
							<button
								type="button"
								class="button is-small is-dark"
								title="Toggle whether qualifier high scores auto-update profile card PBs"
								onClick=${togglePbMode}
							>
								PB: ${activeEvent.config?.pb_mode === 'auto' ? 'Auto' : 'Ask'}
							</button>
						`
					}
					${
						pendingPBs.length > 0 &&
						html`
							<button
								type="button"
								class="button is-small is-warning"
								onClick=${approveAllPBs}
							>
								Approve All (${pendingPBs.length})
							</button>
						`
					}
				</div>

				${
					qcProgress &&
					html`
						<div class="is-flex is-align-items-center mb-2" style="gap: 0.5rem">
							<progress
								class="progress is-small is-info mb-0"
								value=${qcProgress.current}
								max=${qcProgress.total}
							></progress>
							<span class="is-size-7 ntc-mono">
								${qcProgress.current}/${qcProgress.total}
							</span>
							<button
								type="button"
								class="button is-small is-dark"
								onClick=${() => {
									cancelQcRef.current = true;
								}}
							>
								Cancel
							</button>
						</div>
					`
				}

				<div
					class="ntc-table-scroll"
					style="max-height: 70vh; overflow-y: auto"
				>
					<table class="table is-fullwidth is-hoverable is-narrow is-size-7">
						<thead>
							<tr>
								<th>Player</th>
								<th>Seed</th>
								<th>Style</th>
								<th class="has-text-right">PB 18</th>
								<th style="width: 56px">QC</th>
							</tr>
						</thead>
						<tbody>
							${
								filtered.length === 0 &&
								html`<tr>
									<td colspan="5" class="has-text-centered has-text-grey py-4">
										No players match this filter.
									</td>
								</tr>`
							}
							${filtered.map(p => {
								const ov = overflowMap[String(p.id)];
								const pbs = pbByPlayer.get(String(p.id)) || [];
								const isSel = String(p.id) === String(selectedId);
								return html`
									<tr
										key=${p.id}
										class=${isSel ? 'ntc-row-selected' : ''}
										style="cursor: pointer"
										onClick=${() => selectPlayer(p)}
									>
										<td>
											<div
												class="is-flex is-align-items-center"
												style="gap: 0.4rem"
											>
												${
													p.country_code &&
													html`<img
														class="ntc-flag-sm"
														src=${`/vendor/flag-icons/flags/4x3/${p.country_code.toLowerCase()}.svg`}
														alt=${p.country_code}
													/>`
												}
												<div>
													<div class="has-text-weight-semibold has-text-white">
														${p.display_name || p.login}
													</div>
													${
														!String(p.login || '').startsWith('__user') &&
														html`<div class="has-text-grey ntc-mono">
															@${p.login}
														</div>`
													}
												</div>
											</div>
										</td>
										<td class="ntc-mono">${p.seed ?? '-'}</td>
										<td>${(p.style || '').toUpperCase()}</td>
										<td class="has-text-right ntc-mono">
											${p.pb18 ? formatScore(p.pb18) : '-'}
											${
												pbs.length > 0 &&
												html`<span class="ntc-qc-badge is-pb ml-1">+PB</span>`
											}
										</td>
										<td>
											${
												ov?.issues?.length > 0
													? html`<span class="ntc-qc-badge is-over">OVER</span>`
													: ov
														? html`<span class="ntc-qc-badge is-ok">OK</span>`
														: html`<span class="ntc-qc-badge is-idle">-</span>`
											}
										</td>
									</tr>
								`;
							})}
						</tbody>
					</table>
				</div>
			</div>

			<div class="ntc-panel-card p-3 ntc-sticky-inspector">
				${
					!draft
						? html`<div class="has-text-grey has-text-centered py-6">
								Select a player to inspect and preview their profile card (use
								↑/↓ keys to step through).
							</div>`
						: html`
								<div>
									<div
										class="is-flex is-flex-wrap-wrap is-justify-content-space-between is-align-items-center mb-2"
										style="gap: 0.4rem"
									>
										<div>
											<strong class="has-text-white">
												${isNew ? 'New Player' : draft.display_name || draft.login}
											</strong>
											${
												dirty &&
												html`<span class="tag is-warning is-light is-small ml-2"
													>Unsaved</span
												>`
											}
										</div>
										<div class="buttons mb-0">
											${
												!isNew &&
												html`
													<button
														type="button"
														class="button is-small is-dark"
														onClick=${() => stepSelection(-1)}
													>
														‹ Prev
													</button>
													<button
														type="button"
														class="button is-small is-dark"
														onClick=${() => stepSelection(1)}
													>
														Next ›
													</button>
												`
											}
											<button
												type="button"
												class="button is-small is-primary"
												onClick=${() => saveDraft(false)}
											>
												Save
											</button>
											${
												!isNew &&
												html`
													<button
														type="button"
														class="button is-small is-info"
														onClick=${() => saveDraft(true)}
													>
														Save & Next →
													</button>
												`
											}
										</div>
									</div>

									${
										!isNew &&
										(pbByPlayer.get(String(selectedId)) || []).map(
											pb => html`
												<div
													key=${pb.qual_score_id}
													class="notification is-warning is-light is-size-7 py-2 px-3 mb-2 is-flex is-justify-content-space-between is-align-items-center"
												>
													<span>
														New Lvl ${pb.start_level} PB:
														${formatScore(pb.current_pb)} →
														<strong>${formatScore(pb.score)}</strong>
													</span>
													<div class="buttons mb-0">
														<button
															type="button"
															class="button is-small is-success"
															onClick=${() => handlePbAction(pb.qual_score_id, 'approve')}
														>
															Approve
														</button>
														<button
															type="button"
															class="button is-small is-dark"
															onClick=${() => handlePbAction(pb.qual_score_id, 'ignore')}
														>
															Ignore
														</button>
													</div>
												</div>
											`
										)
									}

									<div class="columns is-variable is-2">
										<div class="column is-narrow">
											<${ProfileCardQC}
												playerId=${selectedId}
												draft=${draft}
												presetKey=${presetKey}
												customWidth=${customSize.width}
												customHeight=${customSize.height}
												onPresetChange=${setPresetKey}
												onCustomSizeChange=${(width, height) =>
													setCustomSize({
														width: Number(width),
														height: Number(height),
													})}
												onOverflowMeasured=${(res, measuredPlayerId) => {
													if (measuredPlayerId) {
														dispatch({
															type: 'overflow:patch',
															playerId: measuredPlayerId,
															result: res,
														});
													}
												}}
											/>
										</div>
										<div class="column">
											<div class="columns is-mobile is-variable is-1 mb-0">
												<div class="column py-1">
													<label class="label is-size-7 mb-1"
														>Display Name</label
													>
													<input
														class="input is-small"
														value=${draft.display_name || ''}
														onInput=${e => updateField('display_name', e.target.value)}
													/>
												</div>
												<div class="column is-3 py-1">
													<label class="label is-size-7 mb-1">Seed</label>
													<input
														class="input is-small ntc-mono"
														type="number"
														value=${draft.seed ?? ''}
														onInput=${e => updateField('seed', e.target.value)}
													/>
												</div>
											</div>
											<div class="columns is-mobile is-variable is-1 mb-0">
												<div class="column py-1">
													<label class="label is-size-7 mb-1">Full Name</label>
													<input
														class="input is-small"
														value=${draft.full_name || ''}
														onInput=${e => updateField('full_name', e.target.value)}
													/>
												</div>
												<div class="column is-4 py-1">
													<label class="label is-size-7 mb-1">Pronouns</label>
													<input
														class="input is-small"
														value=${draft.pronouns || ''}
														onInput=${e => updateField('pronouns', e.target.value)}
													/>
												</div>
											</div>
											<div class="columns is-mobile is-variable is-1 mb-0">
												<div class="column py-1">
													<label class="label is-size-7 mb-1"
														>Twitch / Login</label
													>
													<input
														class="input is-small ntc-mono"
														value=${draft.login || ''}
														onInput=${e => updateField('login', e.target.value)}
													/>
												</div>
												<div class="column is-4 py-1">
													<label class="label is-size-7 mb-1">Country</label>
													<div class="select is-small is-fullwidth">
														<select
															value=${(draft.country_code || '').toUpperCase()}
															onChange=${e => updateField('country_code', e.target.value)}
														>
															<option value="">--</option>
															${countries.map(
																c =>
																	html`<option key=${c.code} value=${c.code}>
																		${c.code} ${c.name}
																	</option>`
															)}
														</select>
													</div>
												</div>
											</div>
											<div class="columns is-mobile is-variable is-1 mb-0">
												<div class="column py-1">
													<label class="label is-size-7 mb-1"
														>State / City</label
													>
													<input
														class="input is-small"
														value=${draft.city || ''}
														onInput=${e => updateField('city', e.target.value)}
													/>
												</div>
												<div class="column py-1">
													<label class="label is-size-7 mb-1">Style</label>
													<div class="select is-small is-fullwidth">
														<select
															value=${draft.style || 'das'}
															onChange=${e => updateField('style', e.target.value)}
														>
															<option value="das">DAS</option>
															<option value="tap">TAP</option>
															<option value="roll">ROLL</option>
															<option value="hybrid">HYBRID</option>
														</select>
													</div>
												</div>
												<div class="column py-1">
													<label class="label is-size-7 mb-1">Controller</label>
													<div class="select is-small is-fullwidth">
														<select
															value=${draft.controller || 'nes'}
															onChange=${e => updateField('controller', e.target.value)}
														>
															<option value="nes">NES</option>
															<option value="goofy-foot">Goofy</option>
															<option value="hyperkin-cadet">Cadet</option>
															<option value="padless">Padless</option>
															<option value="keyboard">Keyboard</option>
															<option value="other">Other</option>
														</select>
													</div>
												</div>
											</div>
											<div class="columns is-mobile is-variable is-1 mb-0">
												<div class="column py-1">
													<label class="label is-size-7 mb-1">PB 18</label>
													<input
														class="input is-small ntc-mono"
														type="number"
														value=${draft.pb18 ?? ''}
														onInput=${e => updateField('pb18', e.target.value)}
													/>
												</div>
												<div class="column py-1">
													<label class="label is-size-7 mb-1">PB 19</label>
													<input
														class="input is-small ntc-mono"
														type="number"
														value=${draft.pb19 ?? ''}
														onInput=${e => updateField('pb19', e.target.value)}
													/>
												</div>
												<div class="column py-1">
													<label class="label is-size-7 mb-1">PB 29</label>
													<input
														class="input is-small ntc-mono"
														type="number"
														value=${draft.pb29 ?? ''}
														onInput=${e => updateField('pb29', e.target.value)}
													/>
												</div>
											</div>
											<div class="field mb-2">
												<label class="label is-size-7 mb-1"
													>Player Bio (1 item/line)</label
												>
												<textarea
													class="textarea is-small"
													rows="3"
													value=${draft.description || ''}
													onInput=${e => updateField('description', e.target.value)}
												></textarea>
											</div>
											<div class="field mb-2">
												<label class="label is-size-7 mb-1"
													>Interests (1 item/line)</label
												>
												<textarea
													class="textarea is-small"
													rows="2"
													value=${draft.interests || ''}
													onInput=${e => updateField('interests', e.target.value)}
												></textarea>
											</div>
											<div class="columns is-mobile is-variable is-1 mb-0">
												<div class="column py-1">
													<label class="label is-size-7 mb-1">Rival</label>
													<input
														class="input is-small"
														value=${draft.rival || ''}
														onInput=${e => updateField('rival', e.target.value)}
													/>
												</div>
												<div class="column is-4 py-1">
													<label class="label is-size-7 mb-1">DOB</label>
													<input
														class="input is-small"
														type="date"
														value=${draft.dob || ''}
														onInput=${e => updateField('dob', e.target.value)}
													/>
												</div>
											</div>
										</div>
									</div>
								</div>
							`
				}
			</div>

			<iframe
				ref=${hiddenFrameRef}
				title="QC Offscreen"
				scrolling="no"
				style="position: fixed; left: -9999px; top: 0; border: 0; overflow: hidden; visibility: hidden"
			></iframe>

			<${CsvImportModal}
				open=${importOpen}
				autoPreviewUrl=${autoPreviewUrl}
				onClose=${() => {
					setImportOpen(false);
					setAutoPreviewUrl('');
					try {
						setLastCsvUrl(window.localStorage.getItem(LAST_CSV_URL_KEY) || '');
					} catch (_err) {
						// ignore
					}
				}}
				api=${api}
				onImported=${(res, usedUrl) => {
					if (usedUrl) setLastCsvUrl(usedUrl);
					onNotify?.(
						`Imported ${res.inserted} new, updated ${res.updated}, unchanged ${res.unchanged}`
					);
				}}
			/>
		</div>
	`;
}
