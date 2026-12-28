import {
	html,
	useState,
	useEffect,
	useRef,
} from '/vendor/preact-htm.standalone.mjs';

const MAPPABLE_FIELDS = [
	{ key: 'external_id', label: 'External ID' },
	{ key: 'seed', label: 'Seed' },
	{ key: 'display_name', label: 'Display Name' },
	{ key: 'full_name', label: 'Full Name' },
	{ key: 'twitch', label: 'Twitch / Login' },
	{ key: 'country', label: 'Country' },
	{ key: 'state', label: 'State / City' },
	{ key: 'age', label: 'Age' },
	{ key: 'job', label: 'Profession' },
	{ key: 'achievements', label: 'Achievements' },
	{ key: 'num_maxouts', label: 'Num Maxouts' },
	{ key: 'style', label: 'Playstyle' },
	{ key: 'pb18', label: '18 PB' },
	{ key: 'pb19', label: '19 PB' },
	{ key: 'pb29', label: '29 PB' },
	{ key: 'rival', label: 'Rival' },
	{ key: 'interest1', label: 'Interest 1' },
	{ key: 'interest2', label: 'Interest 2' },
	{ key: 'interest3', label: 'Interest 3' },
	{ key: 'interest4', label: 'Interest 4' },
	{ key: 'pronouns', label: 'Pronouns' },
	{ key: 'controller', label: 'Controller' },
];

export const LAST_CSV_URL_KEY = 'ntc_events_last_csv_url';

function readSavedCsvUrl() {
	try {
		return window.localStorage.getItem(LAST_CSV_URL_KEY) || '';
	} catch (_err) {
		return '';
	}
}

function saveCsvUrl(url) {
	const clean = String(url || '').trim();
	if (!clean) return;
	try {
		window.localStorage.setItem(LAST_CSV_URL_KEY, clean);
	} catch (_err) {
		// ignore storage quota errors
	}
}

