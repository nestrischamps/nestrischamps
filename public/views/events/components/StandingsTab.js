import { html, useState, useRef } from '/vendor/preact-htm.standalone.mjs';
import { formatScore } from '../store.js';

export function StandingsTab({
	state,
	api,
	presets,
	onJumpToAudit,
	onNotify,
	onError,
}) {
	const [expandedId, setExpandedId] = useState(null);
	const seedDialogRef = useRef(null);
	const event = state.activeEvent;

	if (!event) {
		return html`<div class="ntc-panel-card p-5 has-text-grey-light">
			Create or select an event to view qualifier standings.
		</div>`;
	}

	const cfg = event.config || {};
	const mode = cfg.mode || 'threshold_kicker';
	const cutline = Number(cfg.cutline ?? 32);
	const standings = state.standings || [];

	async function applyPreset(presetKey) {
		const p = presets[presetKey];
		if (!p) return;
		try {
			await api.patch(`/events/api/events/${event.id}`, {
				config: {
					mode: p.mode,
					...(p.threshold_kicker
						? { threshold_kicker: p.threshold_kicker }
						: {}),
					...(p.tiered_points ? { tiered_points: p.tiered_points } : {}),
					...(p.top_n ? { top_n: p.top_n } : {}),
				},
			});
			onNotify?.(`Ranking rule updated: ${p.label}`);
		} catch (err) {
			onError?.(err.message || 'Failed to update ranking rule');
		}
	}

	async function updateConfig(patch) {
		try {
			await api.patch(`/events/api/events/${event.id}`, { config: patch });
		} catch (err) {
			onError?.(err.message || 'Failed to update event config');
		}
	}

	async function confirmApplySeeds() {
		try {
			const res = await api.post(`/events/api/events/${event.id}/apply-seeds`);
			seedDialogRef.current?.close();
			onNotify?.(`Updated seeds for ${res.updated} players`);
		} catch (err) {
			onError?.(err.message || 'Failed to apply seeds');
		}
	}

	const primaryLabel =
		mode === 'tiered_points'
			? 'Points'
			: mode === 'top_n'
				? `Top-${cfg.top_n?.n || 3} ${cfg.top_n?.aggregation === 'sum' ? 'Sum' : cfg.top_n?.aggregation === 'highest_single' ? 'Best' : 'Avg'}`
				: `${formatScore(cfg.threshold_kicker?.threshold || 999999)}+`;

	return html`
		<div class="ntc-panel-card p-4">
			<div
				class="is-flex is-flex-wrap-wrap is-align-items-center is-justify-content-space-between mb-3"
				style="gap: 0.6rem"
			>
				<div
					class="is-flex is-flex-wrap-wrap is-align-items-center"
					style="gap: 0.5rem"
				>
					<span class="is-size-7 has-text-grey-light">Rule Preset:</span>
					<div class="select is-small">
						<select
							value=""
							onChange=${e => {
								if (e.target.value) applyPreset(e.target.value);
							}}
						>
							<option value="">Switch preset (${primaryLabel})...</option>
							${Object.entries(presets).map(
								([k, p]) =>
									html`<option key=${k} value=${k}>${p.label}</option>`
							)}
						</select>
					</div>

					${
						mode === 'threshold_kicker' &&
						html`
							<span class="is-size-7 has-text-grey-light">Threshold:</span>
							<input
								class="input is-small ntc-mono"
								style="width: 110px"
								type="number"
								value=${cfg.threshold_kicker?.threshold || 999999}
								onChange=${e =>
									updateConfig({
										threshold_kicker: {
											...cfg.threshold_kicker,
											threshold: Number(e.target.value) || 999999,
										},
									})}
							/>
						`
					}
					${
						mode === 'top_n' &&
						html`
							<span class="is-size-7 has-text-grey-light">N:</span>
							<input
								class="input is-small ntc-mono"
								style="width: 60px"
								type="number"
								min="1"
								max="20"
								value=${cfg.top_n?.n || 3}
								onChange=${e =>
									updateConfig({
										top_n: { ...cfg.top_n, n: Number(e.target.value) || 1 },
									})}
							/>
						`
					}

					<span class="is-size-7 has-text-grey-light">Cutline Top:</span>
					<input
						class="input is-small ntc-mono"
						style="width: 65px"
						type="number"
						min="0"
						max="256"
						value=${cutline}
						onChange=${e => updateConfig({ cutline: Number(e.target.value) || 0 })}
					/>

					<span class="is-size-7 has-text-grey-light">Min Score:</span>
					<input
						class="input is-small ntc-mono"
						style="width: 90px"
						type="number"
						min="0"
						value=${cfg.filters?.min_score || 0}
						onChange=${e =>
							updateConfig({
								filters: {
									...cfg.filters,
									min_score: Number(e.target.value) || 0,
								},
							})}
					/>
				</div>

				<button
					type="button"
					class="button is-small is-warning"
					disabled=${standings.length === 0}
					onClick=${() => {
						if (seedDialogRef.current && !seedDialogRef.current.open) {
							seedDialogRef.current.showModal();
						}
					}}
				>
					Apply Seeds (${standings.length})
				</button>
			</div>

			<div class="ntc-table-scroll">
				<table class="table is-fullwidth is-hoverable is-narrow is-size-7">
					<thead>
						<tr>
							<th style="width: 60px">Rank</th>
							<th style="width: 85px">Seed</th>
							<th>Player</th>
							<th class="has-text-right">${primaryLabel}</th>
							<th class="has-text-right">Kicker</th>
							<th class="has-text-right">Best</th>
							<th class="has-text-right">2nd</th>
							<th class="has-text-right">Games</th>
							<th style="width: 48px"></th>
						</tr>
					</thead>
					<tbody>
						${
							standings.length === 0 &&
							html`<tr>
								<td colspan="9" class="has-text-centered has-text-grey py-5">
									No valid qualifier scores yet.
								</td>
							</tr>`
						}
						${standings.map((row, idx) => {
							const isExpanded = String(expandedId) === String(row.player_id);
							const playerScores = isExpanded
								? state.scores.filter(
										s =>
											String(s.on_behalf_of_user_id) === String(row.player_id)
									)
								: [];
							const showCutline = cutline > 0 && idx === cutline;
							return html`
								${
									showCutline &&
									html`<tr key=${`cut-${idx}`} class="ntc-cutline-row">
										<td colspan="9">═══ TOP ${cutline} CUTLINE ═══</td>
									</tr>`
								}
								<tr
									key=${row.player_id}
									style="cursor: pointer"
									onClick=${() =>
										setExpandedId(isExpanded ? null : String(row.player_id))}
								>
									<td class="ntc-mono has-text-weight-bold">
										${row.rank}
										${
											row.tied &&
											html`<span class="tag is-warning is-small ml-1"
												>TIE</span
											>`
										}
									</td>
									<td class="ntc-mono has-text-grey-light">
										${row.seed ? `#${row.seed}` : '-'} → #${idx + 1}
									</td>
									<td>
										<div
											class="is-flex is-align-items-center"
											style="gap: 0.4rem"
										>
											${
												row.country_code &&
												html`<img
													class="ntc-flag-sm"
													src=${`/vendor/flag-icons/flags/4x3/${row.country_code.toLowerCase()}.svg`}
													alt=${row.country_code}
												/>`
											}
											<span class="has-text-white has-text-weight-semibold">
												${row.display_name}
											</span>
										</div>
									</td>
									<td
										class="has-text-right ntc-mono has-text-weight-bold has-text-warning"
									>
										${formatScore(row.primary_value)}
									</td>
									<td class="has-text-right ntc-mono">
										${row.kicker ? formatScore(row.kicker) : '-'}
									</td>
									<td class="has-text-right ntc-mono">
										${formatScore(row.highest_score)}
									</td>
									<td class="has-text-right ntc-mono">
										${row.top_scores?.[1] ? formatScore(row.top_scores[1]) : '-'}
									</td>
									<td class="has-text-right ntc-mono">${row.valid_games}</td>
									<td class="has-text-centered">${isExpanded ? '▾' : '▸'}</td>
								</tr>
								${
									isExpanded &&
									html`
										<tr key=${`exp-${row.player_id}`}>
											<td
												colspan="9"
												style="background: rgba(0,0,0,0.28); padding: 0.6rem 1rem"
											>
												${
													playerScores.length === 0
														? html`<span class="has-text-grey"
																>No game records loaded.</span
															>`
														: html`
																<div
																	class="is-flex is-flex-direction-column"
																	style="gap: 0.25rem"
																>
																	${playerScores.map(
																		s => html`
																			<div
																				key=${s.id}
																				class=${`is-flex is-justify-content-space-between is-align-items-center ${s.status !== 'valid' ? 'ntc-row-voided' : ''}`}
																			>
																				<span class="ntc-mono">
																					${s.round_name || 'Qual'} ·
																					p${s.station_id || '?'} ·
																					L${s.start_level ?? '?'}→${s.end_level ?? '?'}
																					·
																					<strong
																						>${formatScore(s.score)}</strong
																					>
																					${s.status !== 'valid' ? ` [${s.status.toUpperCase()}]` : ''}
																					${s.source !== 'auto' ? ` [${s.source.toUpperCase()}]` : ''}
																				</span>
																				<div class="buttons mb-0">
																					${
																						s.replay_url &&
																						html`<a
																							href=${s.replay_url}
																							target="_blank"
																							rel="noopener noreferrer"
																							class="button is-small is-dark"
																							onClick=${e => e.stopPropagation()}
																						>
																							Replay ↗
																						</a>`
																					}
																					<button
																						type="button"
																						class="button is-small is-dark"
																						onClick=${e => {
																							e.stopPropagation();
																							onJumpToAudit?.(row.player_id);
																						}}
																					>
																						Audit
																					</button>
																				</div>
																			</div>
																		`
																	)}
																</div>
															`
												}
											</td>
										</tr>
									`
								}
							`;
						})}
					</tbody>
				</table>
			</div>

			<dialog ref=${seedDialogRef} class="ntc-dialog">
				<div class="p-4">
					<h3 class="title is-5 mb-2">Apply Seeds to Roster</h3>
					${
						state.wave.status === 'running' &&
						html`<div
							class="notification is-warning is-light is-size-7 py-2 px-3 mb-3"
						>
							A qualifier wave is still running. Applying seeds now reflects
							live standings, not final results.
						</div>`
					}
					<p class="is-size-7 mb-3">
						This will update the <code>seed</code> field on ${standings.length}
						players according to current rank order.
					</p>
					<div class="is-flex is-justify-content-flex-end" style="gap: 0.5rem">
						<button
							type="button"
							class="button is-small is-dark"
							onClick=${() => seedDialogRef.current?.close()}
						>
							Cancel
						</button>
						<button
							type="button"
							class="button is-small is-warning"
							onClick=${confirmApplySeeds}
						>
							Apply Seeds
						</button>
					</div>
				</div>
			</dialog>
		</div>
	`;
}
