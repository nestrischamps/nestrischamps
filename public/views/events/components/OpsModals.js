import { html, useRef, useEffect } from '/vendor/preact-htm.standalone.mjs';
import { formatScore } from '../store.js';

export const VOID_REASONS = [
	'Warmup',
	'Wrong Player',
	'Capture Glitch',
	'Crash',
];

export function ModalDialog({ open, onClose, wide = false, children }) {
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

export function VoidScoreModal({
	voidTarget,
	voidReason,
	setVoidReason,
	onClose,
	onConfirm,
}) {
	return html`
		<${ModalDialog} open=${Boolean(voidTarget)} onClose=${onClose}>
			${
				voidTarget &&
				html`
					<div class="p-4">
						<h3 class="title is-5 mb-2">
							Void Score (${formatScore(voidTarget.score)})
						</h3>
						<p class="is-size-7 has-text-grey-light mb-2">
							Raw game record and replay stay preserved; you can restore later.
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
								onClick=${onClose}
							>
								Cancel
							</button>
							<button
								type="button"
								class="button is-small is-danger"
								onClick=${onConfirm}
							>
								Confirm Void
							</button>
						</div>
					</div>
				`
			}
		<//>
	`;
}

export function EditScoreModal({
	editRow,
	editForm,
	setEditForm,
	players,
	onClose,
	onSubmit,
}) {
	return html`
		<${ModalDialog} open=${Boolean(editRow)} onClose=${onClose}>
			${
				editRow &&
				html`
					<form class="p-4" onSubmit=${onSubmit}>
						<h3 class="title is-5 mb-2">Edit Qual Score</h3>
						${
							editRow.raw_score !== null &&
							html`<div
								class="notification is-dark is-size-7 py-2 px-3 mb-3 ntc-mono"
							>
								Original captured (immutable): ${formatScore(editRow.raw_score)}
								·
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
								onClick=${onClose}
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
	`;
}

export function ManualScoreModal({
	open,
	manualForm,
	setManualForm,
	players,
	onClose,
	onSubmit,
}) {
	return html`
		<${ModalDialog} open=${open} onClose=${onClose}>
			${
				open &&
				html`
					<form class="p-4" onSubmit=${onSubmit}>
						<h3 class="title is-5 mb-2">Add Manual Qualifier Score</h3>
						<p class="is-size-7 has-text-grey-light mb-3">
							Stored directly on <code>qual_scores</code> without touching user
							PB records in <code>scores</code>.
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
								onClick=${onClose}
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
	`;
}

export function UnlinkedScoresModal({
	open,
	unlinkedRows,
	unlinkedAssign,
	setUnlinkedAssign,
	unlinkedSelected,
	setUnlinkedSelected,
	players,
	onClose,
	onAttach,
}) {
	return html`
		<${ModalDialog} open=${open} wide=${true} onClose=${onClose}>
			${
				open &&
				html`
					<div class="p-4">
						<h3 class="title is-5 mb-2">Recover Unlinked Station Scores</h3>
						<p class="is-size-7 has-text-grey-light mb-3">
							Attach recent captured games from stations 1-32 that arrived while
							no wave was active or a seat was unassigned.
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
															if (next.has(r.score_id)) next.delete(r.score_id);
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
								onClick=${onClose}
							>
								Close
							</button>
							<button
								type="button"
								class="button is-small is-primary"
								disabled=${unlinkedSelected.size === 0}
								onClick=${onAttach}
							>
								Attach Selected
							</button>
						</div>
					</div>
				`
			}
		<//>
	`;
}