export function CsvImportModal({
	open,
	autoPreviewUrl = '',
	onClose,
	api,
	onImported,
}) {
	const dialogRef = useRef(null);
	const [step, setStep] = useState(1);
	const [csvText, setCsvText] = useState('');
	const [csvUrl, setCsvUrl] = useState('');
	const [allowBlankOverwrite, setAllowBlankOverwrite] = useState(false);
	const [preview, setPreview] = useState(null);
	const [columnMap, setColumnMap] = useState(null);
	const [selectedIds, setSelectedIds] = useState(new Set());
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');

	useEffect(() => {
		if (open) {
			const initialUrl = autoPreviewUrl || readSavedCsvUrl();
			setStep(1);
			setCsvText('');
			setCsvUrl(initialUrl);
			setPreview(null);
			setColumnMap(null);
			setError('');
			if (dialogRef.current && !dialogRef.current.open) {
				dialogRef.current.showModal();
			}
			if (autoPreviewUrl) {
				runPreview(null, autoPreviewUrl);
			}
		} else {
			dialogRef.current?.close();
		}
	}, [open, autoPreviewUrl]);

	function handleFile(e) {
		const file = e.target.files?.[0];
		if (!file) return;
		const reader = new FileReader();
		reader.onload = () => setCsvText(String(reader.result || ''));
		reader.readAsText(file);
	}

	async function runPreview(overrideMap = null, urlOverride = null) {
		setBusy(true);
		setError('');
		const effectiveUrl = urlOverride !== null ? urlOverride : csvUrl;
		try {
			const res = await api.post('/events/api/players/import/preview', {
				csv: urlOverride !== null ? undefined : csvText || undefined,
				url:
					urlOverride !== null
						? effectiveUrl || undefined
						: !csvText && effectiveUrl
							? effectiveUrl
							: undefined,
				allowBlankOverwrite,
				columnMap: overrideMap || undefined,
			});
			if ((urlOverride !== null || !csvText) && effectiveUrl.trim()) {
				saveCsvUrl(effectiveUrl);
			}
			setPreview(res);
			setColumnMap(res.column_map || {});
			const autoSelected = new Set([
				...res.diff.added.map(r => r.external_id),
				...res.diff.updated.map(r => r.external_id),
			]);
			setSelectedIds(autoSelected);
			setStep(2);
		} catch (err) {
			setError(err.message);
		} finally {
			setBusy(false);
		}
	}

	function updateMapField(fieldKey, rawIdx) {
		setColumnMap(prev => {
			const next = { ...(prev || {}) };
			if (rawIdx === '') delete next[fieldKey];
			else next[fieldKey] = Number(rawIdx);
			return next;
		});
	}

	function toggleId(extId) {
		const next = new Set(selectedIds);
		if (next.has(extId)) next.delete(extId);
		else next.add(extId);
		setSelectedIds(next);
	}

	async function applyImport() {
		setBusy(true);
		setError('');
		try {
			const res = await api.post('/events/api/players/import/apply', {
				csv: csvText || undefined,
				url: !csvText && csvUrl ? csvUrl : undefined,
				allowBlankOverwrite,
				columnMap: columnMap || undefined,
				selectedExternalIds: [...selectedIds],
			});
			if (!csvText && csvUrl.trim()) {
				saveCsvUrl(csvUrl);
			}
			onImported?.(res.result, !csvText ? csvUrl.trim() : '');
			onClose?.();
		} catch (err) {
			setError(err.message);
		} finally {
			setBusy(false);
		}
	}

	const addedCount =
		preview?.diff?.added?.filter(r => selectedIds.has(r.external_id)).length ||
		0;
	const updatedCount =
		preview?.diff?.updated?.filter(r => selectedIds.has(r.external_id))
			.length || 0;
	const mappedCount = preview?.mapped_headers?.length || 0;
	const unmapped = preview?.unmapped_headers || [];

	return html`
		<dialog
			ref=${dialogRef}
			class="ntc-dialog ntc-dialog-wide"
			onCancel=${onClose}
		>
			<div class="p-4">
				<div
					class="is-flex is-justify-content-space-between is-align-items-center mb-3"
				>
					<h3 class="title is-5 mb-0">Safe Roster Import (Upsert)</h3>
					<button type="button" class="delete" onClick=${onClose}></button>
				</div>

				<p class="is-size-7 has-text-grey-light mb-3">
					Matches existing players by stable key (external_id, Twitch login, or
					name fallback). Never deletes existing players or scores.
				</p>

				${
					error &&
					html`<div
						class="notification is-danger is-light is-small py-2 px-3 mb-3"
					>
						${error}
					</div>`
				}
				${
					step === 1 &&
					html`
						<div>
							<div class="field">
								<label class="label is-small">Upload CSV file</label>
								<input
									class="input is-small"
									type="file"
									accept=".csv,text/csv"
									onChange=${handleFile}
								/>
							</div>
							<div class="field">
								<label class="label is-small"
									>Or paste published Google Sheet CSV URL</label
								>
								<input
									class="input is-small ntc-mono"
									type="url"
									placeholder="https://docs.google.com/spreadsheets/d/e/.../pub?output=csv"
									value=${csvUrl}
									onInput=${e => setCsvUrl(e.target.value)}
								/>
							</div>
							<div class="field">
								<label class="label is-small">Or paste CSV text directly</label>
								<textarea
									class="textarea is-small ntc-mono"
									rows="5"
									value=${csvText}
									onInput=${e => setCsvText(e.target.value)}
									placeholder="Seed,Display Name,Full Name,Twitch,..."
								></textarea>
							</div>
							<label class="checkbox is-size-7">
								<input
									type="checkbox"
									class="mr-2"
									checked=${allowBlankOverwrite}
									onChange=${e => setAllowBlankOverwrite(e.target.checked)}
								/>
								Allow blank CSV cells to clear existing non-empty fields
							</label>
							<div
								class="is-flex is-justify-content-flex-end mt-4"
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
									class=${`button is-small is-info ${busy ? 'is-loading' : ''}`}
									disabled=${busy || (!csvText.trim() && !csvUrl.trim())}
									onClick=${() => runPreview(null)}
								>
									Preview Diff →
								</button>
							</div>
						</div>
					`
				}
				${
					step === 2 &&
					preview &&
					html`
						<div>
							<div class="tags mb-3">
								<span class="tag is-success is-light"
									>${preview.diff.added.length} New</span
								>
								<span class="tag is-info is-light"
									>${preview.diff.updated.length} Updated</span
								>
								<span class="tag is-dark"
									>${preview.diff.unchanged.length} Unchanged</span
								>
								<span class="tag is-danger is-light"
									>${preview.diff.errors.length} Errors</span
								>
								<span class="tag is-dark">Mode: ${preview.map_mode}</span>
							</div>

							${
								unmapped.length > 0 &&
								html`
									<div
										class="notification is-warning is-light is-size-7 py-2 px-3 mb-3"
									>
										<strong>Unmapped CSV columns (ignored):</strong>
										${' '}${unmapped.map(h => `"${h.header}"`).join(', ')}.
										Expand Column Mapping below to map them manually.
									</div>
								`
							}

							<details class="mb-3" open=${unmapped.length > 0}>
								<summary
									class="is-size-7 has-text-info"
									style="cursor: pointer"
								>
									Column Mapping (${mappedCount}
									mapped${unmapped.length > 0 ? `, ${unmapped.length} unmapped` : ''})
								</summary>
								<div
									class="p-2 mt-2"
									style="background: rgba(0,0,0,0.25); border-radius: 4px"
								>
									<div
										class="columns is-multiline is-mobile is-variable is-1 mb-0"
									>
										${MAPPABLE_FIELDS.map(
											f =>
												html`<div key=${f.key} class="column is-4 py-1">
													<label class="is-size-7 has-text-grey-light"
														>${f.label}</label
													>
													<div class="select is-small is-fullwidth">
														<select
															value=${columnMap && columnMap[f.key] !== undefined ? String(columnMap[f.key]) : ''}
															onChange=${e => updateMapField(f.key, e.target.value)}
														>
															<option value="">(unmapped)</option>
															${(preview.headers || []).map(
																(h, idx) =>
																	html`<option key=${idx} value=${String(idx)}>
																		${h || `(col ${idx + 1})`}
																	</option>`
															)}
														</select>
													</div>
												</div>`
										)}
									</div>
									<div class="has-text-right mt-2">
										<button
											type="button"
											class=${`button is-small is-info is-light ${busy ? 'is-loading' : ''}`}
											disabled=${busy}
											onClick=${() => runPreview(columnMap)}
										>
											Re-preview with Mapping
										</button>
									</div>
								</div>
							</details>

							${
								preview.diff.errors.length > 0 &&
								html`
									<div
										class="notification is-danger is-light is-size-7 py-2 px-3 mb-3"
									>
										<strong>Rows skipped due to errors:</strong>
										<ul class="mt-1 ml-4" style="list-style: disc">
											${preview.diff.errors.map(
												e =>
													html`<li key=${e.row}>
														Row ${e.row} (${e.display_name || '?'}):
														${e.errors.join('; ')}
													</li>`
											)}
										</ul>
									</div>
								`
							}

							<div
								class="ntc-table-scroll"
								style="max-height: 360px; overflow-y: auto"
							>
								<table class="table is-fullwidth is-narrow is-size-7">
									<thead>
										<tr>
											<th></th>
											<th>Status</th>
											<th>Player</th>
											<th>Key</th>
											<th>Changes</th>
										</tr>
									</thead>
									<tbody>
										${preview.diff.added.map(
											r =>
												html`<tr key=${`a-${r.external_id}`}>
													<td>
														<input
															type="checkbox"
															checked=${selectedIds.has(r.external_id)}
															onChange=${() => toggleId(r.external_id)}
														/>
													</td>
													<td>
														${
															r.reuses_user_id
																? html`<span class="tag is-warning is-light"
																		>REUSE</span
																	>`
																: html`<span class="tag is-success is-light"
																		>NEW</span
																	>`
														}
													</td>
													<td>${r.ntc.display_name}</td>
													<td class="ntc-mono">${r.external_id}</td>
													<td>
														${
															r.warnings?.length
																? html`<span class="has-text-warning"
																		>${r.warnings.join('; ')}</span
																	>`
																: 'Ready'
														}
													</td>
												</tr>`
										)}
										${preview.diff.updated.map(
											r =>
												html`<tr key=${`u-${r.external_id}`}>
													<td>
														<input
															type="checkbox"
															checked=${selectedIds.has(r.external_id)}
															onChange=${() => toggleId(r.external_id)}
														/>
													</td>
													<td>
														<span class="tag is-info is-light">UPDATE</span>
													</td>
													<td>${r.display_name}</td>
													<td class="ntc-mono">${r.external_id}</td>
													<td>
														${r.changes.map(
															c =>
																html`<div key=${c.field}>
																	<strong>${c.field}:</strong>
																	${c.from || '(empty)'} → ${c.to || '(empty)'}
																</div>`
														)}
													</td>
												</tr>`
										)}
									</tbody>
								</table>
							</div>

							<div class="is-flex is-justify-content-space-between mt-4">
								<button
									type="button"
									class="button is-small is-dark"
									onClick=${() => setStep(1)}
								>
									← Back
								</button>
								<button
									type="button"
									class=${`button is-small is-primary ${busy ? 'is-loading' : ''}`}
									disabled=${busy || addedCount + updatedCount === 0}
									onClick=${applyImport}
								>
									Import ${addedCount} New, Update ${updatedCount}
								</button>
							</div>
						</div>
					`
				}
			</div>
		</dialog>
	`;
}
